"""The kids' games and practices, for the Games page and Koti.

The add-on asks myclub.fi for them, which takes a while and several requests, so an answer is
kept for 15 minutes. When myclub or the add-on does not answer, the last one is given again,
marked as stale.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from typing import Any

from aiohttp import ClientError, ClientTimeout
import voluptuous as vol
from yarl import URL

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util import dt as dt_util

from .const import DOMAIN, SCHEDULE_COMMAND

KEEP = timedelta(minutes=15)
RETRY = timedelta(minutes=1)


class ScheduleError(Exception):
    """There is no schedule to give."""


class Schedule:
    """The add-on's schedule, kept for a while."""

    def __init__(self, hass: HomeAssistant, mcp_url: str) -> None:
        """The add-on's MCP address holds everything needed: http://<add-on>:3939/mcp/<token>."""
        url = URL(mcp_url)
        self._hass = hass
        self._url = url.with_path("/api/schedule")
        self._token = url.path.removeprefix("/mcp/")
        self._lock = asyncio.Lock()
        self._events: list[dict[str, Any]] | None = None
        self._fetched: datetime | None = None
        self._failed: datetime | None = None

    async def async_get(self) -> dict[str, Any]:
        """The events, freshly fetched when the kept ones are old."""
        async with self._lock:
            now = dt_util.utcnow()
            fresh = self._fetched is not None and now - self._fetched < KEEP
            just_failed = self._failed is not None and now - self._failed < RETRY
            if not fresh and not just_failed:
                try:
                    self._events = await self._async_fetch()
                    self._fetched, self._failed = now, None
                    fresh = True
                except (ClientError, TimeoutError, ValueError):
                    self._failed = now
            if self._events is None or self._fetched is None:
                raise ScheduleError
            return {"events": self._events, "fetched_at": self._fetched.isoformat(), "stale": not fresh}

    async def _async_fetch(self) -> list[dict[str, Any]]:
        async with async_get_clientsession(self._hass).get(
            self._url,
            headers={"Authorization": f"Bearer {self._token}"},
            timeout=ClientTimeout(total=125),
        ) as resp:
            resp.raise_for_status()
            data = await resp.json()
        events = data.get("events") if isinstance(data, dict) else None
        if not isinstance(events, list):
            raise ValueError("no events in the answer")
        return events


@callback
def async_register_command(hass: HomeAssistant) -> None:
    """Add the read-only command the pages use. Any signed-in user may call it."""
    websocket_api.async_register_command(hass, _ws_schedule)


@websocket_api.websocket_command({vol.Required("type"): SCHEDULE_COMMAND})
@websocket_api.async_response
async def _ws_schedule(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    schedule: Schedule | None = hass.data.get(DOMAIN)
    try:
        if schedule is None:
            raise ScheduleError
        connection.send_result(msg["id"], await schedule.async_get())
    except ScheduleError:
        connection.send_error(msg["id"], "not_ready", "myclub has not answered yet")
