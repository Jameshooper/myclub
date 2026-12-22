#!/usr/bin/env node
// MCP wrapper around the maiklubi CLI (https://github.com/jannemakela/maiklubi).
// Transports: stdio (default) or streamable HTTP (PORT set, bearer-token protected).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { fetchPairs, startSyncLoop, syncOnce } from "./sync.mjs";
import { toSchedule } from "./schedule.mjs";
import { startHaSetup } from "./ha-setup.mjs";
import { retryBootstrap } from "./bootstrap.mjs";

const run = promisify(execFile);
const CLI = process.env.MAIKLUBI_BIN || "maiklubi";

async function cli(args) {
  try {
    const { stdout } = await run(CLI, [...args, "--json"], {
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
      env: process.env,
    });
    return { content: [{ type: "text", text: stdout.trim() || "(no output)" }] };
  } catch (e) {
    const msg = (e.stderr || e.stdout || e.message || "").toString().trim();
    return { isError: true, content: [{ type: "text", text: `maiklubi failed: ${msg}` }] };
  }
}

const who = {
  member: z.string().optional().describe("Family member name (see users_list)"),
  club: z.string().optional().describe("Club slug or URL; needed if member is in several clubs"),
};
const whoArgs = (a) => [
  ...(a.member ? ["--member", a.member] : []),
  ...(a.club ? ["--club", a.club] : []),
];
const ro = { readOnlyHint: true, openWorldHint: true };

function build() {
  const s = new McpServer({ name: "maiklubi", version: "0.3.1" });

  s.registerTool("summary", {
    description: "Best starting point: upcoming events with RSVP status, open invoices and recent notifications. Use all_members for the whole family.",
    inputSchema: { ...who, all_members: z.boolean().optional(), days: z.number().int().min(1).max(90).optional().describe("Lookahead, default 14") },
    annotations: ro,
  }, (a) => cli(["summary", ...(a.all_members ? ["--all-members"] : whoArgs(a)), ...(a.days ? ["--days", String(a.days)] : [])]));

  s.registerTool("events_list", {
    description: "List upcoming events with RSVP status.",
    inputSchema: { ...who, all_members: z.boolean().optional(), with_participants: z.boolean().optional() },
    annotations: ro,
  }, (a) => cli(["events", "list", ...(a.all_members ? ["--all-members"] : whoArgs(a)), ...(a.with_participants ? ["--with-participants"] : [])]));

  s.registerTool("events_participants", {
    description: "Who is attending an event.",
    inputSchema: { ...who, id: z.string() },
    annotations: ro,
  }, (a) => cli(["events", "participants", ...whoArgs(a), "--id", a.id]));

  s.registerTool("events_comments", {
    description: "Discussion thread of an event (e.g. carpooling).",
    inputSchema: { ...who, id: z.string() },
    annotations: ro,
  }, (a) => cli(["events", "comments", ...whoArgs(a), "--id", a.id]));

  s.registerTool("events_indicate", {
    description: "WRITE: set RSVP for a member on an event. Confirm with the user first.",
    inputSchema: { ...who, id: z.string(), status: z.enum(["yes", "no", "maybe", "no_response"]) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, (a) => cli(["events", "indicate", ...whoArgs(a), "--id", a.id, "--status", a.status]));

  s.registerTool("invoices_list", {
    description: "Open and paid invoices.",
    inputSchema: { ...who, all_members: z.boolean().optional() },
    annotations: ro,
  }, (a) => cli(["invoices", "list", ...(a.all_members ? ["--all-members"] : whoArgs(a))]));

  s.registerTool("notifications_list", {
    description: "Club notifications (id, title, url). Team assignments, match times and coach announcements live here.",
    inputSchema: { ...who, all_members: z.boolean().optional(), limit: z.number().int().min(1).max(50).optional() },
    annotations: ro,
  }, (a) => cli(["notifications", "list", ...(a.all_members ? ["--all-members"] : whoArgs(a)), ...(a.limit ? ["--limit", String(a.limit)] : [])]));

  s.registerTool("notifications_show", {
    description: "Full text of one notification by id.",
    inputSchema: { ...who, id: z.string() },
    annotations: ro,
  }, (a) => cli(["notifications", "show", ...whoArgs(a), "--id", a.id]));

  s.registerTool("users_list", {
    description: "Configured family members.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => cli(["users", "list"]));

  s.registerTool("accounts_list", {
    description: "All club memberships on the myclub.fi account.",
    inputSchema: {},
    annotations: ro,
  }, () => cli(["accounts", "list"]));

  return s;
}

const port = process.env.PORT;
if (!port) {
  await build().connect(new StdioServerTransport());
} else {
  const token = process.env.MCP_BEARER_TOKEN;
  if (!token || token.length < 32) {
    console.error("Set MCP_BEARER_TOKEN (>=32 chars) when using PORT.");
    process.exit(1);
  }
  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  const ok = (h = "") => {
    const a = Buffer.from(h), b = Buffer.from(`Bearer ${token}`);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  // Stateless: a fresh server + transport per request.
  // Token via Authorization header, or secret URL path /mcp/<token> (Claude's connector UI only takes a URL).
  app.post(["/mcp", "/mcp/:token"], async (req, res) => {
    const pathOk = req.params.token && ok(`Bearer ${req.params.token}`);
    if (!pathOk && !ok(req.headers.authorization)) return res.status(401).json({ error: "unauthorized" });
    const server = build();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  // Plain REST for Home Assistant (rest/command_line sensors): GET /api/summary?all_members=1&days=7
  const REST = { summary: ["summary"], events: ["events", "list"], invoices: ["invoices", "list"], notifications: ["notifications", "list"] };
  // The Games page in Home Assistant: every member's timed events, without the excluded members.
  app.get("/api/schedule", async (req, res) => {
    if (!ok(req.headers.authorization)) return res.status(401).json({ error: "unauthorized" });
    try { res.json({ events: toSchedule(await fetchPairs(CLI), excludeMembers) }); }
    catch (e) { console.error(`schedule failed: ${String(e.stderr || e.message).trim().slice(0, 200)}`); res.status(502).json({ error: "myclub did not answer" }); }
  });
  app.get("/api/:cmd", async (req, res) => {
    if (!ok(req.headers.authorization)) return res.status(401).json({ error: "unauthorized" });
    const base = REST[req.params.cmd];
    if (!base) return res.status(404).json({ error: "unknown" });
    const q = req.query, a = [...base];
    if (q.all_members) a.push("--all-members");
    else { if (q.member) a.push("--member", String(q.member)); if (q.club) a.push("--club", String(q.club)); }
    if (q.days && req.params.cmd === "summary") a.push("--days", String(parseInt(q.days, 10) || 14));
    const r = await cli(a);
    res.status(r.isError ? 502 : 200).type("application/json").send(r.content[0].text);
  });
  // Calendar sync into Home Assistant calendar entities (options: calendar_entities, sync_days, sync_minutes).
  const entities = (process.env.SYNC_CALENDARS || "").split(",").map((x) => x.trim()).filter(Boolean);
  const days = parseInt(process.env.SYNC_DAYS, 10) || 60;
  const excludeMembers = (process.env.SYNC_EXCLUDE_MEMBERS || "").split("|").map((x) => x.trim()).filter(Boolean);
  const syncNow = startSyncLoop({ cliBin: CLI, entities, days, excludeMembers, minutes: parseInt(process.env.SYNC_MINUTES, 10) || 60 });
  // Not awaited: the server answers while myclub is unreachable, and the sync starts once signed in
  retryBootstrap({ onReady: () => syncNow?.() });
  if (process.env.SUPERVISOR_TOKEN) startHaSetup({ token, port });
  app.post("/api/sync", async (req, res) => {
    if (!ok(req.headers.authorization)) return res.status(401).json({ error: "unauthorized" });
    try { res.json(await syncOnce({ cliBin: CLI, entities, days, excludeMembers })); }
    catch (e) { res.status(502).json({ error: e.message }); }
  });
  app.all(["/mcp", "/mcp/:token"], (_req, res) => res.status(405).json({ error: "POST only" }));
  app.listen(Number(port), () => console.error(`maiklubi MCP on :${port}/mcp`));
}
