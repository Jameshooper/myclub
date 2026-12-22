// What the Games page shows: each member's events, reduced to the fields it needs.
import { withoutExcluded } from "./sync.mjs";

const KIND = { Ottelu: "game", Harjoitus: "practice" };
const REPLIES = new Set(["yes", "no", "maybe"]);
const text = (v) => String(v ?? "").trim();

export function toSchedule(pairs, excludeMembers = []) {
  const events = [];
  for (const pair of withoutExcluded(pairs, excludeMembers)) {
    const club = /^https:\/\/([a-z0-9-]+)\.myclub\.fi\/?$/i.exec(text(pair.club))?.[1] ?? "";
    for (const e of pair.events ?? []) {
      if (!e.starts_at) continue;
      const id = text(e.id);
      events.push({
        id,
        // Some clubs put the shirt number before the name
        member: text(pair.member).replace(/^\d+\s+/, ""),
        club,
        name: text(e.name),
        group: text(e.group),
        venue: text(e.venue),
        kind: KIND[e.event_category] ?? "other",
        start: e.starts_at,
        end: e.ends_at && e.ends_at > e.starts_at ? e.ends_at : null,
        reply: REPLIES.has(e.indication) ? e.indication : "no_response",
        url: club && /^\d+$/.test(id) ? `https://${club}.myclub.fi/flow/events/${id}` : null,
      });
    }
  }
  return events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}
