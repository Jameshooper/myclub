/* Games - the kids' games and practices from myclub.fi.
 *
 * A front-end panel inside Home Assistant's own page, with the normal login. It asks Home
 * Assistant for one thing, the schedule (maiklubi_mcp/schedule), and changes nothing: replying
 * is done on myclub.fi, which each event links to. Koti shows this page as its Games tab. */

/* The shared look and this page's data code, loaded with this file's own ?v= suffix so a new version
 * reaches phones. Never wait for them at the top of this file: Home Assistant opens the page as soon
 * as the file has loaded, and a page that is not registered by then stays blank. */
const local = (file, n) => new URL(`./${file}${new URL(import.meta.url).search || "?v="}${n ? `&try=${n}` : ""}`, import.meta.url);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const waiting = new Set();
let HOME_CSS = "", membersOf, visible, byMonth, overlaps, keyOf;
const wait = (page, text = "Loading…") => {
  const note = document.createElement("p");
  note.setAttribute("role", "status");
  note.style.cssText = "margin:0;padding:40vh 24px 0;text-align:center;font:16px -apple-system,system-ui,sans-serif;color:var(--secondary-text-color,#777)";
  note.textContent = text;
  page.shadowRoot.replaceChildren(note);
};
(async () => {
  for (let n = 0; !HOME_CSS; n++) {
    try {
      const [css, data] = await Promise.race([
        Promise.all([fetch(local("home.css", n)), import(local("games-data.js", n))]),
        pause(10000).then(() => { throw new Error("timeout"); }),
      ]);
      if (!css.ok) throw new Error(`home.css: ${css.status}`);
      const text = await css.text();
      ({ membersOf, visible, byMonth, overlaps, keyOf } = data);
      HOME_CSS = text;
    } catch (_) {  // a phone waking up often has no connection for a moment
      if (n > 1) waiting.forEach((page) => wait(page, "No connection to Home Assistant. Trying again…"));
      await pause(Math.min(500 * 2 ** n, 8000));
    }
  }
  waiting.forEach((page) => { page.shadowRoot.replaceChildren(); if (page._hass) page.hass = page._hass; });
  waiting.clear();
})();

const CSS = `
* { box-sizing: border-box; min-width: 0; }
button { font: inherit; color: inherit; cursor: pointer; }
.bar { position: sticky; top: 0; z-index: 3; display: none; padding: 10px 16px; }
:host([narrow]:not([embedded])) .bar { display: flex; }
.menu { width: 44px; height: 44px; border-radius: 22px; display: grid; place-items: center; padding: 0; }
.page { position: relative; z-index: 1; max-width: 760px; margin: 0 auto; padding: 16px 16px calc(28px + env(safe-area-inset-bottom));
  display: flex; flex-direction: column; gap: 14px; }
.controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.seg { display: flex; gap: 2px; padding: 3px; border-radius: 16px; overflow-x: auto; }
.seg button { border: 0; background: none; border-radius: 13px; min-height: 44px; padding: 0 18px; font-size: 15px; font-weight: 600; color: var(--k-muted); white-space: nowrap; }
.seg button[aria-pressed="true"] { background: color-mix(in srgb, var(--k-card) 75%, transparent); color: var(--k-ink); box-shadow: 0 2px 8px rgba(0,0,0,.14); }
.toggle { display: flex; align-items: center; gap: 10px; min-height: 44px; font-size: 15px; cursor: pointer; }
h2 { margin: 6px 4px -6px; font-size: 16px; font-weight: 650; }
.list { padding: 4px 16px; }
.event { display: grid; grid-template-columns: 58px minmax(0, 1fr) auto; gap: 4px 12px; align-items: center; padding: 12px 0; color: inherit; text-decoration: none; }
.event + .event { border-top: 1px solid var(--k-line); }
.when { text-align: center; } .when b { display: block; font-size: 22px; line-height: 1.1; font-weight: 650; } .when span { font-size: 12px; color: var(--k-muted); }
.what b { display: block; font-size: 16px; font-weight: 600; }
.what span { display: block; font-size: 14px; color: var(--k-muted); }
.st { font-size: 13px; font-weight: 600; text-align: right; }
.go { color: var(--k-green); } .ask { color: var(--k-warn); } .no { color: var(--k-muted); }
.clash { grid-column: 2 / -1; font-size: 13px; font-weight: 600; color: var(--k-red); }
.practice .what b { font-weight: 500; }
.note { font-size: 13px; color: var(--k-muted); margin: 0 4px; }
.empty { padding: 32px 20px; text-align: center; color: var(--k-muted); } .empty b { display: block; color: var(--k-ink); font-size: 18px; margin-bottom: 4px; }
`;

const REPLY = { yes: ["Going", "go"], no: ["Not going", "no"], maybe: ["Maybe", "ask"], no_response: ["Needs reply", "ask"] };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const first = (name) => String(name || "").split(" ")[0];
const link = (url) => (/^https:\/\/[a-z0-9-]+\.myclub\.fi\/flow\/events\/\d+$/i.test(url || "") ? url : "");

class GamesPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    if (!HOME_CSS) { waiting.add(this); wait(this); }
    this._events = null;   // null until the first answer
    this._member = "";
    this._practices = false;
    this._error = false;
  }

  set panel(_) { /* nothing to choose */ }
  set route(_) { }
  set narrow(n) { this.toggleAttribute("narrow", !!n); }
  set hass(h) {
    this._hass = h;
    this.toggleAttribute("dark", !!(h && h.themes && h.themes.darkMode));
    if (!HOME_CSS) return;  // set again when the look has loaded
    if (!this._built) { this._build(); this._load(); }
  }

  connectedCallback() {
    // Home Assistant keeps the answer for 15 minutes, so asking often costs myclub nothing
    this._tick = setInterval(() => this._load(), 60000);
    if (this._built) this._load();
  }
  disconnectedCallback() { clearInterval(this._tick); }

  async _load() {
    if (!this._hass || this._loading) return;
    this._loading = true;
    try {
      const r = await this._hass.callWS({ type: "maiklubi_mcp/schedule" });
      this._events = Array.isArray(r.events) ? r.events : [];
      this._stale = !!r.stale;
      this._fetched = r.fetched_at;
      this._error = false;
    } catch (_) { this._error = true; }
    this._loading = false;
    this._draw();
  }

  _build() {
    this._built = true;
    this.shadowRoot.innerHTML = `<style>${HOME_CSS}${CSS}</style>
      <div class="bar"><button class="menu k-glass" aria-label="Open sidebar"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button></div>
      <div class="page">
        <div><h1 class="k-title">Games</h1></div>
        <div class="controls"><div class="seg k-glass" role="group" aria-label="Child"></div>
          <label class="toggle"><span id="pl">Show practices</span><button class="k-switch" role="switch" aria-labelledby="pl" aria-checked="false"></button></label></div>
        <div id="list" aria-live="polite"></div>
        <p class="note" id="note"></p>
      </div>`;
    const $ = (q) => this.shadowRoot.querySelector(q);
    $(".menu").addEventListener("click", () => this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true })));
    $(".seg").addEventListener("click", (ev) => {
      const b = ev.target.closest("button");
      if (b) { this._member = b.dataset.member; this._draw(); }
    });
    $(".k-switch").addEventListener("click", (ev) => {
      this._practices = !this._practices;
      ev.currentTarget.setAttribute("aria-checked", String(this._practices));
      this._draw();
    });
    this._draw();
  }

  _draw() {
    if (!this._built) return;
    const root = this.shadowRoot, seg = root.querySelector(".seg"), list = root.getElementById("list");
    const names = membersOf(this._events);
    if (this._member && !names.includes(this._member)) this._member = "";
    // Only rebuilt when the children change, so a button keeps the keyboard focus
    const want = names.join("\n");
    if (seg.dataset.names !== want) {
      seg.dataset.names = want;
      seg.innerHTML = [["", "All"], ...names.map((n) => [n, first(n)])].map(([v, n]) => `<button data-member="${esc(v)}">${esc(n)}</button>`).join("");
    }
    seg.classList.toggle("k-glass", names.length > 1);
    seg.style.display = names.length > 1 ? "" : "none";
    seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.member === this._member)));

    if (this._events === null) {
      list.innerHTML = this._error
        ? `<div class="k-glass empty"><b>No games to show yet</b>myclub has not answered. The page tries again every minute.</div>`
        : `<div class="k-glass empty">Loading…</div>`;
      root.getElementById("note").textContent = "";
      return;
    }
    const events = visible(this._events, { member: this._member, practices: this._practices });
    const clash = overlaps(events);
    list.innerHTML = events.length ? byMonth(events).map((g) => `<h2>${esc(this._month(g.month))}</h2><div class="k-glass list" style="margin:14px 0">${g.events.map((e) => this._event(e, clash)).join("")}</div>`).join("")
      : `<div class="k-glass empty"><b>${this._practices ? "Nothing coming up" : "No games coming up"}</b>${this._practices ? "" : "Turn on practices to see the rest."}</div>`;
    const at = this._fetched ? new Date(this._fetched).toLocaleTimeString(this._lang(), { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
    root.getElementById("note").textContent = `${this._stale || this._error ? "myclub is not answering, so this may be out of date. " : ""}Checked at ${at}. Tap an event to reply on myclub.`;
  }

  _lang() { return (this._hass.locale && this._hass.locale.language) || "en"; }
  _month(m) { return new Date(`${m}-15T12:00:00`).toLocaleDateString(this._lang(), { month: "long", year: "numeric" }); }

  _event(e, clash) {
    const d = new Date(e.start), [reply, tone] = REPLY[e.reply] || ["", ""], href = link(e.url);
    const day = d.toLocaleDateString(this._lang(), { weekday: "short" });
    const inner = `<span class="when"><span>${esc(day)}</span><b>${d.getDate()}</b><span>${esc(e.start.slice(11, 16))}</span></span>
      <span class="what"><b>${esc(first(e.member))} · ${esc(e.name)}</b><span>${esc(e.venue || e.group)}</span></span>
      <span class="st ${tone}">${esc(reply)}</span>
      ${clash.has(keyOf(e)) ? `<span class="clash">Overlaps another game</span>` : ""}`;
    const cls = `event ${e.kind === "game" ? "game" : "practice"}`;
    return href ? `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : `<div class="${cls}">${inner}</div>`;
  }
}

if (!customElements.get("myclub-games-panel")) customElements.define("myclub-games-panel", GamesPanel);
