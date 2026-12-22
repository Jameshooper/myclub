"""Expose the maiklubi add-on's MCP endpoint through a Home Assistant webhook.

Nabu Casa Remote UI forwards https://<id>.ui.nabu.casa/api/webhook/<webhook_id> to Home Assistant
without HA authentication, so the long random webhook id is the secret. The request is forwarded
unchanged to the add-on's MCP URL (which itself contains the add-on token).

It also shows the Games page (panel.py) with the schedule the add-on fetches (schedule.py).
"""
from __future__ import annotations

import logging

from aiohttp import ClientError, ClientTimeout, web

from homeassistant.components import persistent_notification, webhook
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_URL, CONF_WEBHOOK_ID
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType

from .const import DOMAIN
from .panel import async_register_panel, async_remove_panel
from .schedule import Schedule, async_register_command

_LOGGER = logging.getLogger(__name__)
_PASS = ("Content-Type", "Accept", "Mcp-Session-Id", "Mcp-Protocol-Version")


CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """The command stays for as long as Home Assistant runs; it needs a set-up entry to answer."""
    async_register_command(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    target = entry.data[CONF_URL]
    wid = entry.data[CONF_WEBHOOK_ID]

    async def _handle(hass: HomeAssistant, webhook_id: str, request: web.Request) -> web.Response:
        headers = {k: v for k, v in request.headers.items() if k in _PASS}
        try:
            async with async_get_clientsession(hass).request(
                request.method,
                target,
                data=await request.read(),
                headers=headers,
                timeout=ClientTimeout(total=90),
            ) as resp:
                out = {k: v for k, v in resp.headers.items() if k in _PASS}
                return web.Response(body=await resp.read(), status=resp.status, headers=out)
        except (ClientError, TimeoutError) as err:
            _LOGGER.warning("maiklubi add-on unreachable: %s", err)
            return web.Response(status=502, text="maiklubi add-on unreachable")

    webhook.async_register(
        hass, DOMAIN, "maiklubi MCP", wid, _handle, allowed_methods=["POST", "GET"]
    )
    entry.async_on_unload(lambda: webhook.async_unregister(hass, wid))

    # The link itself is a secret, so it is shown only in the Configure dialog, to admins.
    # Older versions put it in a notification: take that away.
    persistent_notification.async_dismiss(hass, DOMAIN)
    _LOGGER.info("maiklubi MCP webhook ready")

    hass.data[DOMAIN] = Schedule(hass, target)
    await async_register_panel(hass)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    async_remove_panel(hass)
    hass.data.pop(DOMAIN, None)
    return True
