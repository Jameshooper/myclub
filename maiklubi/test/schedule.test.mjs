import test from "node:test";
import assert from "node:assert/strict";
import { toSchedule } from "../schedule.mjs";

const pair = (member, events, club = "https://team.myclub.fi") => ({ member, club, memberId: "1", events });
const ev = (o) => ({ id: 7, name: "Sarja", group: "T12", venue: "Halli", event_category: "Ottelu", starts_at: "2027-01-09T10:00:00", ends_at: "2027-01-09T11:00:00", indication: "yes", ...o });

test("an event is reduced to what the page shows", () => {
  assert.deepEqual(toSchedule([pair("24 Child One", [ev({ secret: "x" })])]), [{
    id: "7", member: "Child One", club: "team", name: "Sarja", group: "T12", venue: "Halli", kind: "game",
    start: "2027-01-09T10:00:00", end: "2027-01-09T11:00:00", reply: "yes", url: "https://team.myclub.fi/flow/events/7",
  }]);
});

test("kinds, sorting and unknown replies", () => {
  const got = toSchedule([pair("A", [ev({ id: 2, starts_at: "2027-02-01T10:00:00", event_category: "Harjoitus", indication: undefined }),
    ev({ id: 1, event_category: "Muu", indication: "odd" })])]);
  assert.deepEqual(got.map((e) => [e.id, e.kind, e.reply]), [["1", "other", "no_response"], ["2", "practice", "no_response"]]);
});

test("excluded members and events without a time are left out", () => {
  const got = toSchedule([pair("A", [ev({ starts_at: undefined })]), pair("Left Out", [ev({})])], ["left out"]);
  assert.deepEqual(got, []);
});

test("a link is only made for a myclub.fi club and a numeric id", () => {
  assert.equal(toSchedule([pair("A", [ev({})], "javascript:alert(1)")])[0].url, null);
  assert.equal(toSchedule([pair("A", [ev({})], "https://myclub.fi.evil.example")])[0].url, null);
  assert.equal(toSchedule([pair("A", [ev({ id: "7/../x" })])])[0].url, null);
});

test("a missing or odd end is dropped", () => {
  assert.equal(toSchedule([pair("A", [ev({ ends_at: undefined })])])[0].end, null);
  assert.equal(toSchedule([pair("A", [ev({ ends_at: "2027-01-09T09:00:00" })])])[0].end, null);
});
