import test from "node:test";
import assert from "node:assert/strict";
import { membersOf, visible, byMonth, overlaps } from "../../maiklubi/ha_integration/maiklubi_mcp/www/games-data.js";

const NOW = new Date("2027-01-05T12:00:00");
let n = 0;
const ev = (member, kind, start, end = null) => ({ id: String(++n), club: "team", member, kind, start, end });
const game1 = ev("A", "game", "2027-01-09T10:00:00", "2027-01-09T11:00:00");
const practice = ev("A", "practice", "2027-01-06T18:00:00");
const game2 = ev("B", "game", "2027-02-10T10:00:00");
const past = ev("B", "game", "2027-01-05T09:00:00", "2027-01-05T10:00:00");
const running = ev("B", "game", "2027-01-05T11:30:00");
const all = [game2, practice, game1, past, running];

test("games only by default, soonest first, finished ones gone", () => {
  assert.deepEqual(visible(all, {}, NOW), [running, game1, game2]);
});
test("one child, and practices when asked", () => {
  assert.deepEqual(visible(all, { member: "A" }, NOW), [game1]);
  assert.deepEqual(visible(all, { member: "A", practices: true }, NOW), [practice, game1]);
});
test("children by name, only those with something ahead", () => {
  assert.deepEqual(membersOf([...all, ev("C", "game", "2026-12-01T10:00:00")], NOW), ["A", "B"]);
  assert.deepEqual(membersOf(undefined, NOW), []);
});
test("grouped by month", () => {
  assert.deepEqual(byMonth([game1, game2]).map((g) => [g.month, g.events.length]), [["2027-01", 1], ["2027-02", 1]]);
});
test("overlap needs the same child and two games", () => {
  const a = ev("A", "game", "2027-03-13T16:15:00", "2027-03-13T18:00:00");
  const b = ev("A", "game", "2027-03-13T17:00:00");
  const other = ev("B", "game", "2027-03-13T17:00:00");
  const train = ev("A", "practice", "2027-03-13T17:00:00");
  assert.deepEqual([...overlaps([a, b, other, train])].sort(), [a, b].map((e) => `team/${e.id}`).sort());
  const after = ev("A", "game", "2027-03-13T18:00:00");
  assert.equal(overlaps([a, after]).size, 0); // back to back is not an overlap
});
test("events with an unreadable time are ignored", () => {
  assert.deepEqual(visible([ev("A", "game", "soon"), null], {}, NOW), []);
});
