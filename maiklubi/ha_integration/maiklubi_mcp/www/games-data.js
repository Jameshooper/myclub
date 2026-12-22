/* Which events the Games page shows. Pure functions, tested in tests/js. Times are myclub's
 * local wall-clock times ("2027-01-16T09:30:00"), the house's own. */
const time = (value) => { const t = new Date(value || "").getTime(); return Number.isFinite(t) ? t : null; };
export const startOf = (e) => time(e.start);
export const endOf = (e) => { const s = time(e.start), end = time(e.end); return end !== null && end > s ? end : s + 3600000; };
export const keyOf = (e) => `${e.club}/${e.id}`;

const ahead = (events, now) => (Array.isArray(events) ? events : [])
  .filter((e) => e && startOf(e) !== null && endOf(e) > now.getTime())
  .sort((a, b) => startOf(a) - startOf(b));

export const membersOf = (events, now = new Date()) => [...new Set(ahead(events, now).map((e) => e.member))].sort();

export const visible = (events, { member = "", practices = false } = {}, now = new Date()) =>
  ahead(events, now).filter((e) => (!member || e.member === member) && (practices || e.kind === "game"));

export function byMonth(events) {
  const groups = [];
  events.forEach((e) => {
    const month = e.start.slice(0, 7);
    if (!groups.length || groups[groups.length - 1].month !== month) groups.push({ month, events: [] });
    groups[groups.length - 1].events.push(e);
  });
  return groups;
}

/* Games of one child that are on at the same time */
export function overlaps(events) {
  const games = events.filter((e) => e.kind === "game"), out = new Set();
  games.forEach((a, i) => games.slice(i + 1).forEach((b) => {
    if (a.member === b.member && startOf(a) < endOf(b) && startOf(b) < endOf(a)) { out.add(keyOf(a)); out.add(keyOf(b)); }
  }));
  return out;
}
