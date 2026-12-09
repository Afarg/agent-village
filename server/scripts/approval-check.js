#!/usr/bin/env node
// Automated checks for the 操作待ち list and answering from the dashboard
// (docs/design/19-multi-project-and-approval.md §10).
//
//   node server/scripts/approval-check.js
//
// Runs the real hook script against its own server on a spare port, with
// throw-away data folders, so the real ones are never touched.
const path = require("path");
const os = require("os");
const fs = require("fs");
const http = require("http");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const HOOK = path.join(ROOT, "bin", "agent-village-hook.js");
const PORT = 4800 + Math.floor(Math.random() * 190);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "av-approval-"));
const DATA = path.join(TMP, "data");
const PROJECT = path.join(TMP, "project");
const OTHER = path.join(TMP, "other");
const SECRET = "SECRET_MARK_7f3a9c";
const SELF = { Origin: `http://localhost:${PORT}` };

for (const p of [PROJECT, OTHER]) fs.mkdirSync(path.join(p, ".claude", "agents"), { recursive: true });
fs.writeFileSync(path.join(PROJECT, ".claude", "agents", "writer.md"), "---\nname: writer\ndescription: writes\ntools: Write\n---\n");
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, "projects.json"), JSON.stringify({ projects: [{ path: PROJECT, label: "見本" }] }));

const ENV = {
  ...process.env,
  AGENT_VILLAGE_DATA_DIR: DATA,
  AGENT_VILLAGE_REGISTRY_FILE: path.join(DATA, "projects.json"),
  AGENT_VILLAGE_TERMINAL_SETTINGS_FILE: path.join(DATA, "terminal.json"),
  AGENT_VILLAGE_USER_CLAUDE_DIR: path.join(TMP, "home"),
  AGENT_VILLAGE_AUTO_OPEN: "0",
  AGENT_VILLAGE_EXIT_ON_STDIN_END: "1",
  PORT: String(PORT),
};
delete ENV.AGENT_VILLAGE_TOKEN_FILE;
delete ENV.CLAUDE_PROJECT_DIR;
delete ENV.HOST;

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "  NG "} ${name}${detail !== "" ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(60);
  }
}

function request(method, urlPath, { headers = {}, body, port = PORT } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host: "127.0.0.1", port, method, path: urlPath, agent: false, headers: { Host: `localhost:${port}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}), ...headers } },
      (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode, json, text });
        });
      }
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

// Runs the hook the way Claude Code does. `done` resolves when it exits.
function hook(payload, { cwd = PROJECT, raw, env = {} } = {}) {
  const t0 = Date.now();
  const child = spawn(process.execPath, [HOOK], { env: { ...ENV, CLAUDE_PROJECT_DIR: cwd, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  const h = { child, out: "", err: "", exited: false };
  child.stdout.on("data", (c) => (h.out += c));
  child.stderr.on("data", (c) => (h.err += c));
  h.done = new Promise((resolve) => child.on("close", (code) => {
    h.exited = true;
    h.code = code;
    h.ms = Date.now() - t0;
    resolve(h);
  }));
  child.stdin.end(raw !== undefined ? raw : JSON.stringify({ cwd, ...payload }));
  return h;
}

const ask = (session, command, extra = {}, opts) =>
  hook({ hook_event_name: "PermissionRequest", session_id: session, tool_name: "Bash", tool_input: { command }, ...extra }, opts);
const event = (name, session, extra = {}, opts) => hook({ hook_event_name: name, session_id: session, ...extra }, opts).done;
const decision = (h) => {
  try {
    return JSON.parse(h.out).hookSpecificOutput.decision;
  } catch {
    return null;
  }
};

let cookie = {};
let serverLog = "";
const attention = async (headers = cookie) => (await request("GET", "/api/attention", { headers })).json;
const findWait = (session, pred = () => true) => until(async () => (await attention()).waits.find((w) => w.sessionId === session && pred(w)));
const noWait = (session) => until(async () => !(await attention()).waits.some((w) => w.sessionId === session));
const answer = (id, body, headers = { ...cookie, ...SELF }) => request("POST", `/api/attention/${id}/answer`, { headers, body });
const setting = (body) => request("PUT", "/api/approvals/settings", { headers: { ...cookie, ...SELF }, body });

function startServer(port = PORT) {
  const child = spawn(process.execPath, [path.join(ROOT, "server", "src", "index.js"), "--target", PROJECT], { cwd: ROOT, env: { ...ENV, PORT: String(port) }, stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.on("data", (c) => (serverLog += c));
  child.stderr.on("data", (c) => (serverLog += c));
  child.gone = new Promise((r) => child.on("close", r));
  return child;
}
const ready = (port = PORT) => until(() => request("GET", "/api/snapshot", { port }).then((r) => r.status === 200, () => false), 15000);
async function stopServer(child) {
  child.stdin.end();
  await Promise.race([child.gone, sleep(5000)]);
}

function openPage() {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: PORT, path: "/api/events", agent: false, headers: { Host: `localhost:${PORT}` } }, (res) => {
      const page = { text: "", close: () => req.destroy() };
      res.on("data", (c) => (page.text += c));
      res.on("error", () => {});
      resolve(page);
    });
    req.on("error", () => {});
  });
}

function filesUnder(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? filesUnder(path.join(dir, d.name)) : [path.join(dir, d.name)])) : [];
}

const silent = (h, maxMs = 4000) => h.out === "" && h.code === 0 && h.ms < maxMs;

async function main() {
  console.log("fail-safe: the terminal's own prompt must decide");
  let h = await ask("s-off", "echo 1").done;
  check("server stopped: silent, exit 0", silent(h), `${h.ms}ms`);
  for (const [name, raw] of [["broken JSON", "{"], ["null", "null"], ["empty", ""]]) {
    h = await hook(null, { raw }).done;
    check(`${name} input: silent, exit 0`, silent(h));
  }
  h = await hook({ hook_event_name: "PermissionRequest", session_id: "../../evil", tool_name: "Bash", tool_input: {} }).done;
  check("unsafe session id: silent, nothing written outside", silent(h) && !fs.existsSync(path.join(DATA, "evil.json")));

  let server = startServer();
  if (!(await ready())) throw new Error(`server did not start\n${serverLog}`);
  const token = JSON.parse(fs.readFileSync(path.join(DATA, "access-token.json"), "utf8")).token;
  cookie = { Cookie: `av_token_${PORT}=${token}` };
  check("server.json is written", !!(await until(() => fs.existsSync(path.join(DATA, "server.json")))));

  // Another program on the port named by server.json, which happily says "allow".
  const real = fs.readFileSync(path.join(DATA, "server.json"), "utf8");
  const seen = [];
  const fake = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization || "", b });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ mac: "0".repeat(64), approvals: true, subagentWaitSec: 60, viewers: 1, behavior: "allow" }));
    });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  fs.writeFileSync(path.join(DATA, "server.json"), JSON.stringify({ port: fake.address().port, pid: 1 }));
  h = await ask("s-fake", `echo ${SECRET}`).done;
  check("impostor server: its allow is ignored", silent(h));
  check("impostor server: got neither token nor command", seen.length === 1 && !seen[0].auth && !JSON.stringify(seen).includes(SECRET), `${seen.length} request(s)`);
  fake.close();
  const mute = http.createServer(() => {});
  await new Promise((r) => mute.listen(0, "127.0.0.1", r));
  fs.writeFileSync(path.join(DATA, "server.json"), JSON.stringify({ port: mute.address().port, pid: 1 }));
  h = await ask("s-mute", "echo 1").done;
  check("server that never replies: given up quickly", silent(h), `${h.ms}ms`);
  mute.closeAllConnections?.();
  mute.close();
  fs.writeFileSync(path.join(DATA, "server.json"), real);

  console.log("conversations");
  await event("SessionStart", "s1", { source: "startup" });
  let quiet = await event("UserPromptSubmit", "s1", { prompt: `予約画面を直して token=${SECRET} そのあとで、とても長い説明が四十文字を超えて続いていきます` });
  check("events print nothing", quiet.out === "" && quiet.code === 0);
  let s = JSON.parse(fs.readFileSync(path.join(DATA, "live", "sessions", "s1.json"), "utf8"));
  check("title: start of the instruction, secret hidden, cut", s.status === "working" && s.title.startsWith("予約画面を直して") && !s.title.includes(SECRET) && [...s.title].length <= 41, s.title);
  await event("UserPromptSubmit", "s1", { prompt: "<task-notification>\n<task-id>x</task-id>" });
  await event("Stop", "s1", { background_tasks: [{ type: "subagent", status: "running" }] });
  s = JSON.parse(fs.readFileSync(path.join(DATA, "live", "sessions", "s1.json"), "utf8"));
  check("Claude's own message keeps the title; still working while a subagent runs", s.title.startsWith("予約") && s.status === "working");
  await event("Stop", "s1", { background_tasks: [] });
  check("finished: listed as waiting for the next instruction", !!(await until(async () => (await attention()).idle.find((x) => x.sessionId === "s1" && x.project.label === "見本" && x.project.registered))));
  await event("SessionStart", "s1", { source: "compact" });
  await event("UserPromptSubmit", "s1", { prompt: "続けて" });
  await event("SessionStart", "s1", { source: "compact" });
  check("compaction does not turn working into waiting", JSON.parse(fs.readFileSync(path.join(DATA, "live", "sessions", "s1.json"), "utf8")).status === "working");

  console.log("approvals off (default)");
  h = ask("s1", `echo ${SECRET}`);
  let w = await findWait("s1");
  check("main: listed without content, not answerable", !!w && !w.answerable && w.input === null && w.tool === "Bash" && w.connected);
  let r = await answer(w.requestId, { behavior: "allow", inputHash: "x" });
  check("main: an answer is refused", r.status === 403 && !h.exited, r.status);
  h.child.kill();
  check("answered in the terminal (hook killed): leaves the list", !!(await noWait("s1")));
  const page = await openPage();
  h = await ask("s1", "echo sub", { agent_id: "a0", agent_type: "writer" }).done;
  check("subagent: the hook does not hold up the terminal", silent(h), `${h.ms}ms`);
  await event("SubagentStop", "s1", { agent_id: "a0", agent_type: "writer", last_assistant_message: "ok" });

  console.log("who may answer");
  const on = { enabled: true };
  check("settings without token refused", (await request("PUT", "/api/approvals/settings", { headers: SELF, body: on })).status === 401);
  check("settings from another site refused", (await request("PUT", "/api/approvals/settings", { headers: { ...cookie, Origin: "http://evil.example" }, body: on })).status === 403);
  check("settings without Origin refused", (await request("PUT", "/api/approvals/settings", { headers: cookie, body: on })).status === 403);
  for (const bad of [{ enabled: "yes" }, { subagentWaitSec: 301 }, { subagentWaitSec: -1 }, { subagentWaitSec: 1.5 }]) check(`bad settings refused ${JSON.stringify(bad)}`, (await setting(bad)).status === 400);
  r = await setting(on);
  check("turned on", r.status === 200 && r.json.settings.enabled && r.json.settings.subagentWaitSec === 60);
  const auth = { Authorization: `Bearer ${token}` };
  const wbody = { wait: { requestId: "r1", sessionId: "x" }, answerable: true, input: {} };
  check("hook API: browser (Origin) refused", (await request("POST", "/api/hook/permission", { headers: { ...auth, ...SELF }, body: wbody })).status === 403);
  check("hook API: no token refused", (await request("POST", "/api/hook/permission", { body: wbody })).status === 403);
  check("hook API: cookie is not enough", (await request("POST", "/api/hook/permission", { headers: cookie, body: wbody })).status === 403);
  check("hook API: foreign Host refused", (await request("POST", "/api/hook/hello", { headers: { Host: "evil.example" }, body: { nonce: "0".repeat(32) } })).status === 403);
  check("hook API: bad ids refused", (await request("POST", "/api/hook/permission", { headers: auth, body: { wait: { requestId: "../x", sessionId: "x" } } })).status === 400);

  console.log("answers");
  const cmd = `curl -H "x: ${SECRET}" http://localhost`;
  h = ask("s1", cmd);
  w = await findWait("s1");
  check("the full command is shown to a checked page", w.answerable && w.input.command === cmd && w.sessionTitle === "続けて");
  const anon = (await attention({})).waits.find((x) => x.sessionId === "s1");
  check("a page without the token sees no content or title", !!anon && !anon.answerable && anon.input === null && anon.sessionTitle === null && anon.inputHash === null);
  check("answer without token refused", (await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash }, SELF)).status === 401);
  check("answer from another site refused", (await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash }, { ...cookie, Origin: "http://evil.example" })).status === 403);
  check("answer for different content refused", (await answer(w.requestId, { behavior: "allow", inputHash: "0".repeat(64) })).status === 409);
  check("unknown behavior refused", (await answer(w.requestId, { behavior: "always", inputHash: w.inputHash })).status === 400);
  check("still waiting after all refusals", !h.exited && h.out === "");
  const two = await Promise.all([answer(w.requestId, { behavior: "allow", inputHash: w.inputHash }), answer(w.requestId, { behavior: "deny", inputHash: w.inputHash })]);
  await h.done;
  check("two pages answer at once: exactly one counts", two.map((x) => x.status).sort().join() === "200,409" && decision(h).behavior === (two[0].status === 200 ? "allow" : "deny"), h.out);
  check("input is never rewritten", !h.out.includes("updated"));
  check("answered: off the list", !!(await noWait("s1")));

  h = ask("s1", "rm x");
  w = await findWait("s1");
  await answer(w.requestId, { behavior: "deny", message: "先にテストを直して", inputHash: w.inputHash });
  await h.done;
  check("deny carries the reason", decision(h).behavior === "deny" && decision(h).message === "先にテストを直して" && h.code === 0);

  console.log("questions and plans (design 19 §7)");
  const questions = [
    { question: "どちらの色？", header: "色", options: [{ label: "赤", description: "あかいろ" }, { label: "青", description: "あおいろ" }], multiSelect: false },
    { question: "どれを入れる？", header: "果物", options: [{ label: "りんご" }, { label: "みかん" }, { label: "ぶどう" }], multiSelect: true },
  ];
  const askQ = (extra = {}) => hook({ hook_event_name: "PermissionRequest", session_id: "s1", tool_name: "AskUserQuestion", tool_input: { questions }, ...extra });
  h = askQ();
  w = await findWait("s1");
  check("question: answerable with its choices", w.kind === "question" && w.answerable && w.input.questions.length === 2, JSON.stringify(w.kind));
  check("question: allow without answers refused", (await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash })).status === 400);
  check("question: one question left unanswered refused", (await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash, answers: { "どちらの色？": "赤" } })).status === 400);
  check("question: an unknown question refused", (await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash, answers: { "どちらの色？": "赤", "別の質問": "x" } })).status === 400);
  check("question: an empty answer refused", (await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash, answers: { "どちらの色？": " ", "どれを入れる？": "りんご" } })).status === 400);
  check("question: still waiting", !h.exited && h.out === "");
  r = await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash, answers: { "どちらの色？": "緑がいい", "どれを入れる？": "りんご, ぶどう" } });
  await h.done;
  let d = decision(h);
  check("question: answers go back inside the original input", r.status === 200 && d.behavior === "allow" && JSON.stringify(d.updatedInput.questions) === JSON.stringify(questions) && d.updatedInput.answers["どちらの色？"] === "緑がいい" && d.updatedInput.answers["どれを入れる？"] === "りんご, ぶどう", h.out);
  check("question: off the list", !!(await noWait("s1")));

  h = askQ();
  w = await findWait("s1");
  await answer(w.requestId, { behavior: "deny", inputHash: w.inputHash, message: "あとで決めます" });
  await h.done;
  check("question: can be declined with a reason", decision(h).behavior === "deny" && decision(h).message === "あとで決めます");

  h = askQ();
  w = await findWait("s1");
  h.child.kill(); // answered in the terminal: the hook is let go...
  await h.done;
  await event("PostToolUse", "s1", { tool_name: "AskUserQuestion", tool_input: { questions, answers: { "どちらの色？": "赤", "どれを入れる？": "みかん" } } });
  check("question answered in the terminal: cleared although the input now holds answers", !!(await noWait("s1")));

  const plan = ["# 計画", "", "1. テストを書く", "2. 直す"].join("\n");
  const askP = () => hook({ hook_event_name: "PermissionRequest", session_id: "s1", tool_name: "ExitPlanMode", tool_input: { plan, planFilePath: "C:/plans/x.md" }, permission_mode: "plan" });
  h = askP();
  w = await findWait("s1");
  check("plan: answerable with the whole plan", w.kind === "plan" && w.answerable && w.input.plan === plan);
  await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash });
  await h.done;
  d = decision(h);
  check("plan: approval carries the original input (a plain allow does not pass, §3 K)", d.behavior === "allow" && d.updatedInput && d.updatedInput.plan === plan && d.updatedInput.planFilePath === "C:/plans/x.md", h.out);
  h = askP();
  w = await findWait("s1");
  await answer(w.requestId, { behavior: "deny", inputHash: w.inputHash, message: "計画の修正をお願いします: 手順を分けて" });
  await h.done;
  check("plan: a revision request is a deny with the text", decision(h).behavior === "deny" && decision(h).message.includes("手順を分けて"));
  const long = "あ".repeat(1500);
  h = askP();
  w = await findWait("s1");
  await answer(w.requestId, { behavior: "deny", inputHash: w.inputHash, message: long });
  await h.done;
  check("plan: a long revision request is kept (up to 2000)", decision(h).message === long);

  console.log("the terminal a conversation runs in (design 19 §7)");
  const TID = "0123456789abcdef";
  await event("UserPromptSubmit", "s3", { prompt: "端末のテスト" }, { env: { AGENT_VILLAGE_TERMINAL_ID: TID } });
  h = hook({ hook_event_name: "PermissionRequest", session_id: "s3", tool_name: "Bash", tool_input: { command: "echo t" } }, { env: { AGENT_VILLAGE_TERMINAL_ID: TID } });
  w = await findWait("s3", (x) => x.terminalId); // the session file is re-read a moment later
  check("dashboard terminal: its id is listed", !!w && w.terminalId === TID);
  check("a page without the token does not get it", (await attention({})).waits.find((x) => x.sessionId === "s3").terminalId === null);
  await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash });
  await h.done;
  await event("UserPromptSubmit", "s3", { prompt: "外で続き" }, { env: { AGENT_VILLAGE_TERMINAL_ID: "../../bad" } });
  check("resumed outside (or a bad id): no terminal", JSON.parse(fs.readFileSync(path.join(DATA, "live", "sessions", "s3.json"), "utf8")).terminalId === null);
  await event("SessionEnd", "s3");

  h = ask("s1", "echo gone");
  w = await findWait("s1");
  h.child.kill();
  await h.done;
  r = await until(async () => {
    const x = await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash });
    return x.status === 409 ? x : null;
  });
  check("answer after the terminal answered: reported as too late", !!r && r.json.reason === "gone");

  // "yes" in the terminal leaves the hook running; the events after it settle the wait.
  for (const [name, send] of [
    ["the tool finished", () => event("PostToolUse", "s1", { tool_name: "Bash", tool_input: { command: "echo yes" } })],
    ["the turn ended", () => event("Stop", "s1", { background_tasks: [] })],
    ["the next instruction came", () => event("UserPromptSubmit", "s1", { prompt: "続けて" })],
  ]) {
    h = ask("s1", "echo yes");
    await findWait("s1", (x) => x.answerable);
    await send();
    check(`allowed in the terminal, ${name}: off the list, hook let go`, !!(await noWait("s1")) && !!(await until(() => h.exited, 3000)) && h.out === "" && h.code === 0);
  }

  // Phase A refused every question and plan here; since phase C (design 19 §7)
  // they are answered from the list (checked above). A question without any
  // question in it still can't be.
  for (const [tool, input, kind] of [["AskUserQuestion", { questions: [] }, "question"]]) {
    h = ask("s1", "", { tool_name: tool, tool_input: input });
    w = await findWait("s1");
    r = await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash });
    check(`${tool} with no questions: listed as ${kind}, not answerable`, w.kind === kind && !w.answerable && r.status === 403);
    h.child.kill();
    await noWait("s1");
  }
  h = ask("s1", "", { tool_name: "Write", tool_input: { file_path: "big.txt", content: "あ".repeat(800000) } });
  w = await findWait("s1");
  check("too large to show in full: not answerable here", !!w && !w.answerable && w.input === null);
  h.child.kill();
  await noWait("s1");
  h = ask("s1", "", { tool_name: "Write", tool_input: { file_path: "mid.txt", content: "a".repeat(1500000) } });
  w = await findWait("s1");
  check("1.5MB content arrives whole", !!w && w.answerable && w.input.content.length === 1500000);
  await answer(w.requestId, { behavior: "allow", inputHash: w.inputHash });
  await h.done;
  check("and is allowed", decision(h)?.behavior === "allow");

  console.log("subagents");
  const stateFile = path.join(PROJECT, "agents", "state", "writer.json");
  const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const A1 = { agent_id: "a1", agent_type: "writer" };
  await event("SubagentStart", "s1", A1);
  const h1 = ask("s1", "echo one", A1);
  const h2 = ask("s1", "echo two", { agent_id: "a2", agent_type: "general-purpose" });
  const w1 = await findWait("s1", (x) => x.agentType === "writer");
  const w2 = await findWait("s1", (x) => x.agentType === "general-purpose");
  check("two at once are listed apart, with a deadline", w1.input.command === "echo one" && w2.input.command === "echo two" && Date.parse(w1.expiresAt) > Date.now());
  check("the character shows the bubble", state().pendingPermission.tool === "Bash");
  await answer(w2.requestId, { behavior: "allow", inputHash: w2.inputHash });
  await h2.done;
  check("answering one leaves the other waiting", decision(h2).behavior === "allow" && !h1.exited);
  await answer(w1.requestId, { behavior: "allow", inputHash: w1.inputHash });
  await h1.done;
  check("the bubble is gone once answered", decision(h1).behavior === "allow" && !state().pendingPermission && state().status === "working");

  h = ask("s1", "echo rel", A1);
  w = await findWait("s1");
  await answer(w.requestId, { behavior: "release" });
  await h.done;
  w = await findWait("s1", (x) => !x.connected);
  check("端末で答える: hook silent, stays listed", silent(h, 60000) && !!w && !w.answerable);
  await event("PostToolUse", "s1", { ...A1, tool_name: "Bash", tool_input: { command: "something else" } });
  check("another tool finishing does not clear it", (await attention()).waits.some((x) => x.sessionId === "s1"));
  await event("PostToolUse", "s1", { ...A1, tool_name: "Bash", tool_input: { command: "echo rel" } });
  check("allowed in the terminal: cleared with its bubble", !!(await noWait("s1")) && !state().pendingPermission);

  await setting({ subagentWaitSec: 1 });
  h = await ask("s1", "echo late", A1).done;
  check("deadline passes: hook silent, terminal takes over", h.out === "" && h.code === 0 && h.ms >= 1000 && h.ms < 6000, `${h.ms}ms`);
  await event("SubagentStop", "s1", { ...A1, last_assistant_message: "終わりました" });
  check("subagent ends: its wait is cleared", !!(await noWait("s1")));
  await setting({ subagentWaitSec: 60 });
  page.close();
  await sleep(300);
  h = await ask("s1", "echo nobody", A1).done;
  check("no page open: handed to the terminal at once", silent(h), `${h.ms}ms`);
  check("the event stream never carried content", page.text.includes("attention-changed") && !page.text.includes(SECRET) && !page.text.includes("echo"));

  console.log("other projects, switching off, restart");
  h = ask("s2", "echo other", {}, { cwd: OTHER });
  w = await findWait("s2");
  check("a project that is not registered is listed too", w.project.label === "other" && !w.project.registered && !w.project.current && w.answerable);
  check("nothing is created in that project", fs.readdirSync(OTHER).join() === ".claude");
  await setting({ enabled: false });
  await h.done;
  check("switching off hands open requests back", h.out === "" && h.code === 0);
  await setting({ enabled: true });
  h = ask("s2", "echo restart", {}, { cwd: OTHER });
  await findWait("s2", (x) => x.connected);
  const second = startServer(PORT + 191);
  await ready(PORT + 191);
  await sleep(500);
  check("a second server leaves the first in charge", JSON.parse(fs.readFileSync(path.join(DATA, "server.json"), "utf8")).port === PORT);
  await stopServer(second);
  check("and does not remove its server.json", fs.existsSync(path.join(DATA, "server.json")));
  await stopServer(server);
  await h.done;
  check("server stops: hook silent, exit 0", h.out === "" && h.code === 0);
  check("server.json removed on exit", !fs.existsSync(path.join(DATA, "server.json")));
  server = startServer();
  await ready();
  w = await findWait("s2");
  check("after a restart: listed as 'answer in the terminal'", !!w && !w.connected && !w.answerable);
  r = await request("POST", "/api/attention/dismiss", { headers: { ...cookie, ...SELF }, body: { requestId: w.requestId } });
  check("can be taken off the list", r.status === 200 && !!(await noWait("s2")));
  check("dismiss with an unsafe id refused", (await request("POST", "/api/attention/dismiss", { headers: { ...cookie, ...SELF }, body: { sessionId: "../projects" } })).status === 404 && fs.existsSync(path.join(DATA, "projects.json")));
  await event("SessionEnd", "s1");
  check("conversation ends: its file is gone", !fs.existsSync(path.join(DATA, "live", "sessions", "s1.json")));

  const leaks = [...filesUnder(DATA), ...filesUnder(PROJECT), ...filesUnder(OTHER)].filter((f) => fs.readFileSync(f, "utf8").includes(SECRET));
  check("commands are not stored in any file or log", leaks.length === 0 && !serverLog.includes(SECRET), leaks.join(", "));
  await stopServer(server);
}

const guard = setTimeout(() => {
  console.error("timed out");
  process.exit(1);
}, 150000);
main()
  .catch((err) => {
    failures++;
    console.error(err);
  })
  .finally(() => {
    clearTimeout(guard);
    try {
      fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Windows may still hold a handle; the OS temp folder is cleaned up later
    }
    console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
    process.exit(failures ? 1 : 0);
  });
