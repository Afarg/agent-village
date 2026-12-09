// Everything that waits for the user, across projects, and the answers given
// from the dashboard (docs/design/19-multi-project-and-approval.md §5.3-§5.7).
//
// A hook that asks for a decision keeps its HTTP request open. The wait is over
// without us when either
//   - the request closes: Claude Code kills the hook on "no"/Esc in the terminal;
//   - the wait's file is gone: after "yes" in the terminal the hook is left
//     running, and only PostToolUse/Stop/the next prompt (which remove the
//     file) tell. Until the command has finished, nothing does (design 19 §8).
// What is to be approved (the tool input) lives only in `open`, never on disk.
const fs = require("fs");
const path = require("path");
const chokidar = require("chokidar");
const live = require("./liveStore");

const HIDE_AFTER_MS = 12 * 3600 * 1000;
const DELETE_AFTER_MS = 7 * 24 * 3600 * 1000;
// A hook writes its wait file just before it connects; don't show "answer in
// the terminal" for that moment.
const CONNECT_GRACE_MS = 1500;
const MAX_OPEN = 200;
const MAIN_WAIT_MS = 3540 * 1000; // a little under the hook's timeout (hookSetup.js)
const MESSAGE_MAX = 2000; // a plan revision request can be longer than a reason
const ANSWER_MAX = 4000;
const WAIT_SEC = { min: 0, max: 300, fallback: 60 };

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const ageMs = (iso) => Date.now() - Date.parse(iso);

function createAttention({ settingsFile, onChange }) {
  const open = new Map(); // requestId -> { wait, input, answerable, res, timer, expiresAt }
  let waits = [];
  let sessions = [];
  let timer = null;

  // ---- settings ------------------------------------------------------------
  function settings() {
    const raw = live.readJson(settingsFile) || {};
    const sec = raw.subagentWaitSec;
    return {
      enabled: raw.enabled === true,
      subagentWaitSec: Number.isInteger(sec) && sec >= WAIT_SEC.min && sec <= WAIT_SEC.max ? sec : WAIT_SEC.fallback,
    };
  }

  function updateSettings(patch) {
    const next = settings();
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") return { error: "enabled は true/false で指定してください" };
      next.enabled = patch.enabled;
    }
    if (patch.subagentWaitSec !== undefined) {
      const n = patch.subagentWaitSec;
      if (!Number.isInteger(n) || n < WAIT_SEC.min || n > WAIT_SEC.max) return { error: `待つ時間は ${WAIT_SEC.min}〜${WAIT_SEC.max} 秒の整数で指定してください` };
      next.subagentWaitSec = n;
    }
    live.writeJson(settingsFile, next);
    // Off means off now: hand everything that could still be approved back to the terminal.
    if (!next.enabled) {
      for (const e of [...open.values()]) if (e.answerable) finish(e, { behavior: "release" });
    }
    changed();
    return { settings: next };
  }

  // ---- files ---------------------------------------------------------------
  function reload() {
    sessions = live.list("sessions").filter((s) => live.validId(s.sessionId) && Number.isFinite(Date.parse(s.updatedAt)));
    waits = live.list("waits").filter((w) => live.validId(w.requestId) && Number.isFinite(Date.parse(w.requestedAt)));
    for (const e of [...open.values()]) if (!live.exists("waits", e.wait.requestId)) finish(e, { behavior: "release" });
    for (const s of sessions) if (ageMs(s.updatedAt) > DELETE_AFTER_MS) live.remove("sessions", s.sessionId);
    for (const w of waits) if (ageMs(w.requestedAt) > DELETE_AFTER_MS) live.remove("waits", w.requestId);
  }

  function changed(delay = 60) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        reload();
      } catch (err) {
        console.warn(`[attention] could not read the live files: ${err.message}`);
      }
      onChange();
      if (waits.some((w) => !open.has(w.requestId) && ageMs(w.requestedAt) < CONNECT_GRACE_MS)) changed(CONNECT_GRACE_MS);
    }, delay);
  }

  // ---- hook side -----------------------------------------------------------
  // Keeps `res` open until there is a decision. Returns { status, error } if refused.
  function register(body, res) {
    const w = (body && body.wait) || {};
    if (!live.validId(w.requestId) || !live.validId(w.sessionId) || open.has(w.requestId) || !live.exists("waits", w.requestId)) return { status: 400, error: "bad request" };
    if (open.size >= MAX_OPEN) return { status: 429, error: "too many" };
    const wait = {
      requestId: w.requestId,
      sessionId: w.sessionId,
      project: str(w.project, 1000),
      agentId: str(w.agentId, 100) || null,
      agentType: str(w.agentType, 200) || null,
      tool: str(w.tool, 200),
      kind: ["permission", "question", "plan"].includes(w.kind) ? w.kind : "permission",
      inputHash: str(w.inputHash, 64),
      requestedAt: Number.isFinite(Date.parse(w.requestedAt)) ? w.requestedAt : new Date().toISOString(),
    };
    const { enabled, subagentWaitSec } = settings();
    const input = body.input && typeof body.input === "object" ? body.input : null;
    // Questions and plans are answered too (design 19 §7); a question needs its list.
    const answerable = enabled && body.answerable === true && !!input && (wait.kind !== "question" || (Array.isArray(input.questions) && input.questions.length > 0));
    // A subagent's terminal prompt only appears once the hook lets go.
    if (wait.agentId && (!answerable || subagentWaitSec === 0)) {
      res.json({ behavior: "release" });
      return null;
    }
    const ms = wait.agentId ? subagentWaitSec * 1000 : MAIN_WAIT_MS;
    const entry = { wait, input: answerable ? body.input : null, answerable, res, expiresAt: wait.agentId ? Date.now() + ms : null };
    entry.timer = setTimeout(() => finish(entry, { behavior: "release" }), ms);
    open.set(wait.requestId, entry);
    res.on("close", () => {
      if (open.get(wait.requestId) !== entry) return; // answered or released
      drop(entry);
      live.remove("waits", wait.requestId);
      changed();
    });
    changed();
    return null;
  }

  function drop(entry) {
    clearTimeout(entry.timer);
    open.delete(entry.wait.requestId);
    entry.input = null;
  }

  // Resolves to true once the reply has left for the hook.
  async function finish(entry, reply) {
    drop(entry);
    const { res } = entry;
    const sent = await new Promise((resolve) => {
      if (res.destroyed || res.writableEnded) return resolve(false);
      res.once("finish", () => resolve(true));
      res.once("close", () => resolve(false));
      res.json(reply);
    });
    // A released wait stays on the list as "answer in the terminal".
    if (reply.behavior !== "release" || !sent) live.remove("waits", entry.wait.requestId);
    changed();
    return sent;
  }

  // ---- page side -----------------------------------------------------------
  // Every question answered with a non-empty string (the hook checks again).
  function questionAnswers(input, answers) {
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) return null;
    const questions = input.questions.map((q) => q && q.question).filter((q) => typeof q === "string");
    if (Object.keys(answers).length !== questions.length) return null;
    const out = {};
    for (const q of questions) {
      const a = answers[q];
      if (typeof a !== "string" || !a.trim() || a.length > ANSWER_MAX) return null;
      out[q] = a.trim();
    }
    return out;
  }

  async function answer(requestId, { behavior, message, inputHash, answers } = {}) {
    if (!["allow", "deny", "release"].includes(behavior)) return { status: 400, error: "behavior は allow / deny / release で指定してください" };
    if (message !== undefined && typeof message !== "string") return { status: 400, error: "理由は文字列で指定してください" };
    const entry = open.get(requestId);
    if (!entry) return { status: 409, reason: "gone", error: "すでに端末で回答されたか、時間が過ぎています" };
    if (!settings().enabled || !entry.answerable) return { status: 403, reason: "disabled", error: "この項目には画面から答えられません。端末で答えてください" };
    if (behavior !== "release" && (!entry.wait.inputHash || inputHash !== entry.wait.inputHash)) {
      return { status: 409, reason: "changed", error: "表示中の内容と一致しません。画面を読み直してください" };
    }
    const reply = { behavior };
    if (behavior === "allow" && entry.wait.kind === "question") {
      reply.answers = questionAnswers(entry.input, answers);
      if (!reply.answers) return { status: 400, error: "すべての質問に答えてください" };
    }
    if (behavior === "deny") reply.message = (message || "").trim().slice(0, MESSAGE_MAX) || "ユーザーが Agent Village の画面から拒否しました";
    if (!(await finish(entry, reply))) return { status: 409, reason: "gone", error: "届く前に、端末側で回答されたか終了していました" };
    return { ok: true };
  }

  // Takes an entry off the list. A request a hook is still waiting on can't be dismissed.
  function dismiss({ sessionId, requestId }) {
    if (requestId !== undefined) {
      if (!live.validId(requestId) || open.has(requestId)) return false;
      live.remove("waits", requestId);
    } else {
      if (!live.validId(sessionId)) return false;
      live.remove("sessions", sessionId);
    }
    changed();
    return true;
  }

  // withContent: only for pages that passed the token check.
  function snapshot({ withContent, describeProject }) {
    const byId = new Map(sessions.map((s) => [s.sessionId, s]));
    // A name given on the dashboard (design 19 §7.2) wins over the instruction's start.
    const nameOf = (s) => (s && s.look && typeof s.look.name === "string" && s.look.name) || (s && s.title) || null;
    const title = (id) => (withContent && nameOf(byId.get(id))) || null;
    // The dashboard terminal the conversation runs in (null: a terminal outside).
    const terminalOf = (id) => (byId.get(id) && /^[0-9a-f]{16}$/.test(byId.get(id).terminalId || "") ? byId.get(id).terminalId : null);
    const listed = (w) => !open.has(w.requestId) && ageMs(w.requestedAt) >= CONNECT_GRACE_MS && ageMs(w.requestedAt) < HIDE_AFTER_MS;
    const all = [...[...open.values()].map((e) => e.wait), ...waits.filter(listed)];
    const busy = new Set(all.filter((w) => !w.agentId).map((w) => w.sessionId));
    return {
      waits: all
        .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))
        .map((w) => {
          const e = open.get(w.requestId);
          const answerable = !!(e && e.answerable && withContent);
          return {
            requestId: w.requestId,
            sessionId: w.sessionId,
            project: describeProject(w.project),
            sessionTitle: title(w.sessionId),
            agentType: w.agentType || null,
            tool: w.tool,
            kind: w.kind,
            requestedAt: w.requestedAt,
            connected: !!e,
            expiresAt: e && e.expiresAt ? new Date(e.expiresAt).toISOString() : null,
            answerable,
            input: answerable ? e.input : null,
            inputHash: answerable ? w.inputHash : null,
            terminalId: withContent ? terminalOf(w.sessionId) : null,
          };
        }),
      idle: sessions
        .filter((s) => s.status === "waiting_input" && !busy.has(s.sessionId) && ageMs(s.updatedAt) < HIDE_AFTER_MS)
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .map((s) => ({ sessionId: s.sessionId, project: describeProject(s.project), sessionTitle: title(s.sessionId), since: s.updatedAt, terminalId: withContent ? terminalOf(s.sessionId) : null })),
      // Names of the main conversations, for their characters (§6.3). Token-checked pages only.
      titles: withContent ? Object.fromEntries(sessions.filter((s) => nameOf(s)).map((s) => [s.sessionId, nameOf(s)])) : {},
      settings: settings(),
      serverTime: new Date().toISOString(),
    };
  }

  function start() {
    for (const kind of ["sessions", "waits"]) fs.mkdirSync(path.join(live.liveDir(), kind), { recursive: true });
    reload();
    chokidar
      .watch(live.liveDir(), { ignoreInitial: true, ignored: /\.tmp$/ })
      .on("all", () => changed())
      .on("ready", () => changed());
  }

  return { start, settings, updateSettings, register, answer, dismiss, snapshot };
}

module.exports = { createAttention };
