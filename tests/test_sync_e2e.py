"""The add-on's real sync against a real Home Assistant calendar, over REST and WebSocket."""
from __future__ import annotations

import asyncio
from datetime import timedelta
import json
import os
from pathlib import Path

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry

ADDON = Path(__file__).parent.parent / "maiklubi"
RUN = """
import { syncOnce } from "./sync.mjs";
const pairs = JSON.parse(process.env.PAIRS);
console.log(JSON.stringify(await syncOnce({ entities: ["calendar.kids"], days: 60, fetchPairs: async () => pairs })));
"""


async def test_moved_and_cancelled_events_are_cleaned_up(hass, hass_client, hass_access_token, tmp_path, socket_enabled):
    await hass.config.async_set_time_zone("Europe/Helsinki")
    hass.config.config_dir = str(tmp_path)
    (tmp_path / ".storage").mkdir()
    entry = MockConfigEntry(domain="local_calendar", data={"calendar_name": "Kids", "storage_key": "kids"})
    entry.add_to_hass(hass)
    assert await async_setup_component(hass, "api", {})
    assert await async_setup_component(hass, "websocket_api", {})
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    client = await hass_client()
    base = str(client.make_url("/api")).rstrip("/")

    def day(n, clock):
        return f"{(dt_util.now() + timedelta(days=n)).date()}T{clock}:00"

    def event(event_id, start, **more):
        return {"id": event_id, "name": "Treenit", "venue": "Halli", "starts_at": start, "indication": "yes", **more}

    async def sync(*events):
        env = {**os.environ, "HA_API_URL": base, "SUPERVISOR_TOKEN": hass_access_token, "TZ": "Europe/Helsinki",
               "NO_PROXY": "127.0.0.1", "PAIRS": json.dumps([{"member": "24 Kid", "club": "https://team.myclub.fi", "events": events}])}
        proc = await asyncio.create_subprocess_exec("node", "--input-type=module", "-e", RUN, cwd=ADDON, env=env,
                                                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        out, err = await asyncio.wait_for(proc.communicate(), 30)
        assert proc.returncode == 0, err.decode()
        return json.loads(out)

    async def calendar():
        start, end = dt_util.start_of_local_day(), dt_util.now() + timedelta(days=60)
        got = await client.get("/api/calendars/calendar.kids", params={"start": start.isoformat(), "end": end.isoformat()})
        return sorted((e["start"]["dateTime"][:16], e["summary"], e["location"]) for e in await got.json())

    await hass.services.async_call("calendar", "create_event", {
        "entity_id": "calendar.kids", "summary": "Dentist", "start_date_time": day(4, "08:00").replace("T", " "),
        "end_date_time": day(4, "09:00").replace("T", " "), "location": "Town"}, blocking=True)
    dentist = (day(4, "08:00")[:16], "Dentist", "Town")

    first = await sync(event(1, day(3, "09:30")), event(2, day(5, "17:00")), event(3, day(20, "17:00")))
    assert (first["created"], first["removed"]) == (3, 0)
    again = await sync(event(1, day(3, "09:30")), event(2, day(5, "17:00")), event(3, day(20, "17:00")))
    assert (again["created"], again["removed"]) == (0, 0)

    # 1 moves, 2 is cancelled, 3 changes hall
    moved = await sync(event(1, day(4, "16:00")), event(3, day(20, "17:00"), venue="Uusi"))
    assert (moved["created"], moved["removed"], moved["failed"]) == (2, 3, 0)
    assert await calendar() == sorted([dentist, (day(4, "16:00")[:16], "24 Kid: Treenit", "Halli"),
                                       (day(20, "17:00")[:16], "24 Kid: Treenit", "Uusi")])

    # An empty answer from myclub changes nothing
    empty = await sync()
    assert (empty["created"], empty["removed"]) == (0, 0)
    assert len(await calendar()) == 3
