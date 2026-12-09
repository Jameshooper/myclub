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
some members of the myclub login out of the calendar sync, e.g. `exclude_members: ["Annika S"]`.
It only affects the calendar sync, not the MCP/REST output. Already-created events are not removed.

Every `sync_minutes` (default 60) the add-on reads all family members' events (`--all-events`, so games
and other non-joinable events are included) for the next `sync_days` (default 60) and creates the missing
ones with HA's `calendar.create_event`. Titles are "<member>: <event>", the description carries the RSVP
status and a `[myclub:...]` marker used to avoid duplicates. Trigger a sync now with
`POST http://<ha-host>:3939/api/sync` (Authorization: Bearer <token>); progress is in the add-on log.

Limits: events are only ever created. If myclub moves or cancels an event, the new time is added and the
old copy stays until you delete it. The Google Calendar integration must be set up in HA first
(Settings > Devices & services > Add > Google Calendar).

## MCP through Nabu Casa (no extra tunnel)

On start the add-on installs a small custom integration (`custom_components/maiklubi_mcp`, via the
`homeassistant_config` mapping) and creates its config entry through HA's API. The integration registers
its own HA webhook and forwards it to this add-on's `/mcp/<token>` endpoint. Nabu Casa Remote UI exposes
`https://<your-id>.ui.nabu.casa/api/webhook/<id>` without HA login, so the long random webhook id is the secret.

1. Update/start the add-on. First time only: **restart Home Assistant** (a log line says so).
2. A persistent notification "maiklubi MCP" in HA shows the full URL.
3. Claude > Settings > Connectors > Add custom connector > paste that URL (leave OAuth fields blank).

It is independent of the HA-MCP webhook proxy add-on, which keeps serving HA-MCP. Requires Nabu Casa Remote UI enabled.
