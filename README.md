# myclub
# myclub (maiklubi Home Assistant add-on)
Unofficial Home Assistant add-on that wraps the [maiklubi](https://github.com/jannemakela/maiklubi) CLI for myclub.fi and exposes it as an MCP server and a REST API. See `maiklubi/DOCS.md`.

Install: Home Assistant > Settings > Add-ons > Add-on Store > ⋮ > Repositories > add `https://github.com/Jameshooper/myclub`.

It syncs events into HA calendars, adds a Games page to the sidebar and exposes the MCP through your Nabu Casa URL. See `maiklubi/DOCS.md`.

## Development

    cd maiklubi && npm ci && npm test      # the add-on
    node --test tests/js/*.test.mjs        # the Games page's logic
    pip install -r requirements_test.txt && pytest   # the integration, and the sync against a test calendar
