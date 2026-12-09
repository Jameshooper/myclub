#!/usr/bin/with-contenv bashio
export MAIKLUBI_EMAIL="$(bashio::config 'email')"
export MAIKLUBI_PASSWORD="$(bashio::config 'password')"
TOKEN="$(bashio::config 'mcp_token')"
if [ -z "$TOKEN" ]; then
  [ -f /data/token ] || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > /data/token
  TOKEN="$(cat /data/token)"
  bashio::log.info "No mcp_token set; generated one, stored in /data/token (shown below once)."
  bashio::log.info "Token: ${TOKEN}"
fi
export SYNC_CALENDARS="$(bashio::config 'calendar_entities' | paste -sd, -)"
export SYNC_EXCLUDE_MEMBERS="$(bashio::config 'exclude_members' | paste -sd'|' -)"
export SYNC_DAYS="$(bashio::config 'sync_days')" SYNC_MINUTES="$(bashio::config 'sync_minutes')"
export MAIKLUBI_CONFIG_PATH=/data/maiklubi/config.json
export MCP_BEARER_TOKEN="$TOKEN" PORT=3939 MAIKLUBI_BIN=/app/node_modules/.bin/maiklubi
exec node /app/server.mjs
