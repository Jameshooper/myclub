# maiklubi
Set email + password (myclub.fi) in Configuration. Leave mcp_token empty to auto-generate (see log).

- MCP: http://<ha-host>:3939/mcp/<token>  (Claude needs an HTTPS URL: use Tailscale Funnel or a reverse proxy. The Nabu Casa webhook proxy app forwards to ONE MCP server only, and it is already used by HA-MCP.)
- REST for HA: GET http://<ha-host>:3939/api/summary?all_members=1  with header Authorization: Bearer <token>

HA sensor example:
rest:
  - resource: http://homeassistant.local:3939/api/summary?all_members=1
    headers: { Authorization: "Bearer !secret maiklubi_token" }
    scan_interval: 3600
    sensor:
      - name: maiklubi summary
        value_template: "ok"
        json_attributes: [events, invoices, notifications]

## Calendar sync (practices and games -> Home Assistant -> Google family calendar)

Set `calendar_entities` to one or more writable HA calendar entities, e.g.

    calendar_entities:
      - calendar.myclub        # local_calendar, shows up in HA
      - calendar.perhe         # Google Calendar integration, goes to the family calendar/display

Use `exclude_members` (list of member names exactly as myclub shows them, case-insensitive) to keep
some members of the myclub login out of the calendar sync, e.g. `exclude_members: ["Firstname Lastname"]`.
It affects the calendar sync and the Games page, not the MCP output or the other REST calls. Already-created events are not removed.

Every `sync_minutes` (default 60) the add-on reads all family members' events (`--all-events`, so games
and other non-joinable events are included) for the next `sync_days` (default 60), creates the missing
ones and removes the ones that are out of date. Titles are "<member>: <event>", the description carries the RSVP
status and a `[myclub:...]` marker with a short check code, used to avoid duplicates and to notice edits. Trigger a sync now with
`POST http://<ha-host>:3939/api/sync` (Authorization: Bearer <token>); progress is in the add-on log.

When myclub moves, changes or cancels an event, its old entry is removed. The sync removes only entries
that it wrote itself, that nobody has edited since, and that are still ahead. If you change an entry by
hand (its title, time, place or text), it is yours: the sync leaves it alone. If myclub returns an empty list,
nothing is removed. A calendar that Home Assistant cannot delete from is only added to.

The Google Calendar integration must be set up in HA first
(Settings > Devices & services > Add > Google Calendar).

## Games page

The integration below also adds a **Games** page to the sidebar (`/games`), and Koti shows it as its Games
tab: each child's coming games, whether you have replied, and a warning when two of one child's games overlap.
"Show practices" adds the rest. It is view-only; tap an event to reply on myclub.fi. Any Home Assistant user
can open it. The answer is kept for 15 minutes. On a phone, open `/maiklubi_static/app.html` in Safari and use
Share > Add to Home Screen.

`www/home.css` is shared with the koti repo. Change it there first, then copy it here and update the checksum in
`tests/test_integration.py`.

## MCP through Nabu Casa (no extra tunnel)

On start the add-on installs a small custom integration (`custom_components/maiklubi_mcp`, via the
`homeassistant_config` mapping) and creates its config entry through HA's API. The integration registers
its own HA webhook and forwards it to this add-on's `/mcp/<token>` endpoint. Nabu Casa Remote UI exposes
`https://<your-id>.ui.nabu.casa/api/webhook/<id>` without HA login, so the long random webhook id is the secret.

1. Update/start the add-on. **Restart Home Assistant** after the first install and after any update that changes the integration (a log line says so).
2. Settings > Devices & services > maiklubi > Configure shows the full URL (admins only). Keep it private.
3. Claude > Settings > Connectors > Add custom connector > paste that URL (leave OAuth fields blank).

It is independent of the HA-MCP webhook proxy add-on, which keeps serving HA-MCP. Requires Nabu Casa Remote UI enabled.
