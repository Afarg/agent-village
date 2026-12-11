const path = require("path");
const fs = require("fs");
const { exec } = require("child_process");
const express = require("express");
const multer = require("multer");

const { readAgentDef, slugify } = require("./lib/agentDefs");
const { readPngSize } = require("./lib/png");
const {
  CHARACTER_SPRITE,
  ROOM_TILE,
  CHARACTER_ANIMATION,
  assetInfo,
  saveAsset,
  removeAsset,
  animationInfo,
  saveAnimationBundle,
  removeAnimationBundle,
} = require("./lib/customAssets");
const { renameAgentFile } = require("./lib/renameAgent");
const { LAYOUTS } = require("./lib/layout");
const decorStore = require("./lib/decorStore");
const projectRegistry = require("./lib/projectRegistry");
const { readConfigOverview } = require("./lib/configOverview");
const hookSetup = require("./lib/hookSetup");
const villageSettings = require("./lib/villageSettings");
const projectSetup = require("./lib/projectSetup");
const { WebSocketServer } = require("ws");
const { createGuard } = require("./lib/accessGuard");
const terminals = require("./lib/terminalManager");
const live = require("./lib/liveStore");
const { hello, helloMac } = require("./lib/hookClient");
const { createAttention } = require("./lib/attention");
const { createProjectContext, projectId, peekProject, countWorking, MAIN_LOOK_ID } = require("./lib/projectContext");
const { STARTER_DIR, STARTER_URL, starterLook, orderedStarterLooks } = require("./lib/starterLooks");
const starterKit = require("./lib/starterKit");

// See docs/design/04-multi-project-integration.md for the install-root vs.
// target-root split this implements.
//
// INSTALL_ROOT: where this tool's own code lives (server/, public/, the
// bundled rooms template) — always __dirname-relative, never configurable.
//
// TARGET_ROOT: the project being visualized (.claude/agents, agents/state,
// custom assets, rooms config). Resolution order: --target CLI arg >
// TARGET_PROJECT_ROOT env var > default to INSTALL_ROOT (so the existing
// "watch agents_app itself" demo workflow keeps working unchanged).
function resolveTargetRoot() {
  const argIdx = process.argv.indexOf("--target");
  if (argIdx !== -1 && process.argv[argIdx + 1]) return path.resolve(process.argv[argIdx + 1]);
  if (process.env.TARGET_PROJECT_ROOT) return path.resolve(process.env.TARGET_PROJECT_ROOT);
  return path.resolve(__dirname, "..", "..");
}

const INSTALL_ROOT = path.resolve(__dirname, "..", "..");
const PUBLIC_DIR = path.join(INSTALL_ROOT, "public");
const PORT = process.env.PORT || 4173;
// Loopback only by default (docs/design/11-project-switcher.md §5): the API can
// now repoint the server at another registered folder, so it must not be
// reachable from the LAN. HOST=0.0.0.0 restores the old behavior explicitly.
const HOST = process.env.HOST || "127.0.0.1";

// Host/Origin/token checks (docs/design/17-dashboard-terminal.md §8). The token
// file lives next to the project registry (git-ignored .agent-village/).
const guard = createGuard({
  port: PORT,
  bindHost: HOST,
  tokenFile: live.tokenFile(),
});

// AGENT_VILLAGE_REGISTRY_FILE exists for tests, so they never touch the real list.
projectRegistry.init(process.env.AGENT_VILLAGE_REGISTRY_FILE || path.join(INSTALL_ROOT, ".agent-village", "projects.json"));

// ?layout= on room endpoints; missing -> "square", unknown -> null.
function parseLayout(value) {
  if (value === undefined || value === "") return "square";
  return LAYOUTS.includes(String(value)) ? String(value) : null;
}

const badLayout = (res, value) => res.status(400).json({ error: `未知のlayoutです: ${value}（square か wide）` });

// ---- projects (docs/design/19-multi-project-and-approval.md §6.1) ----------------------------
// One context per open project (projectContext.js). The project the server was
// started for is "home": plain /api/... and /assets/custom mean that one, as
// before. Others are reached as /api/p/<pid>/... and /assets/p/<pid>/...; only
// home and registered folders can be opened (the registry is the allow-list).
const HOME_ROOT = resolveTargetRoot();
const home = createProjectContext(HOME_ROOT, { assetBase: "/assets/custom" });
const contexts = new Map([[home.pid, home]]);
home.start();

// A project's pages have all gone for this long: close its watchers.
const IDLE_STOP_MS = 5 * 60 * 1000;

function rootForPid(pid) {
  if (pid === home.pid) return home.root;
  const entry = projectRegistry.list().find((e) => projectId(projectRegistry.normalize(e.path)) === pid);
  return entry ? projectRegistry.normalize(entry.path) : null;
}

// Opens (or returns the open) context. { error, status } when it can't.
async function openProject(pid) {
  let ctx = contexts.get(pid);
  if (!ctx) {
    const root = rootForPid(pid);
    if (!root) return { status: 404, error: "登録されていないプロジェクトです" };
    if (!fs.existsSync(root)) return { status: 404, error: `フォルダが見つかりません: ${root}` };
    ctx = createProjectContext(root, { assetBase: `/assets/p/${pid}` });
    contexts.set(pid, ctx);
  }
  try {
    await ctx.start();
  } catch (err) {
    if (ctx !== home) contexts.delete(pid);
    // A broken rooms.json etc. only affects this project (§6.1).
    return { status: 500, error: `このプロジェクトを開けませんでした: ${err.message}` };
  }
  ctx.lastUsed = Date.now();
  return { ctx };
}

setInterval(() => {
  for (const [pid, ctx] of contexts) {
    if (ctx === home || ctx.clients.size || Date.now() - ctx.lastUsed < IDLE_STOP_MS) continue;
    contexts.delete(pid);
    ctx.stop().catch(() => {});
    console.log(`[project] closed ${ctx.root} (no page for ${IDLE_STOP_MS / 60000} min)`);
  }
}, 60 * 1000).unref();

const everyPage = () => [...contexts.values()].flatMap((c) => [...c.clients]);

function sendToAll(eventName, data) {
  const message = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of everyPage()) res.write(message);
}

function describeProject(ctx) {
  const entry = projectRegistry.find(ctx.root);
  return { ...projectRegistry.describe(ctx.root, entry && entry.label), registered: Boolean(entry), pid: ctx.pid, home: ctx === home };
}

// Every project a tab can be shown for: home first, then the registry.
function tabProjects() {
  const seen = new Set();
  const out = [];
  for (const [root, label] of [[home.root, null], ...projectRegistry.list().map((e) => [projectRegistry.normalize(e.path), e.label])]) {
    const pid = projectId(root);
    if (seen.has(pid)) continue;
    seen.add(pid);
    const entry = projectRegistry.find(root);
    out.push({ pid, root, label: label || (entry && entry.label) || path.basename(root) || root });
  }
  return out;
}

// ---- http app -------------------------------------------------
const app = express();
const upload = multer({ storage: multer.memoryStorage() });
app.use(guard.hostGuard);
app.use(guard.tokenBootstrap);

// ---- permission requests from the hook (docs/design/19 §5.5) -------------------------------------------------
// Before express.json(): these bodies can be larger than its 100KB default, and
// nothing is parsed until the caller has been checked.
const attention = createAttention({
  settingsFile: path.join(live.dataDir(), "approvals.json"),
  // Only "something changed": the event stream is not token-checked.
  onChange: () => {
    sendToAll("attention-changed", {});
    for (const ctx of contexts.values()) ctx.refreshSessions();
  },
});
attention.start();

const hookOnly = (requireToken) => (req, res, next) => (guard.hookAllowed(req, { requireToken }) ? next() : res.status(403).json({ error: "forbidden" }));

app.post("/api/hook/hello", hookOnly(false), express.json({ limit: "1kb" }), (req, res) => {
  const nonce = req.body && req.body.nonce;
  if (typeof nonce !== "string" || !/^[0-9a-f]{32}$/.test(nonce)) return res.status(400).json({ error: "bad nonce" });
  const { enabled, subagentWaitSec } = attention.settings();
  res.json({ mac: helloMac(guard.token, Number(PORT), nonce), approvals: enabled, subagentWaitSec, viewers: everyPage().length });
});

app.post("/api/hook/permission", hookOnly(true), express.json({ limit: "3mb" }), (req, res) => {
  const refused = attention.register(req.body, res);
  if (refused) res.status(refused.status).json({ error: refused.error });
});

app.use(express.json());

// Everything a page asks about its project. Mounted twice below: /api/p/<pid>/... and /api/... (home).
const api = express.Router();

api.get("/snapshot", (req, res) => {
  res.json({ agents: req.ctx.snapshotAgents(), serverTime: new Date().toISOString() });
});

// ---- look chosen on the dashboard (design 19 §7.2) ------------------------------
// Clothing colors the standard characters can wear (server/src/config/palette.json).
const LOOK_COLORS = Object.entries(require("./config/palette.json"))
  .filter(([key]) => key !== "_default")
  .map(([key, p]) => ({ key, main: p.main }));
const LOOK_NAME_MAX = 40;

// Checks { color, room } for this project: a known color or null, a room of this office or null.
function lookPatch(ctx, body, { allowBreak = true } = {}) {
  const patch = {};
  if ("color" in body) {
    if (body.color !== null && !LOOK_COLORS.some((c) => c.key === body.color)) return { error: "その色は選べません" };
    patch.color = body.color;
  }
  if ("plain" in body) {
    if (typeof body.plain !== "boolean") return { error: "plain は true か false で指定してください" };
    patch.plain = body.plain;
  }
  // A bundled character chosen on the screen (design 22); null = back to the
  // definition's `look:` or one handed out automatically.
  if ("starter" in body) {
    if (body.starter !== null && !starterLook(body.starter)) return { error: "その標準キャラはありません" };
    patch.look = body.starter;
    patch.lookAuto = null;
    if (body.starter !== null) patch.plain = false;
  }
  if ("room" in body) {
    const computed = ctx.rooms.getComputed();
    const ok = body.room === null || computed.rooms.some((r) => r.id === body.room) || (allowBreak && body.room === computed.breakRoom.id);
    if (!ok) return { error: "その部屋はありません" };
    patch.room = body.room;
  }
  return { patch };
}

api.get("/looks", (req, res) => res.json({ colors: LOOK_COLORS, nameMax: LOOK_NAME_MAX, starters: orderedStarterLooks().map((id) => starterLook(id)) }));

// キャラの割り当て (design 22 §5): where おまかせ would send each agent, not saved.
api.get("/agents/looks/plan", (req, res) => res.json({ plan: req.ctx.planLooks({ redo: req.query.redo === "1" }) }));

// Characters of several agents at once. body: { looks: { <agentId>: value } },
// value: "<starter id>" (chosen), "plain" (colored figure), "auto:<starter id>"
// (handed out, as the plan showed), "auto" (handed out by the server).
// All are checked first; nothing is saved if one is wrong.
api.put("/agents/looks", (req, res) => {
  if (!sameOriginJson(req)) return res.status(403).json({ error: "このダッシュボードの画面からのみ変更できます" });
  const looks = req.body && req.body.looks;
  if (!looks || typeof looks !== "object" || Array.isArray(looks)) return res.status(400).json({ error: "looks を指定してください" });
  const ids = Object.keys(looks);
  const patches = {};
  for (const agentId of ids) {
    if (!req.ctx.defs[agentId]) return res.status(404).json({ error: `${agentId}: そのエージェントはいません` });
    const v = looks[agentId];
    if (v === "plain") patches[agentId] = { plain: true };
    else if (v === "auto") patches[agentId] = { look: null, lookAuto: null, plain: false };
    else if (typeof v === "string" && v.startsWith("auto:") && starterLook(v.slice(5))) patches[agentId] = { look: v.slice(5), lookAuto: true, plain: false };
    else if (typeof v === "string" && starterLook(v)) patches[agentId] = { look: v, lookAuto: null, plain: false };
    else return res.status(400).json({ error: `${agentId}: その標準キャラはありません` });
  }
  try {
    req.ctx.setAppearanceMany(patches);
  } catch (err) {
    return res.status(500).json({ error: `保存できませんでした: ${err.message}` });
  }
  req.ctx.autoAssignLooks(); // "auto" rows
  for (const agentId of ids) req.ctx.broadcast("definition", agentId, "updated");
  res.json({ ok: true, saved: ids.length });
});

// Room of several agents at once (design 21 §8.4, the 部屋の割り振り table).
// body: { rooms: { <agentId>: <roomId> | null } } — null = back to automatic.
// All are checked first; nothing is saved if one is wrong.
api.put("/agents/rooms", (req, res) => {
  if (!sameOriginJson(req)) return res.status(403).json({ error: "このダッシュボードの画面からのみ変更できます" });
  const rooms = req.body && req.body.rooms;
  if (!rooms || typeof rooms !== "object" || Array.isArray(rooms)) return res.status(400).json({ error: "rooms がありません" });
  const ids = Object.keys(rooms);
  if (!ids.length || ids.length > 500) return res.status(400).json({ error: "エージェントの数が不正です" });
  const computed = req.ctx.rooms.getComputed();
  const patches = {};
  for (const agentId of ids) {
    if (!req.ctx.defs[agentId] && !req.ctx.tempDef(agentId, computed)) return res.status(404).json({ error: `未知のエージェントです: ${agentId}` });
    const { patch, error } = lookPatch(req.ctx, { room: rooms[agentId] });
    if (error) return res.status(400).json({ error: `${agentId}: ${error}` });
    patches[agentId] = patch;
  }
  try {
    req.ctx.setAppearanceMany(patches);
  } catch (err) {
    return res.status(500).json({ error: `保存できませんでした: ${err.message}` });
  }
  for (const agentId of ids) req.ctx.broadcast("definition", agentId, "updated");
  res.json({ ok: true, saved: ids.length });
});

api.put("/agents/:agentId/look", (req, res) => {
  if (!sameOriginJson(req)) return res.status(403).json({ error: "このダッシュボードの画面からのみ変更できます" });
  const { agentId } = req.params;
  // The ★ conversations: only "use the bundled image or a colored figure" (design 21 §10).
  if (agentId === MAIN_LOOK_ID) {
    const body = req.body || {};
    if (Object.keys(body).some((k) => k !== "plain") || typeof body.plain !== "boolean") return res.status(400).json({ error: "メインの会話は plain だけ変更できます" });
    try {
      req.ctx.setAppearance(MAIN_LOOK_ID, { plain: body.plain });
    } catch (err) {
      return res.status(500).json({ error: `保存できませんでした: ${err.message}` });
    }
    req.ctx.refreshSessions();
    return res.json({ ok: true });
  }
  // A temporary character (built-in subagent at work) can be given a room
  // too: kept for the next time it works (design 21 §7.3).
  if (!req.ctx.defs[agentId] && !req.ctx.tempDef(agentId, req.ctx.rooms.getComputed())) return res.status(404).json({ error: `未知のエージェントです: ${agentId}` });
  const { patch, error } = lookPatch(req.ctx, req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    req.ctx.setAppearance(agentId, patch);
  } catch (err) {
    return res.status(500).json({ error: `保存できませんでした: ${err.message}` });
  }
  if (patch.look === null) req.ctx.autoAssignLooks(); // back to automatic
  req.ctx.broadcast("definition", agentId, "updated");
  const computed = req.ctx.rooms.getComputed();
  res.json({ ok: true, character: req.ctx.buildCharacter(req.ctx.defs[agentId] || req.ctx.tempDef(agentId, computed), computed) });
});

// A main conversation's name, color and room (§6.3, §7.2). Stored in its record
// under .agent-village/live/; the hook keeps it (and never overwrites the name).
// Token-checked like the 操作待ち list: the name is shown in place of the title.
api.put("/sessions/:sessionId/look", (req, res) => {
  if (!approvalGate(req, res)) return;
  const { sessionId } = req.params;
  const s = live.validId(sessionId) ? live.readSession(sessionId) : null;
  if (!s || typeof s.project !== "string" || !projectRegistry.samePath(path.resolve(s.project), req.ctx.root)) return res.status(404).json({ error: "その会話はこのプロジェクトにありません" });
  const body = req.body || {};
  const { patch, error } = lookPatch(req.ctx, body, { allowBreak: false });
  if (error) return res.status(400).json({ error });
  if ("name" in body) {
    if (body.name !== null && typeof body.name !== "string") return res.status(400).json({ error: "名前は文字列で指定してください" });
    const name = (body.name || "").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
    if ([...name].length > LOOK_NAME_MAX) return res.status(400).json({ error: `名前は${LOOK_NAME_MAX}文字までです` });
    patch.name = name || null;
  }
  const look = { ...(s.look && typeof s.look === "object" ? s.look : {}) };
  for (const [k, v] of Object.entries(patch)) v ? (look[k] = v) : delete look[k];
  try {
    live.writeSession({ ...live.readSession(sessionId), look });
  } catch (err) {
    return res.status(500).json({ error: `保存できませんでした: ${err.message}` });
  }
  req.ctx.refreshSessions();
  res.json({ ok: true, look });
});

api.get("/rooms", (req, res) => {
  const layout = parseLayout(req.query.layout);
  if (!layout) return badLayout(res, req.query.layout);
  res.json(req.ctx.roomsWithAssets(layout));
});

api.get("/events", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write(": connected\n\n");
  const { ctx } = req;
  ctx.clients.add(res);
  ctx.broadcastServerStatus("online");

  req.on("close", () => {
    ctx.clients.delete(res);
    ctx.lastUsed = Date.now();
  });
});

// ---- report history (docs/design/08-report-history.md) -------------------------------------------------
const VALID_LEVELS = new Set(["info", "warn", "error", "result"]);

api.get("/reports", (req, res) => {
  const { agentId, level, q, since, until, cursor, limit } = req.query;

  let levels;
  if (level) {
    levels = String(level)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const invalid = levels.find((l) => !VALID_LEVELS.has(l));
    if (invalid) return res.status(400).json({ error: `未知のlevelです: ${invalid}` });
  }

  let limitNum = 50;
  if (limit !== undefined) {
    limitNum = Number(limit);
    if (!Number.isFinite(limitNum) || limitNum <= 0) return res.status(400).json({ error: "limitは正の整数で指定してください" });
    limitNum = Math.min(limitNum, 200);
  }

  let cursorNum;
  if (cursor !== undefined) {
    cursorNum = Number(cursor);
    if (!Number.isFinite(cursorNum)) return res.status(400).json({ error: "cursorが不正です" });
  }

  const result = req.ctx.reports.query({
    agentId: agentId || undefined,
    levels,
    q: q || undefined,
    since: since || undefined,
    until: until || undefined,
    cursor: cursorNum,
    limit: limitNum,
  });
  res.json(result);
});

// docs/design/12-unread-reports-and-machine-log.md §3.2 — one agent's reports grouped by context.
api.get("/reports/contexts", (req, res) => {
  const { agentId, limit, before } = req.query;
  if (!agentId) return res.status(400).json({ error: "agentIdを指定してください" });
  let limitNum = 5;
  if (limit !== undefined) {
    limitNum = Number(limit);
    if (!Number.isInteger(limitNum) || limitNum <= 0) return res.status(400).json({ error: "limitは正の整数で指定してください" });
    limitNum = Math.min(limitNum, 50);
  }
  res.json(req.ctx.reports.contexts({ agentId: String(agentId), limit: limitNum, before: before ? String(before) : undefined }));
});

// docs/design/18-timeline-and-navigation.md §3 — contexts of every agent in a period.
api.get("/reports/timeline", (req, res) => {
  const since = Date.parse(String(req.query.since || ""));
  const until = req.query.until === undefined ? Date.now() : Date.parse(String(req.query.until));
  if (!Number.isFinite(since) || !Number.isFinite(until)) return res.status(400).json({ error: "since・untilは日時で指定してください" });
  if (since >= until) return res.status(400).json({ error: "sinceはuntilより前にしてください" });
  res.json(req.ctx.reports.timeline({ since, until }));
});

// docs/design/12 §4.2 — unread counts against the browser's read marks.
api.post("/reports/unread", (req, res) => {
  const marks = req.body && req.body.marks;
  if (marks !== undefined && (typeof marks !== "object" || marks === null || Array.isArray(marks))) {
    return res.status(400).json({ error: "marksはオブジェクトで指定してください" });
  }
  const clean = {};
  for (const [k, v] of Object.entries(marks || {})) if (typeof v === "string") clean[k] = v;
  res.json({ counts: req.ctx.reports.unreadCounts(clean) });
});

// ---- 応答なし？ help (docs/design/13-room-groups-and-stale.md §6) -------------------------------------------------
function readStateFile(ctx, agentId) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ctx.paths.stateDir, `${agentId}.json`), "utf8"));
  } catch {
    return null;
  }
}

// The user saw 応答なし？ and confirmed the run is over: put the agent back to
// idle and leave a trace in both logs (the hook would have written the stop).
api.post("/agents/:agentId/reset-idle", (req, res) => {
  const { agentId } = req.params;
  if (!req.ctx.defs[agentId]) return res.status(404).json({ error: `未知のエージェントです: ${agentId}` });
  const cur = readStateFile(req.ctx, agentId);
  if (!cur || !["working", "assigned"].includes(cur.status)) return res.status(409).json({ error: "このエージェントは作業中ではありません" });
  const now = new Date().toISOString();
  const taskId = (cur.task && cur.task.taskId) || null;
  try {
    const file = path.join(req.ctx.paths.stateDir, `${agentId}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, agentId, status: "idle", updatedAt: now, task: null, log: [], result: null }, null, 2), "utf8");
    fs.renameSync(tmp, file);
    fs.mkdirSync(req.ctx.paths.logsDir, { recursive: true });
    fs.appendFileSync(path.join(req.ctx.paths.logsDir, `${agentId}.ndjson`), JSON.stringify({ ts: now, level: "info", text: "手動で待機中に戻しました（応答なし？から）", agentId, taskId }) + "\n", "utf8");
  } catch (err) {
    return res.status(500).json({ error: `状態を書き換えられませんでした: ${err.message}` });
  }
  try {
    const settings = villageSettings.readSettings(req.ctx.root);
    if (settings.machineLog.enabled) {
      const mfile = villageSettings.machineLogFile(req.ctx.root, agentId, settings);
      fs.mkdirSync(path.dirname(mfile), { recursive: true });
      const startedMs = Date.parse(cur.task && cur.task.startedAt);
      fs.appendFileSync(
        mfile,
        JSON.stringify({
          v: 1, ts: now, event: "reset", agentId, agentType: agentId, taskId, sessionId: null, project: path.resolve(req.ctx.root), cwd: null,
          permissionMode: null, transcriptPath: null, tool: null, message: "手動で待機中に戻しました（応答なし？から）",
          durationMs: Number.isFinite(startedMs) ? Date.parse(now) - startedMs : null,
        }) + "\n",
        "utf8"
      );
    }
  } catch (err) {
    console.warn(`[reset-idle] machine log write failed: ${err.message}`);
  }
  res.json({ ok: true });
});

// Where to look on the PC — paths only, never file contents.
api.get("/agents/:agentId/investigate", (req, res) => {
  const { agentId } = req.params;
  if (!req.ctx.defs[agentId]) return res.status(404).json({ error: `未知のエージェントです: ${agentId}` });
  const cur = readStateFile(req.ctx, agentId) || {};
  const settings = villageSettings.readSettings(req.ctx.root);
  const mdir = path.join(villageSettings.resolveDir(req.ctx.root, settings.machineLog.dir), agentId);
  let latest = null;
  let transcriptPath = null;
  try {
    const files = fs.readdirSync(mdir).filter((f) => /^\d{4}-\d{2}-\d{2}\.ndjson$/.test(f)).sort();
    if (files.length) {
      latest = path.join(mdir, files[files.length - 1]);
      const lines = fs.readFileSync(latest, "utf8").split("\n").filter(Boolean).reverse();
      for (const line of lines) {
        try {
          const e = JSON.parse(line);
          if (typeof e.transcriptPath === "string" && e.transcriptPath) {
            transcriptPath = e.transcriptPath;
            break;
          }
        } catch {}
      }
    }
  } catch {
    // no machine log yet for this agent
  }
  res.json({
    agentId,
    taskId: (cur.task && cur.task.taskId) || null,
    updatedAt: cur.updatedAt || null,
    stateFile: path.join(req.ctx.paths.stateDir, `${agentId}.json`),
    humanLog: path.join(req.ctx.paths.logsDir, `${agentId}.ndjson`),
    machineLogEnabled: settings.machineLog.enabled,
    machineLogDir: mdir,
    machineLogLatest: latest,
    transcriptPath,
  });
});

// ---- agent rename -------------------------------------------------
api.patch("/agents/:agentId/name", (req, res) => {
  const { agentId } = req.params;
  const def = req.ctx.defs[agentId];
  if (!def) return res.status(404).json({ error: `未知のエージェントです: ${agentId}` });

  const newName = String(req.body?.name || "").trim();
  if (!newName) return res.status(400).json({ error: "新しい名前を入力してください" });

  const newSlug = slugify(newName);
  if (!newSlug) return res.status(400).json({ error: "有効な名前を入力してください" });
  if (newSlug !== agentId && req.ctx.defs[newSlug]) {
    return res.status(400).json({ error: `そのIDのエージェントは既に存在します: ${newSlug}` });
  }

  try {
    const { newSlug: confirmedSlug, newFile } = renameAgentFile(req.ctx.paths.defDir, def.sourceFile, newName);

    const oldStatePath = path.join(req.ctx.paths.stateDir, `${agentId}.json`);
    const newStatePath = path.join(req.ctx.paths.stateDir, `${confirmedSlug}.json`);
    req.ctx.renameAppearance(agentId, confirmedSlug); // the look chosen on the dashboard follows
    if (agentId !== confirmedSlug && fs.existsSync(oldStatePath)) fs.renameSync(oldStatePath, newStatePath);

    const oldSprite = path.join(req.ctx.paths.charDir, `${agentId}.png`);
    const newSprite = path.join(req.ctx.paths.charDir, `${confirmedSlug}.png`);
    const spriteMoved = agentId !== confirmedSlug && fs.existsSync(oldSprite);
    if (spriteMoved) fs.renameSync(oldSprite, newSprite);

    // Animation bundles (docs/design/07-directional-animation-support.md §3.1)
    // live in a same-named directory alongside the single-file sprite - move
    // it too, or a rename would silently orphan the agent's animation.
    const oldAnimDir = path.join(req.ctx.paths.charDir, agentId);
    const newAnimDir = path.join(req.ctx.paths.charDir, confirmedSlug);
    const animMoved = agentId !== confirmedSlug && fs.existsSync(oldAnimDir);
    if (animMoved) fs.renameSync(oldAnimDir, newAnimDir);

    delete req.ctx.defs[agentId];
    if (agentId !== confirmedSlug && req.ctx.states[agentId]) {
      req.ctx.states[confirmedSlug] = req.ctx.states[agentId];
      delete req.ctx.states[agentId];
    }
    req.ctx.defs[confirmedSlug] = readAgentDef(path.join(req.ctx.paths.defDir, newFile));

    req.ctx.broadcast("definition", agentId, "removed");
    req.ctx.broadcast("definition", confirmedSlug, "added");
    if (spriteMoved || animMoved) {
      req.ctx.broadcastAssetChange("character", agentId);
      req.ctx.broadcastAssetChange("character", confirmedSlug);
    }

    res.json({
      ok: true,
      agentId: confirmedSlug,
      warning:
        "他のエージェントの指示文やドキュメント内で名前が直接参照されている場合、そちらは自動更新されません。必要に応じて手動で確認してください。",
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---- custom character sprite upload -------------------------------------------------
// `_main` (MAIN_LOOK_ID) = the look of the project's main conversations (★).
const hasLook = (ctx, agentId) => !!ctx.defs[agentId] || agentId === MAIN_LOOK_ID;
api.post("/agents/:agentId/sprite", upload.single("sprite"), (req, res) => {
  const { agentId } = req.params;
  if (!hasLook(req.ctx, agentId)) return res.status(404).json({ error: `未知のエージェントです: ${agentId}` });
  if (!req.file) return res.status(400).json({ error: "画像ファイルが送信されていません" });
  if (req.file.mimetype !== "image/png") return res.status(400).json({ error: "PNG形式の画像のみアップロードできます" });
  if (req.file.size > CHARACTER_SPRITE.maxBytes) {
    return res.status(400).json({ error: `ファイルサイズが大きすぎます（上限 ${Math.floor(CHARACTER_SPRITE.maxBytes / 1024)}KB）` });
  }

  const size = readPngSize(req.file.buffer);
  if (!size) return res.status(400).json({ error: "PNGファイルとして読み取れませんでした" });
  if (size.width !== size.height) {
    return res.status(400).json({ error: `正方形の画像のみ対応しています（アップロードされた画像: ${size.width}×${size.height}px）` });
  }
  if (size.width < CHARACTER_SPRITE.minSize || size.width > CHARACTER_SPRITE.maxSize) {
    return res.status(400).json({
      error: `画像サイズは ${CHARACTER_SPRITE.minSize}〜${CHARACTER_SPRITE.maxSize}px の範囲にしてください（アップロードされた画像: ${size.width}px）`,
    });
  }

  saveAsset(req.ctx.paths.charDir, agentId, req.file.buffer);
  req.ctx.broadcastAssetChange("character", agentId);
  res.json({ ok: true, ...req.ctx.characterSprite(agentId) });
});

api.delete("/agents/:agentId/sprite", (req, res) => {
  const { agentId } = req.params;
  removeAsset(req.ctx.paths.charDir, agentId);
  req.ctx.broadcastAssetChange("character", agentId);
  res.json({ ok: true });
});

// ---- custom character animation bundle upload -------------------------------------------------
// docs/design/07-directional-animation-support.md §3.2. `ani_convert_app`'s
// output folder (anim-manifest.json + frame PNGs) is uploaded as a batch of
// files under one field name ("files") - a <input webkitdirectory multiple>
// selection sends every file in the folder that way (server/public/js/hud.js).
api.post("/agents/:agentId/animation", upload.array("files", 20), (req, res) => {
  const { agentId } = req.params;
  if (!hasLook(req.ctx, agentId)) return res.status(404).json({ error: `未知のエージェントです: ${agentId}` });

  const files = req.files || [];
  if (files.length === 0) return res.status(400).json({ error: "ファイルが送信されていません" });

  const manifestFile = files.find((f) => path.basename(f.originalname) === "anim-manifest.json");
  if (!manifestFile) {
    return res.status(400).json({ error: "anim-manifest.json が見つかりません。バンドルのフォルダごと選択してください。" });
  }

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes > CHARACTER_ANIMATION.maxTotalBytes) {
    return res.status(400).json({
      error: `バンドルの合計サイズが大きすぎます（上限 ${Math.floor(CHARACTER_ANIMATION.maxTotalBytes / 1024 / 1024)}MB）`,
    });
  }

  for (const f of files) {
    const base = path.basename(f.originalname);
    if (base === "anim-manifest.json") continue;
    if (f.mimetype !== "image/png") return res.status(400).json({ error: `PNG形式以外のファイルが含まれています: ${base}` });

    const size = readPngSize(f.buffer);
    if (!size) return res.status(400).json({ error: `PNGファイルとして読み取れませんでした: ${base}` });
    if (size.width !== size.height) {
      return res.status(400).json({ error: `正方形以外の画像が含まれています: ${base}（${size.width}×${size.height}px）` });
    }
    if (size.width < CHARACTER_ANIMATION.minSize || size.width > CHARACTER_ANIMATION.maxSize) {
      return res.status(400).json({
        error: `画像サイズが範囲外です: ${base}（${size.width}px、対応範囲 ${CHARACTER_ANIMATION.minSize}〜${CHARACTER_ANIMATION.maxSize}px）`,
      });
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestFile.buffer.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "anim-manifest.json の形式が不正です（JSONとして読み取れませんでした）" });
  }
  if (!manifest.views || typeof manifest.views !== "object" || !manifest.views.front) {
    return res.status(400).json({ error: "anim-manifest.json に front ビューがありません（正面は必須です）" });
  }

  saveAnimationBundle(req.ctx.paths.charDir, agentId, files);
  req.ctx.broadcastAssetChange("character", agentId);
  res.json({ ok: true, ...req.ctx.characterAnimation(agentId) });
});

api.delete("/agents/:agentId/animation", (req, res) => {
  const { agentId } = req.params;
  removeAnimationBundle(req.ctx.paths.charDir, agentId);
  req.ctx.broadcastAssetChange("character", agentId);
  res.json({ ok: true });
});

// ---- rooms: rename / add / delete -------------------------------------------------
api.patch("/rooms/:roomId", (req, res) => {
  const { roomId } = req.params;
  const label = String(req.body?.label || "").trim();
  if (!label) return res.status(400).json({ error: "新しい名前を入力してください" });

  const ok = req.ctx.rooms.renameRoom(roomId, label);
  if (!ok) return res.status(404).json({ error: `未知の部屋です: ${roomId}` });
  req.ctx.broadcastRoomsChanged();
  res.json({ ok: true });
});

api.post("/rooms", (req, res) => {
  const label = String(req.body?.label || "").trim();
  if (!label) return res.status(400).json({ error: "部屋名を入力してください" });
  const keywords = Array.isArray(req.body?.keywords) ? req.body.keywords.map(String).filter(Boolean) : [];

  const roomId = req.ctx.rooms.addRoom(label, keywords);
  req.ctx.broadcastRoomsChanged();
  res.json({ ok: true, roomId });
});

api.delete("/rooms/:roomId", (req, res) => {
  const { roomId } = req.params;
  if (roomId === req.ctx.rooms.getRaw().breakRoom.id) {
    return res.status(400).json({ error: "休憩所は削除できません" });
  }
  if (roomId === req.ctx.rooms.freeRoomId()) {
    return res.status(400).json({ error: "フリー部屋は削除できません（部屋が決まっていないエージェントが働く部屋です）" });
  }
  const ok = req.ctx.rooms.deleteRoom(roomId);
  if (!ok) return res.status(404).json({ error: `未知の部屋です: ${roomId}` });

  removeAsset(req.ctx.paths.roomAssetDir, roomId);
  removeAsset(req.ctx.roomTileDir("wide"), roomId);
  req.ctx.broadcastRoomsChanged();
  res.json({ ok: true });
});

// ---- custom room tile upload -------------------------------------------------
api.post("/rooms/:roomId/tile", upload.single("tile"), (req, res) => {
  const { roomId } = req.params;
  if (!req.ctx.rooms.allRoomIds().has(roomId)) return res.status(404).json({ error: `未知の部屋です: ${roomId}` });
  const layout = parseLayout(req.query.layout);
  if (!layout) return badLayout(res, req.query.layout);
  if (!req.file) return res.status(400).json({ error: "画像ファイルが送信されていません" });
  if (req.file.mimetype !== "image/png") return res.status(400).json({ error: "PNG形式の画像のみアップロードできます" });
  if (req.file.size > ROOM_TILE.maxBytes) {
    return res.status(400).json({ error: `ファイルサイズが大きすぎます（上限 ${Math.floor(ROOM_TILE.maxBytes / 1024)}KB）` });
  }

  const size = readPngSize(req.file.buffer);
  if (!size) return res.status(400).json({ error: "PNGファイルとして読み取れませんでした" });
  if (
    size.width < ROOM_TILE.minSize ||
    size.width > ROOM_TILE.maxSize ||
    size.height < ROOM_TILE.minSize ||
    size.height > ROOM_TILE.maxSize
  ) {
    return res.status(400).json({
      error: `画像サイズは ${ROOM_TILE.minSize}〜${ROOM_TILE.maxSize}px の範囲にしてください（アップロードされた画像: ${size.width}×${size.height}px）`,
    });
  }

  saveAsset(req.ctx.roomTileDir(layout), roomId, req.file.buffer);
  req.ctx.broadcastAssetChange("room", roomId);
  res.json({ ok: true, layout, ...req.ctx.roomTile(roomId, layout) });
});

api.delete("/rooms/:roomId/tile", (req, res) => {
  const { roomId } = req.params;
  if (!req.ctx.rooms.allRoomIds().has(roomId)) return res.status(404).json({ error: `未知の部屋です: ${roomId}` });
  const layout = parseLayout(req.query.layout);
  if (!layout) return badLayout(res, req.query.layout);
  removeAsset(req.ctx.roomTileDir(layout), roomId);
  req.ctx.broadcastAssetChange("room", roomId);
  res.json({ ok: true });
});

// ---- decor part library (docs/design/09-ai-office-redesign.md §6.3) -------------------------------------------------
api.get("/decor", (req, res) => {
  res.json(req.ctx.decorLibrary());
});

api.post("/decor/:category", upload.single("image"), (req, res) => {
  const { category } = req.params;
  const error = decorStore.validateDecorImage(category, req.file);
  if (error) return res.status(400).json({ error });

  const name = decorStore.saveCustomPart(req.ctx.paths.decorDir, category, req.file.originalname, req.file.buffer);
  const partId = `custom:${category}/${name}`;
  req.ctx.broadcastDecorLibraryChanged();
  const part = req.ctx.decorLibrary().custom[category].find((p) => p.id === partId);
  res.json({ ok: true, part });
});

api.delete("/decor/:category/:name", (req, res) => {
  const { category, name } = req.params;
  if (!decorStore.removeCustomPart(req.ctx.paths.decorDir, category, name)) {
    return res.status(404).json({ error: `部品が見つかりません: custom:${category}/${name}` });
  }
  // Rooms that used it fall back to their theme default (§6.3).
  const affected = req.ctx.rooms.clearPartReferences(`custom:${category}/${name}`);
  req.ctx.broadcastDecorLibraryChanged();
  req.ctx.broadcastRoomDecorChanged(affected);
  res.json({ ok: true, affectedRooms: affected });
});

// Body: { changes: { [slotId]: partId | null } } — only the listed slots change.
api.put("/rooms/:roomId/decor", (req, res) => {
  const { roomId } = req.params;
  if (!req.ctx.rooms.findRoom(roomId)) return res.status(404).json({ error: `未知の部屋です: ${roomId}` });
  const changes = req.body && req.body.changes;
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || Object.keys(changes).length === 0) {
    return res.status(400).json({ error: "変更内容（changes）がありません" });
  }
  for (const [slotId, partId] of Object.entries(changes)) {
    const error = decorStore.validateSlotValue(req.ctx.paths.decorDir, slotId, partId);
    if (error) return res.status(400).json({ error });
  }

  const decor = req.ctx.rooms.setRoomDecor(roomId, changes, decorStore.TOP_LEVEL_SLOTS);
  req.ctx.broadcastRoomDecorChanged([roomId]);
  res.json({ ok: true, decor });
});

// "この部屋を初期状態に戻す" — back to the room's theme defaults.
api.delete("/rooms/:roomId/decor", (req, res) => {
  const { roomId } = req.params;
  if (!req.ctx.rooms.resetRoomDecor(roomId)) return res.status(404).json({ error: `未知の部屋です: ${roomId}` });
  req.ctx.broadcastRoomDecorChanged([roomId]);
  res.json({ ok: true });
});

// ---- config overview (docs/design/10-config-overview.md) -------------------------------------------------
// Re-read on every request: settings files change rarely, so no watcher.
api.get("/config", (req, res) => {
  try {
    res.json(readConfigOverview(req.ctx.root));
  } catch (err) {
    res.status(500).json({ error: `構成の読み込みに失敗しました: ${err.message}` });
  }
});

// ---- new or existing project, .gitignore lines (docs/design/21 §8.5) -------------------------------------
api.get("/setup/project", (req, res) => {
  try {
    res.json(projectSetup.status(req.ctx.root));
  } catch (err) {
    res.status(500).json({ error: `プロジェクトの状態を読めませんでした: ${err.message}` });
  }
});

// ---- standard agents and skills (design 21 §9.1) -----------------------------
function starterContext(ctx) {
  const computed = ctx.rooms.getComputed();
  const coveredRooms = Object.values(ctx.defs)
    .map((def) => ctx.buildCharacter(def, computed))
    .filter((c) => c && !c.unassigned)
    .map((c) => c.roomId);
  return { existingIds: Object.keys(ctx.defs), coveredRooms };
}
const starterLang = (v) => (starterKit.LANGS.includes(v) ? v : "ja");

api.get("/setup/starter", (req, res) => {
  try {
    res.json(starterKit.status(req.ctx.root, starterLang(req.query.lang), starterContext(req.ctx)));
  } catch (err) {
    res.status(500).json({ error: `同梱の一覧を読めませんでした: ${err.message}` });
  }
});

// body: { lang, agents: [names], skills: [names], dryRun }. New files only.
api.post("/setup/starter", (req, res) => {
  if (!sameOriginJson(req)) return res.status(403).json({ error: "このダッシュボードの画面からのみ実行できます" });
  const b = req.body || {};
  if (!starterKit.LANGS.includes(b.lang)) return res.status(400).json({ error: "言語を選んでください" });
  const list = (v) => (Array.isArray(v) && v.every((x) => typeof x === "string") && v.length <= 50 ? v : null);
  const agents = list(b.agents || []);
  const skills = list(b.skills || []);
  if (!agents || !skills) return res.status(400).json({ error: "agents と skills は名前の配列で指定してください" });
  if (!agents.length && !skills.length) return res.status(400).json({ error: "入れるものを選んでください" });
  try {
    const result = starterKit.install(req.ctx.root, b.lang, { agents, skills, dryRun: !!b.dryRun, existingIds: Object.keys(req.ctx.defs) });
    res.json({ ok: true, dryRun: !!b.dryRun, ...result });
  } catch (err) {
    const known = /^同梱にない/.test(err.message);
    res.status(known ? 400 : 500).json({ error: known ? err.message : `入れられませんでした: ${err.message}` });
  }
});

// ---- hook setup (docs/design/15-setup-guide-and-glossary.md §4) ------------------------------------------
api.get("/setup/hooks", (req, res) => {
  try {
    res.json(hookSetup.status(req.ctx.root, INSTALL_ROOT));
  } catch (err) {
    res.status(500).json({ error: `フックの状態を読めませんでした: ${err.message}` });
  }
});

// Writes a command Claude Code will run, so only JSON requests from this
// dashboard's own pages are accepted (a cross-site form post can't send JSON,
// and a cross-site fetch carries a foreign Origin).
function sameOriginJson(req) {
  if (!req.is("application/json")) return false;
  const origin = req.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get("host");
  } catch {
    return false;
  }
}

// Body: { action: "install" | "uninstall", target: "local" | "shared", dryRun }.
api.post("/setup/hooks", (req, res) => {
  if (!sameOriginJson(req)) return res.status(403).json({ error: "このダッシュボードの画面からのみ変更できます" });
  const { action, target, dryRun } = req.body || {};
  try {
    const result = hookSetup.apply(req.ctx.root, INSTALL_ROOT, { action, target, dryRun: dryRun === true });
    if (result.error && !result.after) return res.status(400).json({ error: result.error });
    if (result.error) return res.status(500).json(result);
    res.json({ ...result, status: hookSetup.status(req.ctx.root, INSTALL_ROOT) });
  } catch (err) {
    res.status(500).json({ error: `設定ファイルを書き換えられませんでした: ${err.message}` });
  }
});

// ---- Agent Village's own settings (docs/design/12-unread-reports-and-machine-log.md §5.2) ----------
function villageSettingsBody(root) {
  const settings = villageSettings.readSettings(root);
  return {
    settings,
    resolvedMachineLogDir: villageSettings.resolveDir(root, settings.machineLog.dir),
    defaultMachineLogDir: villageSettings.DEFAULT_MACHINE_LOG_DIR,
    defaultStaleAfterMinutes: villageSettings.DEFAULT_STALE_AFTER_MINUTES,
    file: path.relative(root, villageSettings.settingsFile(root)).split(path.sep).join("/"),
  };
}

api.get("/village-settings", (req, res) => {
  res.json(villageSettingsBody(req.ctx.root));
});

// Body: { machineLog: {...} } or { display: { staleAfterMinutes } } (docs/design/13 §2.1).
api.put("/village-settings", (req, res) => {
  const disp = req.body && req.body.display;
  if (disp !== undefined) {
    if (!disp || typeof disp !== "object") return res.status(400).json({ error: "displayはオブジェクトで指定してください" });
    try {
      const r = villageSettings.writeDisplay(req.ctx.root, disp);
      if (r.error) return res.status(400).json({ error: r.error });
    } catch (err) {
      return res.status(500).json({ error: `設定を保存できませんでした: ${err.message}` });
    }
    // Every open tab re-judges 応答なし？ with the new threshold.
    req.ctx.sendEvent("village-settings-changed", villageSettingsBody(req.ctx.root));
    return res.json(villageSettingsBody(req.ctx.root));
  }
  const ml = req.body && req.body.machineLog;
  if (!ml || typeof ml !== "object") return res.status(400).json({ error: "machineLogを指定してください" });
  if (ml.enabled !== undefined && typeof ml.enabled !== "boolean") return res.status(400).json({ error: "enabledはtrue/falseで指定してください" });
  if (ml.dir !== undefined && typeof ml.dir !== "string") return res.status(400).json({ error: "保存場所は文字列で指定してください" });
  try {
    const result = villageSettings.writeMachineLog(req.ctx.root, ml);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(villageSettingsBody(req.ctx.root));
  } catch (err) {
    res.status(500).json({ error: `設定を保存できませんでした: ${err.message}` });
  }
});

const peekLoaded = (ctx) => countWorking(ctx.defs, ctx.states);

// ---- project switcher (docs/design/11-project-switcher.md §3-§4) -------------------------------------------------
api.get("/projects", (req, res) => {
  res.json({ current: describeProject(req.ctx), projects: projectRegistry.list() });
});

api.post("/projects", (req, res) => {
  const result = projectRegistry.add(req.body?.path, req.body?.label);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ ok: true, project: result.project, current: describeProject(req.ctx), projects: projectRegistry.list() });
});

// Removing only forgets the entry — nothing in the project folder is touched.
api.delete("/projects", (req, res) => {
  if (!projectRegistry.remove(req.body?.path || "")) return res.status(404).json({ error: "登録されていないプロジェクトです" });
  res.json({ ok: true, current: describeProject(req.ctx), projects: projectRegistry.list() });
});

// Only registered folders can be opened — the list is the allow-list. Nothing
// changes for other pages: the asking page moves to the returned url (design 19 §6.2).
api.post("/projects/switch", async (req, res) => {
  const entry = req.body?.path ? projectRegistry.find(req.body.path) : null;
  if (!entry) return res.status(400).json({ error: "登録されていないプロジェクトには切り替えられません" });
  const pid = projectId(projectRegistry.normalize(entry.path));
  const opened = await openProject(pid);
  if (opened.error) return res.status(opened.status).json({ error: opened.error });
  res.json({ ok: true, unchanged: pid === req.ctx.pid, pid, url: pid === home.pid ? "/" : `/?project=${pid}`, current: describeProject(opened.ctx) });
});

// Tabs: every project with its counts. Projects nobody has open are only
// peeked at (read-only, no folder created).
api.get("/projects/tabs", (req, res) => {
  const waits = attention.snapshot({ withContent: false, describeProject: (root) => (root ? projectId(projectRegistry.normalize(root)) : null) }).waits;
  const tabs = tabProjects().map(({ pid, root, label }) => {
    const exists = fs.existsSync(root);
    let counts = { agents: 0, working: 0 };
    let error = null;
    try {
      const ctx = contexts.get(pid);
      counts = ctx && ctx.running ? peekLoaded(ctx) : exists ? peekProject(root) : counts;
    } catch (err) {
      error = err.message;
    }
    return { pid, label, path: root, exists, current: pid === req.ctx.pid, ...counts, waits: waits.filter((w) => w.project === pid).length, error };
  });
  res.json({ tabs });
});

// ---- things waiting for the user, all projects (docs/design/19 §5) --------------------------------------
// `current`: the project of the page that asked.
const describeWaitProject = (ctx) => (root) => {
  if (!root) return { path: "", label: "（不明）", registered: false, current: false, pid: null };
  const entry = projectRegistry.find(root);
  const full = projectRegistry.normalize(root);
  const pid = projectId(full);
  const openable = pid === home.pid || !!entry;
  return { path: full, label: (entry && entry.label) || path.basename(full) || full, registered: !!entry, current: pid === ctx.pid, pid: openable ? pid : null };
};

// Same checks as the terminal: approving a command is running a command.
function approvalDenied(req, requireOrigin) {
  const denied = guard.checkTerminalAccess(req, { requireOrigin });
  if (denied && denied.reason === "not-loopback") return { ...denied, message: "LAN に公開して起動しているため、画面からは許可できません（HOST を 127.0.0.1 にしてください）" };
  return denied;
}

api.get("/attention", (req, res) => {
  const denied = approvalDenied(req, false);
  res.set("Cache-Control", "no-store");
  res.json({ ...attention.snapshot({ withContent: !denied, describeProject: describeWaitProject(req.ctx) }), access: denied ? denied.reason : "ok", accessMessage: denied ? denied.message : null });
});

function approvalGate(req, res) {
  if (!req.is("application/json")) {
    res.status(415).json({ error: "JSON で送ってください" });
    return false;
  }
  const denied = approvalDenied(req, true);
  if (denied) res.status(denied.status).json({ error: denied.message, reason: denied.reason });
  return !denied;
}

api.post("/attention/:requestId/answer", async (req, res) => {
  if (!approvalGate(req, res)) return;
  const r = await attention.answer(req.params.requestId, req.body || {});
  if (r.error) return res.status(r.status).json({ error: r.error, reason: r.reason });
  res.json({ ok: true });
});

// Only takes an entry off the list; the conversation itself is not touched.
api.post("/attention/dismiss", (req, res) => {
  if (!approvalGate(req, res)) return;
  if (!attention.dismiss(req.body || {})) return res.status(404).json({ error: "その項目は消せません" });
  res.json({ ok: true });
});

api.put("/approvals/settings", (req, res) => {
  if (!approvalGate(req, res)) return;
  try {
    const r = attention.updateSettings(req.body || {});
    if (r.error) return res.status(400).json({ error: r.error });
    res.json(r);
  } catch (err) {
    res.status(500).json({ error: `設定を保存できませんでした: ${err.message}` });
  }
});

// ---- embedded terminal (docs/design/17-dashboard-terminal.md) ----------------------------------------------
// The on/off switch belongs to this installation, not to a project: it decides
// whether this PC's dashboard may run programs at all (§8.1, off by default).
const TERMINAL_SETTINGS_FILE = process.env.AGENT_VILLAGE_TERMINAL_SETTINGS_FILE || path.join(INSTALL_ROOT, ".agent-village", "terminal.json");

function terminalEnabled() {
  try {
    return JSON.parse(fs.readFileSync(TERMINAL_SETTINGS_FILE, "utf8")).enabled === true;
  } catch {
    return false;
  }
}

function setTerminalEnabled(enabled) {
  fs.mkdirSync(path.dirname(TERMINAL_SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(TERMINAL_SETTINGS_FILE, JSON.stringify({ enabled: !!enabled }, null, 2) + "\n", "utf8");
}

// What the page needs to decide what to show. Safe to answer without a token:
// it reveals no terminal contents, only whether the feature can be used.
function terminalStatus(req) {
  const denied = guard.checkTerminalAccess(req, { requireOrigin: false });
  return {
    enabled: terminalEnabled(),
    available: terminals.available(),
    loadError: terminals.available() ? null : terminals.loadError(),
    access: denied ? denied.reason : "ok",
    accessMessage: denied ? denied.message : null,
    platform: terminals.platform,
    shellLabel: terminals.shellLabel(),
    maxLive: terminals.MAX_LIVE,
  };
}

// Mutating or content-revealing calls: token + Origin + Host, and the feature on.
function terminalGate(req, res, { requireOrigin = true, requireEnabled = true } = {}) {
  const denied = guard.checkTerminalAccess(req, { requireOrigin });
  if (denied) {
    res.status(denied.status).json({ error: denied.message, reason: denied.reason });
    return false;
  }
  if (requireEnabled && !terminalEnabled()) {
    res.status(403).json({ error: "ターミナル機能は OFF です", reason: "disabled" });
    return false;
  }
  return true;
}

api.get("/terminal/status", (req, res) => {
  res.json(terminalStatus(req));
});

api.put("/terminal/settings", (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON で送ってください" });
  if (!terminalGate(req, res, { requireEnabled: false })) return;
  const enabled = req.body && req.body.enabled;
  if (typeof enabled !== "boolean") return res.status(400).json({ error: "enabled は true/false で指定してください" });
  try {
    setTerminalEnabled(enabled);
  } catch (err) {
    return res.status(500).json({ error: `設定を保存できませんでした: ${err.message}` });
  }
  res.json(terminalStatus(req));
});

api.get("/terminals", (req, res) => {
  if (!terminalGate(req, res, { requireOrigin: false })) return;
  res.json({ terminals: terminals.list(req.ctx.root, projectRegistry.samePath) });
});

api.post("/terminals", (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON で送ってください" });
  if (!terminalGate(req, res)) return;
  const { kind, mode, cols, rows } = req.body || {};
  const result = terminals.create({ root: req.ctx.root, kind, mode, cols, rows });
  if (result.error) return res.status(result.error === "too-many" ? 429 : 400).json({ error: result.message, reason: result.error });
  res.json(result);
});

api.patch("/terminals/:id", (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON で送ってください" });
  if (!terminalGate(req, res)) return;
  const info = terminals.rename(req.params.id, req.body && req.body.title);
  if (!info) return res.status(404).json({ error: "そのターミナルはありません" });
  res.json({ terminal: info });
});

// Turning the feature off is always allowed (stopping things is never a risk),
// so DELETE does not require the feature to be on.
api.delete("/terminals/:id", (req, res) => {
  if (!terminalGate(req, res, { requireEnabled: false })) return;
  if (!terminals.remove(req.params.id)) return res.status(404).json({ error: "そのターミナルはありません" });
  res.json({ ok: true });
});

api.delete("/terminals", (req, res) => {
  if (!terminalGate(req, res, { requireEnabled: false })) return;
  // ?scope=all stops every project's terminals; otherwise only this project's.
  const matches = req.query.scope === "all" ? () => true : projectRegistry.samePath;
  let n = 0;
  for (const t of terminals.list(req.ctx.root, matches)) {
    if (terminals.remove(t.id)) n++;
  }
  res.json({ ok: true, stopped: n });
});

async function withProject(req, res, next) {
  const opened = await openProject(req.params.pid);
  if (opened.error) return res.status(opened.status).json({ error: opened.error });
  req.ctx = opened.ctx;
  next();
}
app.use("/api/p/:pid", withProject, api);
app.use("/api", (req, res, next) => {
  req.ctx = home;
  home.lastUsed = Date.now();
  next();
}, api);

app.use("/assets/custom", (req, res, next) => home.customAssetStatic(req, res, next));
app.use(STARTER_URL, express.static(STARTER_DIR, { index: false })); // design 21 §10
// Only for a project that is open: an asset URL is never a way to open one.
app.use("/assets/p/:pid", (req, res, next) => {
  const ctx = contexts.get(req.params.pid);
  if (!ctx || !ctx.running) return res.status(404).end();
  ctx.customAssetStatic(req, res, next);
});
// xterm.js is served from node_modules, not a CDN, so the terminal works
// offline and without a third-party site (§4.1).
const XTERM_DIRS = {
  xterm: ["@xterm", "xterm"],
  "addon-fit": ["@xterm", "addon-fit"],
  "addon-web-links": ["@xterm", "addon-web-links"],
  "addon-unicode11": ["@xterm", "addon-unicode11"],
};
for (const [name, parts] of Object.entries(XTERM_DIRS)) {
  let dir = null;
  try {
    dir = path.dirname(require.resolve(`${parts.join("/")}/package.json`));
  } catch {
    console.warn(`[startup] ${parts.join("/")} is not installed; the terminal panel will not load`);
  }
  if (dir) app.use(`/vendor/${name}`, express.static(dir, { index: false }));
}
app.use(express.static(PUBLIC_DIR));

// Only opened when launched through the `agent-village` CLI (bin/agent-village.js
// sets this) — the raw `node server/src/index.js` dev entry point stays silent so
// restarting during development doesn't keep popping new browser tabs.
function openBrowser(url) {
  const cmd = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, (err) => {
    if (err) console.warn(`[startup] could not auto-open browser: ${err.message}`);
  });
}

const server = app.listen(PORT, HOST, () => {
  console.log(`Agent Village server listening on http://localhost:${PORT}${HOST === "127.0.0.1" ? "" : ` (host ${HOST})`}`);
  console.log(`  target project:      ${home.root}`);
  console.log(`  watching definitions: ${home.paths.defDir}`);
  console.log(`  watching state:       ${home.paths.stateDir}`);
  console.log(`  watching report logs: ${home.paths.logsDir}`);
  console.log(`  watching assets:      ${home.paths.charDir}, ${home.paths.roomAssetDir}, ${home.paths.decorDir}`);
  console.log(`  rooms config:         ${home.paths.roomsFile}${home.roomsFileWasCreated ? " (created from template)" : ""}`);
  console.log(`  agents loaded:        ${Object.keys(home.defs).length} (${Object.keys(home.defs).join(", ") || "none"})`);
  console.log("");
  console.log(`  ターミナルも使うときは、この URL で開いてください（一度開けば 30 日間は不要）:`);
  console.log(`    ${guard.urlWithToken(`http://localhost:${PORT}`)}`);

  if (process.env.AGENT_VILLAGE_AUTO_OPEN === "1") openBrowser(guard.urlWithToken(`http://localhost:${PORT}`));
});

// Tells the hook where to ask (docs/design/19 §5.5). With two servers started
// from the same folder, the first one keeps the job until it stops.
async function claimHooks() {
  const cur = live.readJson(live.serverFile());
  if (cur && cur.pid === process.pid && cur.port === Number(PORT)) return;
  if (cur && (await hello(cur.port, guard.token))) return;
  try {
    live.writeJson(live.serverFile(), { port: Number(PORT), pid: process.pid, startedAt: new Date().toISOString() });
  } catch (err) {
    console.warn(`[attention] could not write server.json: ${err.message}`);
  }
}
if (guard.loopback) {
  server.once("listening", claimHooks);
  setInterval(claimHooks, 10000).unref();
  process.on("exit", () => {
    const cur = live.readJson(live.serverFile());
    if (cur && cur.pid === process.pid) fs.rmSync(live.serverFile(), { force: true });
  });
}

// WebSocket for the terminal panel (§5): same port as the HTTP server.
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  const reject = (code, text) => {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };
  const m = /^\/api(?:\/p\/([0-9a-f]{12}))?\/terminal$/.exec(url.pathname);
  if (!m) return reject(404, "Not Found");
  const ctx = m[1] ? contexts.get(m[1]) : home;
  if (!ctx) return reject(404, "Not Found");
  // WebSockets are exempt from the same-origin policy, so a missing Origin is a refusal here.
  if (guard.checkTerminalAccess(req, { requireOrigin: true })) return reject(403, "Forbidden");
  if (!terminalEnabled()) return reject(403, "Forbidden");
  const t = terminals.get(url.searchParams.get("id") || "");
  if (!t || !projectRegistry.samePath(t.root, ctx.root)) return reject(404, "Not Found");
  wss.handleUpgrade(req, socket, head, (ws) => terminals.attach(t, ws));
});

// Never leave claude/shell processes behind when the dashboard stops (§6.3, §10).
process.on("exit", () => terminals.killAllSync());
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => process.exit(0));
}
// For server/scripts/terminal-check.js: Windows can't deliver SIGTERM to a child,
// so the check closes stdin to ask for the same clean exit.
if (process.env.AGENT_VILLAGE_EXIT_ON_STDIN_END === "1") {
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}
