// Pushes myclub.fi events into Home Assistant calendar entities (local_calendar, Google Calendar, ...)
// through Home Assistant's own calendar.create_event service, via the Supervisor proxy.
// Every created event carries a "[myclub:<key>] #<check code>" marker in its description. Events
// whose marker already exists are skipped; those that myclub has since moved, changed or cancelled
// are removed again, as long as nobody has edited them (see planCleanup).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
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

/* What myclub lists for each member and club, without the excluded members. */
export async function fetchPairs(cliBin, excludeMembers = []) {
  const { stdout } = await run(cliBin, ["events", "list", "--all-members", "--all-events", "--json"], {
    timeout: 120_000, maxBuffer: 20 * 1024 * 1024, env: process.env,
  });
  return withoutExcluded(parseConcatenatedJson(stdout), excludeMembers);
}

export function withoutExcluded(pairs, excludeMembers = []) {
  const skip = new Set(excludeMembers.map((m) => m.trim().toLowerCase()).filter(Boolean));
  return pairs.filter((pair) => !skip.has(String(pair.member ?? "").trim().toLowerCase()));
}

export function eventsInWindow(pairs, days) {
  const today = new Date();
  const from = ymd(today);
  const to = ymd(new Date(today.getTime() + days * 86400_000));
  const events = [];
  for (const pair of pairs) {
    for (const e of pair.events ?? []) {
      if (!e.starts_at) continue; // month-only entries have no usable time
      const day = e.starts_at.slice(0, 10);
      if (day >= from && day <= to) events.push(toCalendarEvent(pair, e));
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
  const key = `${ownerOf(pair)}|${e.id}@${start}`;
  const status = { yes: "Attending", no: "Not attending", maybe: "Maybe" }[e.indication];
  const summary = `${pair.member}: ${e.name}`;
  const location = e.venue || undefined;
  const head = [status && `RSVP: ${status}`, `${pair.club ?? ""}`].filter(Boolean).join("\n");
  return {
    summary,
    location,
    start_date_time: start,
    end_date_time: end,
    description: `${head}\n[myclub:${key}] #${checkCode([summary, location, head, start, end])}`,
    key,
  };
}

const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
/* A short code of what the sync wrote, kept beside the marker. When an event no longer matches
 * its code, somebody edited it by hand, and it is theirs from then on. */
const checkCode = (parts) => createHash("sha256").update(parts.map(tidy).join("\u0000")).digest("hex").slice(0, 12);
const ownerOf = (pair) => `${pair.member}|${String(pair.club ?? "").replace(/^https?:\/\//, "").split(".")[0]}`;
const wall = (value) => String(value?.dateTime ?? "").slice(0, 19).replace("T", " ");

/* A calendar event the sync wrote, taken apart; null for anything else, edited ones included. */
function ours(event) {
  const m = /^([\s\S]*?)\[myclub:([^\]]+)\](?: #([0-9a-f]+))?\s*$/.exec(event.description ?? "");
  const k = m && /^(.*)\|([^|@]+)@(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)$/.exec(m[2]);
  if (!k || !event.uid || event.recurrence_id || event.rrule) return null;
  const head = tidy(m[1]), start = wall(event.start), end = wall(event.end), member = k[1].split("|").slice(0, -1).join("|");
  const untouched = m[3]
    ? m[3] === checkCode([event.summary, event.location, head, start, end])
    // Written before there was a check code: go by the shape of the text
    : start === k[3] && String(event.summary ?? "").startsWith(`${member}: `) && /^(RSVP: (Attending|Not attending|Maybe) )?https?:\/\/\S+$/.test(head);
  if (!untouched) return null;
  return { uid: event.uid, key: m[2], owner: k[1], id: k[2], start, at: Date.parse(event.start?.dateTime), end, head, summary: tidy(event.summary), location: tidy(event.location) };
}

/* Which of the sync's own future events are out of date. When in doubt an event stays: a wrong
 * entry is a nuisance, a missing one is a missed game. */
export function planCleanup({ pairs, existing, now = Date.now() }) {
  const lists = new Map();
  for (const pair of pairs) {
    const timed = (pair.events ?? []).filter((e) => e.starts_at).map((e) => ({ id: String(e.id), ...toCalendarEvent(pair, e) }));
    const last = timed.reduce((max, e) => (e.start_date_time > max ? e.start_date_time : max), "");
    lists.set(ownerOf(pair), { timed, last, ids: new Set((pair.events ?? []).map((e) => String(e.id))) });
  }
  const out = [], seen = new Set();
  for (const raw of existing) {
    const e = ours(raw);
    if (!e || !(e.at > now)) continue;
    const list = lists.get(e.owner);
    if (!list?.timed.length) continue;
    const drop = (reason) => out.push({ uid: e.uid, key: e.key, reason });
    const same = list.timed.find((x) => x.key === e.key);
    if (same) {
      const fresh = tidy(same.description.split("[myclub:")[0]);
      if (tidy(same.summary) !== e.summary || tidy(same.location) !== e.location || fresh !== e.head || same.end_date_time !== e.end) drop("changed");
      else if (seen.has(e.key)) drop("duplicate");
      seen.add(e.key);
    } else if (list.timed.some((x) => x.id === e.id)) drop("moved");
    else if (!list.ids.has(e.id) && e.start <= list.last) drop("cancelled");
  }
  return out;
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

/* Home Assistant can add events through a service, but delete them only over its WebSocket. */
export function removeEvents(entity, uids, log = console.error) {
  const base = HA.replace(/^http/, "ws");
  const url = base.endsWith("/core/api") ? base.replace(/\/api$/, "/websocket") : `${base}/websocket`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    // One at a time: an online calendar refreshes itself after each
    const queue = [...uids];
    let id = 0, removed = 0;
    let timer;
    const finish = (err) => { clearTimeout(timer); ws.onclose = null; ws.close(); if (err) reject(err); else resolve(removed); };
    const next = () => {
      clearTimeout(timer);
      if (!queue.length) return finish();
      timer = setTimeout(() => finish(new Error("no answer from Home Assistant")), 30_000);
      ws.send(JSON.stringify({ id: ++id, type: "calendar/event/delete", entity_id: entity, uid: queue.shift() }));
    };
    timer = setTimeout(() => finish(new Error("no answer from Home Assistant")), 30_000);
    ws.onerror = () => finish(new Error("could not connect to Home Assistant"));
    ws.onclose = () => finish(new Error("Home Assistant closed the connection"));
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: process.env.SUPERVISOR_TOKEN }));
      else if (m.type === "auth_invalid") finish(new Error("Home Assistant refused the sign-in"));
      else if (m.type === "auth_ok") next();
      else if (m.type === "result" && m.id === id) {
        if (m.success) removed++;
        else log(`sync ${entity}: could not remove an old event: ${m.error?.message}`);
        next();
      }
    };
  });
}

async function readCalendar(entity, days) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + (days + 2) * 86400_000);
  const events = await ha(`/calendars/${encodeURIComponent(entity)}?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`);
  if (!Array.isArray(events)) throw new Error(`no events list for ${entity}`);
  const state = await ha(`/states/${encodeURIComponent(entity)}`);
  return { events, canDelete: ((state.attributes?.supported_features ?? 0) & 2) === 2 };
}

export async function syncOnce({ cliBin, entities, days, excludeMembers = [], log = console.error, fetchPairs: fetchThem = fetchPairs, removeEvents: remove = removeEvents }) {
  if (!entities.length) return { skipped: "no calendar_entities configured" };
  if (!process.env.SUPERVISOR_TOKEN) throw new Error("SUPERVISOR_TOKEN missing (homeassistant_api not enabled)");
  const pairs = await fetchThem(cliBin, excludeMembers);
  const wanted = eventsInWindow(pairs, days);
  const result = { events: wanted.length, created: 0, removed: 0, failed: 0, targets: {} };
  for (const entity of entities) {
    let calendar;
    try { calendar = await readCalendar(entity, days); }
    catch (e) { log(`sync ${entity}: cannot read existing events, skipping: ${e.message}`); result.targets[entity] = "unreadable"; continue; }
    const have = new Set(calendar.events.map((e) => MARK.exec(e.description ?? "")?.[1]).filter(Boolean));
    const cleanup = calendar.canDelete ? planCleanup({ pairs, existing: calendar.events }) : [];
    const changed = new Set(cleanup.filter((x) => x.reason === "changed").map((x) => x.key));
    const idOf = (key) => key.slice(0, key.lastIndexOf("@"));
    const made = new Set(), failed = new Set();
    for (const { key, ...ev } of wanted) {
      if (have.has(key) && !changed.has(key)) continue;
      try { await ha("/services/calendar/create_event", { entity_id: entity, ...ev }); made.add(key); }
      catch (e) { failed.add(idOf(key)); result.failed++; log(`sync ${entity}: create failed for "${ev.summary}": ${e.message}`); }
    }
    // Only now that the new versions exist do the old ones go
    const old = cleanup.filter((x) => !failed.has(idOf(x.key)) && (x.reason !== "changed" || made.has(x.key)));
    let removed = 0;
    if (old.length) {
      try { removed = await remove(entity, old.map((x) => x.uid), log); }
      catch (e) { log(`sync ${entity}: could not remove old events: ${e.message}`); }
    }
    result.created += made.size;
    result.removed += removed;
    result.targets[entity] = { created: made.size, removed };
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
  setInterval(tick, minutes * 60_000);
  return tick;
}
