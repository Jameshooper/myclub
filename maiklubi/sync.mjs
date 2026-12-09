// Pushes myclub.fi events into Home Assistant calendar entities (local_calendar, Google Calendar, ...)
// through Home Assistant's own calendar.create_event service, via the Supervisor proxy.
// Idempotent: every created event carries a "[myclub:<key>]" marker in its description,
// and events whose marker already exists in the target calendar are skipped.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const HA = process.env.HA_API_URL || "http://supervisor/core/api";
const MARK = /\[myclub:([^\]]+)\]/;

// `maiklubi ... --all-members --json` prints one pretty-printed JSON object per member/club
// pair, back to back. Split them by brace depth (string-aware).
export function parseConcatenatedJson(text) {
  const out = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth++ === 0) start = i; }
    else if (c === "}" && --depth === 0 && start >= 0) {
      try { out.push(JSON.parse(text.slice(start, i + 1))); } catch { /* skip bad chunk */ }
      start = -1;
    }
  }
  return out;
}

export async function fetchEvents(cliBin, days, excludeMembers = []) {
  const { stdout } = await run(cliBin, ["events", "list", "--all-members", "--all-events", "--json"], {
    timeout: 120_000, maxBuffer: 20 * 1024 * 1024, env: process.env,
  });
  const today = new Date();
  const from = ymd(today);
  const to = ymd(new Date(today.getTime() + days * 86400_000));
  const events = [];
  const skip = new Set(excludeMembers.map((m) => m.trim().toLowerCase()).filter(Boolean));
  for (const pair of parseConcatenatedJson(stdout)) {
    if (skip.has(String(pair.member ?? "").trim().toLowerCase())) continue;
    for (const e of pair.events ?? []) {
      if (!e.starts_at) continue; // month-only entries have no usable time
      const day = e.starts_at.slice(0, 10);
      if (day < from || day > to) continue;
      events.push(toCalendarEvent(pair, e));
    }
  }
  return events;
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const hasSec = (s) => /T\d\d:\d\d:\d\d/.test(s);
// "2026-12-03T17:30:00" -> "2026-12-03 17:30:00" (naive = Home Assistant's local time zone)
const haTime = (s) => s.replace("T", " ").slice(0, hasSec(s) ? 19 : 16) + (hasSec(s) ? "" : ":00");

export function toCalendarEvent(pair, e) {
  const start = haTime(e.starts_at);
  let end = e.ends_at ? haTime(e.ends_at) : null;
  if (!end || end <= start) end = plusHour(start);
  const key = `${pair.member}|${String(pair.club ?? "").replace(/^https?:\/\//, "").split(".")[0]}|${e.id}@${start}`;
  const status = { yes: "Attending", no: "Not attending", maybe: "Maybe" }[e.indication];
  return {
    summary: `${pair.member}: ${e.name}`,
    location: e.venue || undefined,
    start_date_time: start,
    end_date_time: end,
    description: [status && `RSVP: ${status}`, `${pair.club ?? ""}`, `[myclub:${key}]`].filter(Boolean).join("\n"),
    key,
  };
}
// Wall-clock arithmetic in UTC so the process time zone cannot shift the digits.
function plusHour(t) {
  const [d, h] = t.split(" ");
  const [y, mo, da] = d.split("-").map(Number);
  const [hh, mm, ss] = h.split(":").map(Number);
  return new Date(Date.UTC(y, mo - 1, da, hh + 1, mm, ss)).toISOString().slice(0, 19).replace("T", " ");
}

export async function ha(path, body) {
  const r = await fetch(`${HA}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${process.env.SUPERVISOR_TOKEN}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`HA ${path} -> ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

async function existingKeys(entity, days) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + (days + 2) * 86400_000);
  const r = await ha("/services/calendar/get_events?return_response", {
    entity_id: entity, start_date_time: start.toISOString(), end_date_time: end.toISOString(),
  });
  const events = r.service_response?.[entity]?.events;
  if (!Array.isArray(events)) throw new Error(`calendar.get_events returned no events list for ${entity}`);
  return new Set(events.map((e) => MARK.exec(e.description ?? "")?.[1]).filter(Boolean));
}

export async function syncOnce({ cliBin, entities, days, excludeMembers = [], log = console.error }) {
  if (!entities.length) return { skipped: "no calendar_entities configured" };
  if (!process.env.SUPERVISOR_TOKEN) throw new Error("SUPERVISOR_TOKEN missing (homeassistant_api not enabled)");
  const events = await fetchEvents(cliBin, days, excludeMembers);
  const result = { events: events.length, created: 0, failed: 0, targets: {} };
  for (const entity of entities) {
    let have;
    try { have = await existingKeys(entity, days); }
    catch (e) { log(`sync ${entity}: cannot read existing events, skipping: ${e.message}`); result.targets[entity] = "unreadable"; continue; }
    let made = 0;
    for (const { key, ...ev } of events) {
      if (have.has(key)) continue;
      try { await ha("/services/calendar/create_event", { entity_id: entity, ...ev }); made++; }
      catch (e) { result.failed++; log(`sync ${entity}: create failed for "${ev.summary}": ${e.message}`); }
    }
    result.created += made;
    result.targets[entity] = made;
  }
  return result;
}

export function startSyncLoop({ cliBin, entities, days, minutes, excludeMembers = [], log = console.error }) {
  if (!entities.length) { log("calendar sync disabled (calendar_entities is empty)"); return; }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { log(`calendar sync: ${JSON.stringify(await syncOnce({ cliBin, entities, days, excludeMembers, log }))}`); }
    catch (e) { log(`calendar sync failed: ${e.message}`); }
    finally { busy = false; }
  };
  setTimeout(tick, 15_000);
  setInterval(tick, minutes * 60_000);
  return tick;
}
