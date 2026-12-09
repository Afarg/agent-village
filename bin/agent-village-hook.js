#!/usr/bin/env node
// Claude Code hook writer for Agent Village (docs/design/05-hooks-state-writer.md,
// docs/design/06-permission-wait-bubble.md).
//
// Registered for the SubagentStart / SubagentStop / PermissionRequest hook
// events in a target project's .claude/settings.json (matcher: "" — fires
// for every subagent type, custom or built-in). Reads the hook JSON payload
// from stdin and writes agents/state/<agentId>.json per
// docs/design/02-agent-state-model.md §4.
//
// Deliberately does NOT try to recover the task's human title/description by
// correlating this event with the preceding PreToolUse(Agent) call: the two
// events share no common id in practice when multiple subagents of the same
// type run concurrently in one turn (verified empirically — not documented).
// Skipping that correlation keeps this script simple and always-correct
// rather than occasionally wrong.
//
// SAFETY (docs/design/06 §7.1, docs/design/19 §5.5): PermissionRequest is a
// decision-capable hook — Claude Code honors a
// `{"hookSpecificOutput":{"decision":{"behavior":...}}}` JSON on stdout, and
// exit code 2 blocks the permission prompt from ever showing. stdout is written
// in exactly one place (writeDecision), only with an answer the user gave in
// the dashboard, received from a server that proved it knows the access token.
// In every other case — server stopped, feature off, any error — nothing is
// printed and the exit code is 0, so the terminal's own prompt decides. Other
// events must never print either: SessionStart/UserPromptSubmit output would
// be added to Claude's context.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { slugify } = require(path.join(__dirname, "..", "server", "src", "lib", "agentDefs.js"));
const villageSettings = require(path.join(__dirname, "..", "server", "src", "lib", "villageSettings.js"));

const live = require(path.join(__dirname, "..", "server", "src", "lib", "liveStore.js"));
const hookClient = require(path.join(__dirname, "..", "server", "src", "lib", "hookClient.js"));

const DELAYED_IDLE_FLAG = "--delayed-idle";
const IDLE_DELAY_MS = 5000;

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
  });
}

function atomicWrite(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  live.retryBusy(() => fs.renameSync(tmp, file));
}

function stateFilePath(projectRoot, agentId) {
  return path.join(projectRoot, "agents", "state", `${agentId}.json`);
}

function nowIso() {
  return new Date().toISOString();
}

// docs/design/08-report-history.md — permanent, append-only per-agent report
// history, separate from the rolling `log` kept inside agents/state/*.json.
function readExistingState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null; // missing/corrupt — treat as "no prior state"
  }
}

// docs/design/02-agent-state-model.md §4.2 — `log` is meant to be append-only,
// keeping the most recent ~50 entries. (Previously each caller overwrote it
// with a single-entry array instead of appending — fixed here.)
function appendedLog(existing, entry) {
  const prevLog = Array.isArray(existing && existing.log) ? existing.log : [];
  return [...prevLog, entry].slice(-50);
}

function logFilePath(projectRoot, agentId) {
  return path.join(projectRoot, "agents", "logs", `${agentId}.ndjson`);
}

// Plain append (not the temp+rename atomicWrite pattern, which is for
// whole-file replacement): NDJSON is designed to be grown by appending, and
// write concurrency here is low (single local dev machine).
function appendNdjsonLine(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n", "utf8");
}

// docs/design/12-unread-reports-and-machine-log.md §5 — one NDJSON line per
// event for investigating on the PC (grep/jq), in a folder the user can move
// via agents/config/village.json. Fixed field set; tool_input and the raw
// payload are never written (they can carry secrets). Any failure here is
// swallowed: the human-facing files above must still be written.
function writeMachineLog(projectRoot, agentId, payload, event, extra = {}) {
  try {
    const settings = villageSettings.readSettings(projectRoot);
    if (!settings.machineLog.enabled) return;
    const str = (v) => (typeof v === "string" && v ? v : null);
    appendNdjsonLine(villageSettings.machineLogFile(projectRoot, agentId, settings), {
      v: 1,
      ts: nowIso(),
      event,
      agentId,
      agentType: String(payload.agent_type || ""),
      taskId: str(payload.agent_id),
      sessionId: str(payload.session_id),
      project: path.resolve(projectRoot),
      cwd: str(payload.cwd),
      permissionMode: str(payload.permission_mode),
      transcriptPath: str(payload.agent_transcript_path) || str(payload.transcript_path),
      tool: null,
      message: null,
      durationMs: null,
      ...extra,
    });
  } catch (err) {
    process.stderr.write(`[agent-village-hook] machine log write failed: ${err.message}
`);
  }
}

function handleSubagentStart(payload, projectRoot) {
  const agentId = slugify(payload.agent_type || "");
  if (!agentId) return;
  const now = nowIso();
  const file = stateFilePath(projectRoot, agentId);
  const existing = readExistingState(file);
  const entry = { ts: now, level: "info", text: "開始しました" };

  atomicWrite(file, {
    schemaVersion: 1,
    agentId,
    status: "working",
    updatedAt: now,
    task: {
      taskId: payload.agent_id || `hook-${Date.now()}`,
      title: `${payload.agent_type} を実行中`,
      assignedAt: now,
      startedAt: now,
      progress: null,
    },
    log: appendedLog(existing, entry),
    result: null,
  });
  appendNdjsonLine(logFilePath(projectRoot, agentId), { ...entry, agentId, taskId: payload.agent_id || null });
  writeMachineLog(projectRoot, agentId, payload, "start");
}

function handleSubagentStop(payload, projectRoot, hookScriptPath) {
  const agentId = slugify(payload.agent_type || "");
  if (!agentId) return;
  const now = nowIso();
  const file = stateFilePath(projectRoot, agentId);

  // No previous state file (or it's unreadable) — fine, we just won't have
  // the original title/timestamps/log to carry into the "done" record.
  const existing = readExistingState(file);
  const prevTask = (existing && existing.task) || null;

  const summary = String(payload.last_assistant_message || "").trim().slice(0, 300) || "完了しました";
  const entry = { ts: now, level: "result", text: summary };
  atomicWrite(file, {
    schemaVersion: 1,
    agentId,
    status: "done",
    updatedAt: now,
    task: prevTask,
    log: appendedLog(existing, entry),
    result: { ok: true, summary, finishedAt: now },
  });
  appendNdjsonLine(logFilePath(projectRoot, agentId), { ...entry, agentId, taskId: payload.agent_id || null });
  const startedMs = Date.parse(prevTask && prevTask.startedAt);
  writeMachineLog(projectRoot, agentId, payload, "stop", {
    message: String(payload.last_assistant_message || ""),
    durationMs: Number.isFinite(startedMs) ? Date.parse(now) - startedMs : null,
  });

  // Returning to idle after a "done" is the writer's responsibility
  // (docs/design/02-agent-state-model.md §4.2, "doneの寿命"). Do it from a
  // detached child so this hook process can exit immediately instead of
  // blocking the Claude Code turn for IDLE_DELAY_MS.
  const child = require("child_process").spawn(process.execPath, [hookScriptPath, DELAYED_IDLE_FLAG, file, agentId], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

function handlePermissionRequest(payload, projectRoot) {
  // Correlation requires `agent_type` (the same key SubagentStart/Stop use to
  // name the state file). Without it we cannot tell which character is
  // asking, and docs/design/06-permission-wait-bubble.md §6 "Case B" says to
  // stay silent rather than guess (wrong attribution is worse than no bubble).
  const agentId = slugify(payload.agent_type || "");
  if (!agentId) return;

  const file = stateFilePath(projectRoot, agentId);
  const existing = readExistingState(file);
  if (!existing) {
    // No prior SubagentStart record for this agent (or it's unreadable) —
    // nothing to attach pendingPermission to. Fail soft, write nothing.
    return;
  }

  atomicWrite(file, {
    ...existing,
    updatedAt: nowIso(),
    pendingPermission: { tool: String(payload.tool_name || ""), requestedAt: nowIso() },
  });

  // Permission-wait is the one extra lifecycle-adjacent event this hook can
  // observe (see docs/design/05-hooks-state-writer.md §4 — start/stop are the
  // only two guaranteed endpoints). Record it in the permanent report history
  // even though it doesn't touch the rolling `log` above.
  appendNdjsonLine(logFilePath(projectRoot, agentId), {
    ts: nowIso(),
    level: "warn",
    text: `許可待ち: ${payload.tool_name || "(unknown tool)"}`,
    agentId,
    // PermissionRequest payloads carry no subagent id; the running task's id
    // from the state file ties this line to its context (docs/design/12 §3.1).
    taskId: (existing.task && existing.task.taskId) || null,
  });
  writeMachineLog(projectRoot, agentId, { ...payload, agent_id: payload.agent_id || (existing.task && existing.task.taskId) }, "permission", {
    tool: String(payload.tool_name || "") || null,
  });
}

// ---- conversations and waits of all projects (docs/design/19 §5.1-§5.5) ------
const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const KIND = { AskUserQuestion: "question", ExitPlanMode: "plan" };
// Set by the dashboard on the terminals it starts (design 19 §7), so the list can open that tab.
const TERMINAL_ID = /^[0-9a-f]{16}$/.test(process.env.AGENT_VILLAGE_TERMINAL_ID || "") ? process.env.AGENT_VILLAGE_TERMINAL_ID : null;

// The answers to a question come back inside its input (PostToolUse), so they
// are left out of the hash that ties the two together.
function waitHash(tool, input, token) {
  if (tool === "AskUserQuestion" && input && typeof input === "object") {
    const { answers, ...rest } = input;
    return live.inputHash(tool, rest, token);
  }
  return live.inputHash(tool, input, token);
}

// The page sends only the answers; the input given back to Claude is the one
// this hook received (design 19 §7). Every question needs a non-empty answer.
function questionAnswers(input, answers) {
  const questions = input && Array.isArray(input.questions) ? input.questions : null;
  if (!questions || !questions.length || !answers || typeof answers !== "object") return null;
  const out = {};
  for (const q of questions) {
    const a = q && typeof q.question === "string" ? answers[q.question] : undefined;
    if (typeof a !== "string" || !a.trim() || a.length > 4000) return null;
    out[q.question] = a.trim();
  }
  return Object.keys(answers).length === questions.length ? out : null;
}

function updateSession(payload, projectRoot, patch) {
  const now = nowIso();
  live.writeSession({
    v: 1,
    sessionId: payload.session_id,
    title: null,
    startedAt: now,
    ...live.readSession(payload.session_id),
    project: path.resolve(projectRoot),
    updatedAt: now,
    terminalId: TERMINAL_ID, // null outside the dashboard (a resumed session may move)
    ...patch,
  });
}

function trackSession(payload, projectRoot) {
  const id = payload.session_id;
  if (!live.validId(id)) return;
  const event = payload.hook_event_name;
  if (event === "SessionStart") {
    // Compaction happens in the middle of work and does not end it.
    if (payload.source !== "compact") updateSession(payload, projectRoot, { status: "waiting_input" });
  } else if (event === "UserPromptSubmit") {
    const title = live.titleFromPrompt(payload.prompt);
    live.clearWaits(id, null);
    updateSession(payload, projectRoot, { status: "working", ...(title ? { title } : {}) });
  } else if (event === "Stop") {
    // Stop also fires while subagents keep working in the background.
    const busy = Array.isArray(payload.background_tasks) && payload.background_tasks.some((t) => t && t.type === "subagent" && t.status === "running");
    live.clearWaits(id, null);
    updateSession(payload, projectRoot, { status: busy ? "working" : "waiting_input" });
  } else if (event === "Notification" && payload.notification_type === "idle_prompt") {
    live.clearWaits(id, null);
    updateSession(payload, projectRoot, { status: "waiting_input" });
  } else if (event === "SessionEnd") {
    live.clearWaits(id);
    live.remove("sessions", id);
  } else if (event === "SubagentStop" && payload.agent_id) {
    live.clearWaits(id, payload.agent_id);
  }
}

// The character's bubble goes away as soon as the question is settled.
function clearPendingPermission(payload, projectRoot) {
  const agentId = slugify(payload.agent_type || "");
  if (!agentId) return;
  const file = stateFilePath(projectRoot, agentId);
  const cur = readExistingState(file);
  if (!cur || !cur.pendingPermission) return;
  const { pendingPermission, ...rest } = cur;
  atomicWrite(file, { ...rest, updatedAt: nowIso() });
}

function handlePostToolUse(payload, projectRoot) {
  const id = payload.session_id;
  if (!live.validId(id) || !live.list("waits").some((w) => w.sessionId === id)) return; // the usual case
  const hash = waitHash(String(payload.tool_name || ""), payload.tool_input, live.readToken());
  const gone = live.clearWaits(id, payload.agent_id || null, (w) => w.inputHash === hash);
  if (gone.length) clearPendingPermission(payload, projectRoot);
}

function writeDecision(decision) {
  return new Promise((resolve) => {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }), resolve);
  });
}

async function askDashboard(payload, projectRoot) {
  if (!live.validId(payload.session_id)) return;
  const token = live.readToken();
  const tool = String(payload.tool_name || "");
  const agentId = payload.agent_id || null;
  const wait = {
    v: 1,
    requestId: crypto.randomBytes(16).toString("hex"),
    sessionId: payload.session_id,
    project: path.resolve(projectRoot),
    agentId,
    agentType: payload.agent_type ? String(payload.agent_type) : null,
    tool,
    kind: KIND[tool] || "permission",
    inputHash: waitHash(tool, payload.tool_input, token),
    requestedAt: nowIso(),
  };
  // One agent asks one thing at a time, so its earlier waits are settled.
  live.clearWaits(wait.sessionId, agentId);
  live.writeWait(wait);

  const server = await hookClient.findServer(token);
  if (!server) return;
  const answerable =
    server.approvals === true &&
    (wait.kind !== "question" || (Array.isArray(payload.tool_input && payload.tool_input.questions) && payload.tool_input.questions.length > 0)) &&
    !!payload.tool_input &&
    typeof payload.tool_input === "object" &&
    Buffer.byteLength(JSON.stringify(payload.tool_input)) <= MAX_INPUT_BYTES;
  // A subagent's prompt does not show in the terminal while this hook waits, so
  // only wait when someone can actually answer in the dashboard.
  if (agentId && (!answerable || !server.viewers || !server.subagentWaitSec)) return;

  const limitMs = agentId ? (server.subagentWaitSec + 5) * 1000 : 3570 * 1000;
  const reply = await hookClient.requestDecision(server, token, { wait, answerable, ...(answerable ? { input: payload.tool_input } : {}) }, limitMs);
  if (!answerable || !reply) return;
  if (reply.behavior === "allow" && wait.kind === "question") {
    const answers = questionAnswers(payload.tool_input, reply.answers);
    if (!answers) return; // malformed: leave it to the terminal
    await writeDecision({ behavior: "allow", updatedInput: { ...payload.tool_input, answers } });
  } else if (reply.behavior === "allow" && wait.kind === "plan") {
    // A plain allow does not approve a plan; the original input has to come along (§3 K, M).
    await writeDecision({ behavior: "allow", updatedInput: payload.tool_input });
  } else if (reply.behavior === "allow") await writeDecision({ behavior: "allow" });
  else if (reply.behavior === "deny") await writeDecision({ behavior: "deny", message: String(reply.message || "") });
  else return;
  live.remove("waits", wait.requestId);
  clearPendingPermission(payload, projectRoot);
}

function handleDelayedIdle(file, agentId) {
  setTimeout(() => {
    try {
      atomicWrite(file, {
        schemaVersion: 1,
        agentId,
        status: "idle",
        updatedAt: nowIso(),
        task: null,
        log: [],
        result: null,
      });
    } catch (err) {
      process.stderr.write(`[agent-village-hook] delayed idle write failed: ${err.message}\n`);
    }
    process.exit(0);
  }, IDLE_DELAY_MS);
}

async function main() {
  if (process.argv[2] === DELAYED_IDLE_FLAG) {
    handleDelayedIdle(process.argv[3], process.argv[4]);
    return;
  }

  const raw = await readStdin();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return; // Malformed input — fail soft, never block the Claude Code turn.
  }

  if (!payload || typeof payload !== "object") return;

  const projectRoot = process.env.CLAUDE_PROJECT_DIR || payload.cwd;
  if (!projectRoot) return;

  // The list is an extra: if it fails, the records below must still be written.
  try {
    trackSession(payload, projectRoot);
  } catch (err) {
    process.stderr.write(`[agent-village-hook] session record failed: ${err.message}\n`);
  }

  if (payload.hook_event_name === "SubagentStart") {
    handleSubagentStart(payload, projectRoot);
  } else if (payload.hook_event_name === "SubagentStop") {
    handleSubagentStop(payload, projectRoot, __filename);
  } else if (payload.hook_event_name === "PermissionRequest") {
    handlePermissionRequest(payload, projectRoot);
    await askDashboard(payload, projectRoot);
  } else if (payload.hook_event_name === "PostToolUse") {
    handlePostToolUse(payload, projectRoot);
  }
}

main().catch((err) => {
  process.stderr.write(`[agent-village-hook] ${err.message}\n`);
});
