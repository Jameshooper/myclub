// Installs the maiklubi_mcp custom integration into HA's config dir and creates its config entry,
// so the MCP endpoint is reachable through the Nabu Casa webhook. Retries until HA has loaded it
// (a one-time HA restart is needed after the files are first copied).
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ha } from "./sync.mjs";

const CONFIG_DIR = process.env.HA_CONFIG_DIR || "/homeassistant";
const DATA_DIR = process.env.DATA_DIR || "/data";
const SRC = process.env.INTEGRATION_SRC || "/app/ha_integration/maiklubi_mcp";
const DEST = `${CONFIG_DIR}/custom_components/maiklubi_mcp`;
const DOMAIN = "maiklubi_mcp";

function webhookId() {
  const f = `${DATA_DIR}/webhook_id`;
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  const id = `maiklubi_${randomBytes(16).toString("hex")}`;
  writeFileSync(f, id);
  return id;
}

export function startHaSetup({ token, port, log = console.error }) {
  if (!existsSync(CONFIG_DIR)) { log("ha-setup: config dir not mapped, skipping integration install"); return; }
  const before = existsSync(`${DEST}/manifest.json`) ? readFileSync(`${DEST}/manifest.json`, "utf8") : "";
  mkdirSync(DEST, { recursive: true });
  cpSync(SRC, DEST, { recursive: true });
  const changed = before !== readFileSync(`${DEST}/manifest.json`, "utf8");
  if (changed) log("ha-setup: installed/updated custom_components/maiklubi_mcp. Restart Home Assistant to load it.");

  let done = false, warned = false;
  const attempt = async () => {
    if (done) return;
    try {
      const entries = await ha("/config/config_entries/entry");
      const mine = Array.isArray(entries) ? entries.find((e) => e.domain === DOMAIN) : null;
      if (mine) {
        if (mine.state !== "loaded") {
          await ha(`/config/config_entries/entry/${mine.entry_id}/reload`, {});
          log(`ha-setup: maiklubi_mcp was ${mine.state}; reloaded`);
        } else log("ha-setup: maiklubi_mcp already configured");
        done = true; return;
      }
      const flow = await ha("/config/config_entries/flow", { handler: DOMAIN });
      const res = await ha(`/config/config_entries/flow/${flow.flow_id}`, {
        url: `http://${process.env.HOSTNAME_DNS || "e91e5bf2-maiklubi"}:${port}/mcp/${token}`,
        webhook_id: webhookId(),
      });
      done = res.type === "create_entry";
      log(done ? "ha-setup: maiklubi_mcp configured; the Claude link is under Settings > Devices & services > maiklubi MCP > Configure" : `ha-setup: unexpected flow result ${res.type}`);
    } catch (e) {
      if (!warned) { warned = true; log(`ha-setup: waiting for Home Assistant to load the integration (restart HA once): ${String(e.message).slice(0, 120)}`); }
    }
  };
  setTimeout(attempt, Number(process.env.SETUP_DELAY_MS) || 20_000);
  setInterval(attempt, Number(process.env.SETUP_RETRY_MS) || 60_000);
}
