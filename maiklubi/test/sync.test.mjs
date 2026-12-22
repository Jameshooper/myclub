import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { toCalendarEvent, planCleanup, parseConcatenatedJson } from "../sync.mjs";

const NOW = Date.parse("2027-01-01T12:00:00+02:00");
const club = "https://team.myclub.fi";
const ev = (id, start, o = {}) => ({ id, name: "Treenit", venue: "Halli", starts_at: start, ends_at: null, indication: "yes", ...o });
const pair = (events, member = "24 Kid") => ({ member, club, events });
/* What Home Assistant's calendar gives back for an event the sync once wrote */
const stored = (p, e, o = {}) => {
  const c = toCalendarEvent(p, e);
  return { uid: `u-${e.id}-${c.start_date_time}`, summary: c.summary, location: c.location, description: c.description,
    start: { dateTime: c.start_date_time.replace(" ", "T") + "+02:00" }, end: { dateTime: c.end_date_time.replace(" ", "T") + "+02:00" }, ...o };
};
const plan = (pairs, existing) => planCleanup({ pairs, existing, now: NOW });

test("a moved practice loses its old time", () => {
  const p = pair([ev(1, "2027-01-10T16:00:00")]);
  const old = stored(p, ev(1, "2027-01-09T09:30:00"));
  assert.deepEqual(plan([p], [old, stored(p, ev(1, "2027-01-10T16:00:00"))]).map((x) => [x.uid, x.reason]), [[old.uid, "moved"]]);
});

test("a cancelled one goes, but only up to the last date myclub lists", () => {
  const p = pair([ev(1, "2027-02-01T16:00:00")]);
  const inside = stored(p, ev(2, "2027-01-15T16:00:00")), beyond = stored(p, ev(3, "2027-03-01T16:00:00"));
  assert.deepEqual(plan([p], [inside, beyond]).map((x) => [x.uid, x.reason]), [[inside.uid, "cancelled"]]);
});

test("an empty or missing answer removes nothing", () => {
  const old = stored(pair([]), ev(2, "2027-01-15T16:00:00"));
  assert.deepEqual(plan([pair([])], [old]), []);
  assert.deepEqual(plan([], [old]), []);
  assert.deepEqual(plan([pair([ev(9, "2027-02-01T16:00:00")], "Other Kid")], [old]), []);
});

test("an id listed without a time removes nothing", () => {
  const p = pair([ev(1, undefined), ev(5, "2027-02-01T16:00:00")]);
  assert.deepEqual(plan([p], [stored(p, ev(1, "2027-01-15T16:00:00"))]), []);
});

test("past events, other people's events and edited ones stay", () => {
  const p = pair([ev(5, "2027-02-01T16:00:00")]);
  const e = ev(2, "2027-01-15T16:00:00");
  assert.deepEqual(plan([p], [
    stored(p, ev(2, "2026-12-15T16:00:00")),
    { uid: "x", summary: "Dentist", description: "", start: { dateTime: "2027-01-15T16:00:00+02:00" } },
    stored(p, e, { description: `Bring oranges\n${stored(p, e).description}` }),
    stored(p, e, { summary: "Kid practice, granny drives" }),
    stored(p, e, { uid: undefined }),
  ]), []);
});

test("a changed place or reply replaces the event", () => {
  const p = pair([ev(1, "2027-01-10T16:00:00", { venue: "Uusi halli" })]);
  const old = stored(p, ev(1, "2027-01-10T16:00:00"));
  assert.deepEqual(plan([p], [old]), [{ uid: old.uid, key: toCalendarEvent(p, p.events[0]).key, reason: "changed" }]);
  const q = pair([ev(1, "2027-01-10T16:00:00", { indication: "no" })]);
  assert.equal(plan([q], [old])[0].reason, "changed");
  assert.deepEqual(plan([pair([ev(1, "2027-01-10T16:00:00")])], [old]), []);
});

test("a copy written twice is reduced to one", () => {
  const p = pair([ev(1, "2027-01-10T16:00:00")]);
  const a = stored(p, p.events[0]), b = { ...stored(p, p.events[0]), uid: "second" };
  assert.deepEqual(plan([p], [a, b]).map((x) => [x.uid, x.reason]), [["second", "duplicate"]]);
});

test("a small hand edit is noticed, also in the title or place", () => {
  const p = pair([ev(5, "2027-02-01T16:00:00")]);
  const e = ev(2, "2027-01-15T16:00:00");
  assert.deepEqual(plan([p], [
    stored(p, e, { summary: `${stored(p, e).summary} (granny drives)` }),
    stored(p, e, { location: "Halli, back door" }),
    stored(p, e, { start: { dateTime: "2027-01-15T17:00:00+02:00" } }),
  ]), []);
});

test("events written before the check code existed are recognised", () => {
  const p = pair([ev(5, "2027-02-01T16:00:00")]);
  const old = stored(p, ev(2, "2027-01-15T16:00:00"));
  old.description = old.description.replace(/ #[0-9a-f]+$/, "");
  assert.deepEqual(plan([p], [old]).map((x) => x.reason), ["cancelled"]);
  old.description = `Bring oranges\n${old.description}`;
  assert.deepEqual(plan([p], [old]), []);
});

test("line endings changed by a calendar do not count as an edit", () => {
  const p = pair([ev(5, "2027-02-01T16:00:00")]);
  const old = stored(p, ev(2, "2027-01-15T16:00:00"));
  old.description = old.description.replace(/\n/g, "\r\n") + "\n";
  assert.equal(plan([p], [old]).length, 1);
});

test("concatenated answers are split, braces in strings included", () => {
  assert.deepEqual(parseConcatenatedJson('{"a":"}{"}\n{"b":2}'), [{ a: "}{" }, { b: 2 }]);
});

test("syncOnce against a small Home Assistant: adds, replaces and removes, in a safe order", async () => {
  const day = (n) => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const p = pair([ev(1, `${day(3)}T16:00:00`), ev(2, `${day(5)}T16:00:00`, { venue: "Uusi" }), ev(3, `${day(20)}T16:00:00`)]);
  const events = [stored(p, ev(1, `${day(2)}T09:30:00`)), stored(p, ev(2, `${day(5)}T16:00:00`)), stored(p, ev(8, `${day(4)}T10:00:00`))];
  const log = [];
  let features = 3;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url.startsWith("/api/calendars/")) return res.end(JSON.stringify(events));
      if (req.url.startsWith("/api/states/")) return res.end(JSON.stringify({ attributes: { supported_features: features } }));
      const b = JSON.parse(body);
      log.push(["create", b.summary, b.start_date_time.slice(0, 10), b.location]);
      if (b.location === "Uusi" && globalThis.refuseCreate) { res.statusCode = 500; return res.end("{}"); }
      res.end("[]");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.HA_API_URL = `http://127.0.0.1:${server.address().port}/api`;
  process.env.SUPERVISOR_TOKEN = "test";
  const { syncOnce } = await import(`../sync.mjs?e2e`);
  const remove = async (entity, uids) => { uids.forEach((u) => log.push(["delete", u])); return uids.length; };
  const run = () => syncOnce({ entities: ["calendar.a"], days: 60, log: () => {}, fetchPairs: async () => [p], removeEvents: remove });

  const r = await run();
  assert.equal(r.created, 3); // the new time of 1, the new place of 2, and 3
  assert.equal(r.removed, 3); // the old time of 1, the old place of 2, and cancelled 8
  assert.ok(log.findIndex((x) => x[0] === "delete") > log.findLastIndex((x) => x[0] === "create"));

  log.length = 0; globalThis.refuseCreate = true;
  const failed = await run();
  assert.equal(failed.failed, 1);
  assert.ok(!log.some((x) => x[0] === "delete" && x[1].startsWith("u-2-")), "the old copy stays when its replacement failed");

  log.length = 0; globalThis.refuseCreate = false; features = 1;
  assert.equal((await run()).removed, 0); // this calendar cannot delete, so nothing is replaced either
  assert.ok(!log.some((x) => x[3] === "Uusi"));
  server.close();
});
