"""The schedule command, the private link and the Games page."""
from __future__ import annotations

import re
from datetime import timedelta
import hashlib
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.components import persistent_notification
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.maiklubi_mcp import panel
from custom_components.maiklubi_mcp.const import DOMAIN

API = "http://addon:3939/api/schedule"
WEBHOOK = "maiklubi_secretsecret"
EVENTS = [{"id": "1", "member": "Kid", "kind": "game", "start": "2027-01-09T10:00:00"}]


@pytest.fixture
async def entry(hass):
    e = MockConfigEntry(domain=DOMAIN, data={"url": "http://addon:3939/mcp/tok123", "webhook_id": WEBHOOK})
    e.add_to_hass(hass)
    assert await hass.config_entries.async_setup(e.entry_id)
    await hass.async_block_till_done()
    return e


async def ask(hass, hass_ws_client, **kw):
    client = await hass_ws_client(hass, **kw)
    await client.send_json_auto_id({"type": "maiklubi_mcp/schedule"})
    return await client.receive_json()


async def test_schedule_is_fetched_with_the_token_and_kept(hass, entry, hass_ws_client, aioclient_mock, freezer):
    aioclient_mock.get(API, json={"events": EVENTS})
    got = await ask(hass, hass_ws_client)
    assert got["success"] and got["result"]["events"] == EVENTS and got["result"]["stale"] is False
    assert aioclient_mock.mock_calls[0][3]["Authorization"] == "Bearer tok123"
    await ask(hass, hass_ws_client)
    assert aioclient_mock.call_count == 1
    freezer.tick(timedelta(minutes=16))
    await ask(hass, hass_ws_client)
    assert aioclient_mock.call_count == 2


async def test_any_signed_in_user_may_look(hass, entry, hass_ws_client, aioclient_mock, hass_read_only_access_token):
    aioclient_mock.get(API, json={"events": EVENTS})
    assert (await ask(hass, hass_ws_client, access_token=hass_read_only_access_token))["success"]


async def test_the_last_answer_is_kept_when_myclub_fails(hass, entry, aioclient_mock, freezer):
    schedule = hass.data[DOMAIN]
    aioclient_mock.get(API, json={"events": EVENTS})
    first = await schedule.async_get()
    aioclient_mock.clear_requests()
    aioclient_mock.get(API, status=502)
    freezer.tick(timedelta(minutes=16))
    got = await schedule.async_get()
    assert got["events"] == EVENTS and got["stale"] is True and got["fetched_at"] == first["fetched_at"]
    # Not asked again straight away
    calls = aioclient_mock.call_count
    await schedule.async_get()
    assert aioclient_mock.call_count == calls
    aioclient_mock.clear_requests()
    aioclient_mock.get(API, json={"events": []})
    freezer.tick(timedelta(minutes=2))
    assert (await schedule.async_get()) == {"events": [], "fetched_at": dt_util.utcnow().isoformat(), "stale": False}


@pytest.mark.parametrize("answer", [{"status": 502}, {"json": {"error": "x"}}, {"json": []}, {"text": "<html>"}, {"exc": TimeoutError}])
async def test_nothing_known_gives_a_clear_error(hass, entry, hass_ws_client, aioclient_mock, answer):
    aioclient_mock.get(API, **answer)
    got = await ask(hass, hass_ws_client)
    assert got["success"] is False and got["error"]["code"] == "not_ready"
    assert "tok123" not in str(got)


async def test_the_link_is_in_no_notification_but_in_the_dialog(hass, entry):
    notes = persistent_notification._async_get_or_create_notifications(hass)
    assert WEBHOOK not in str(notes)
    flow = await hass.config_entries.options.async_init(entry.entry_id)
    assert flow["type"] is FlowResultType.FORM
    assert flow["description_placeholders"]["link"].endswith(f"/api/webhook/{WEBHOOK}")
    done = await hass.config_entries.options.async_configure(flow["flow_id"], {})
    assert done["type"] is FlowResultType.CREATE_ENTRY


async def test_page_is_added_and_removed(hass):
    hass.http = MagicMock()
    hass.http.async_register_static_paths = AsyncMock()
    hass.config.components.add("frontend")
    hass.data.setdefault("frontend_panels", {})
    with (
        patch("homeassistant.components.panel_custom.async_register_panel", new=AsyncMock()) as add,
        patch("homeassistant.components.frontend.async_remove_panel") as remove,
        patch("homeassistant.components.frontend.add_extra_js_url"),
        patch("homeassistant.components.frontend.remove_extra_js_url"),
    ):
        await panel.async_register_panel(hass)
        kwargs = add.await_args.kwargs
        assert kwargs["frontend_url_path"] == "games"
        assert kwargs["module_url"].startswith("/maiklubi_static/games-panel.js?v=")
        assert kwargs["config"] == {}
        hass.data["frontend_panels"]["games"] = object()
        panel.async_remove_panel(hass)
        remove.assert_called_once()


async def test_unload_stops_answering(hass, entry, hass_ws_client):
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert (await ask(hass, hass_ws_client))["success"] is False


def test_the_page_only_reads():
    script = (panel.WWW / "games-panel.js").read_text(encoding="utf-8")
    assert "callService" not in script and "callApi" not in script
    assert script.count("callWS(") == 1


def test_the_shared_style_is_the_agreed_copy():
    """home.css comes from the koti repo: change it there first, then here with its checksum."""
    assert hashlib.sha256((panel.WWW / "home.css").read_bytes()).hexdigest() == "34938ac61c3ca35154151a8bdaf5f1ec7c86387cfbc06828973e93fff4cc8a4b"


def test_page_is_registered_as_soon_as_its_file_has_loaded():
    """Home Assistant does not wait for a top-level await: a page not yet registered then stays blank."""
    script = (panel.WWW / "games-panel.js").read_text(encoding="utf-8")
    assert not [line for line in script.splitlines() if re.match(r"(?:(?:const|let|var|export)\b.*=\s*)?await\b", line)]
    # the one background load, which tries again when the phone has no connection
    assert "(async () => {\n  for (let n = 0; !HOME_CSS; n++) {" in script
