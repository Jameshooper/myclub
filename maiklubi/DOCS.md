# maiklubi
Set email + password (myclub.fi) in Configuration. Leave mcp_token empty to auto-generate (see log).

- MCP: http://<ha-host>:3939/mcp/<token>  (expose over HTTPS for the Claude app, e.g. Cloudflare Tunnel or Nabu Casa-free reverse proxy)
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
