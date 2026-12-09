#!/usr/bin/env node
// Automated checks for the embedded terminal — docs/design/17-dashboard-terminal.md §11.
//
//   node server/scripts/terminal-check.js            # security + shell checks
//   node server/scripts/terminal-check.js --claude   # also start `claude` once
//
// Starts its own server on a spare port with throw-away token/settings/registry
// files, so the real ones are never touched. Runs on Windows and macOS (the
// macOS run is meant for CI, since there is no Mac to test on by hand).
const path = require("path");
const os = require("os");
const fs = require("fs");
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const WebSocket = require("ws");

const ROOT = path.resolve(__dirname, "..", "..");
const PORT = 4300 + Math.floor(Math.random() * 500);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "av-term-"));
const WITH_CLAUDE = process.argv.includes("--claude");
const BASE = `http://localhost:${PORT}`;

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "  NG "} ${name}${detail ? ` — ${detail}` : ""}`);
}

function request(method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host: "127.0.0.1", port: PORT, method, path: urlPath, headers: { Host: `localhost:${PORT}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}), ...headers } },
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
          resolve({ status: res.statusCode, headers: res.headers, json, text });
        });
      },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

// The server sends the replay the moment a page connects, so it can arrive in
// the same packet as the handshake — before code after `await wsOpen()` runs.
// onMessage is therefore attached here, before the connection opens.
function wsOpen(id, headers, onMessage = () => {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/terminal?id=${id}`, { headers });
    ws.on("message", (raw) => onMessage(JSON.parse(raw.toString())));
    ws.on("open", () => resolve({ ok: true, ws }));
    ws.on("unexpected-response", (_req, res) => resolve({ ok: false, status: res.statusCode }));
    ws.on("error", () => resolve({ ok: false, status: "error" }));
  });
}

function waitFor(fn, ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (fn()) return resolve(true);
      if (Date.now() - t0 > ms) return resolve(false);
      setTimeout(tick, 100);
    };
    tick();
  });
}

function pidAlive(pid) {
  try {
    if (process.platform === "win32") return execFileSync("tasklist", ["/FI", `PID eq ${pid}`], { encoding: "utf8" }).includes(String(pid));
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function descendants(rootPid) {
  let rows = [];
  try {
    if (process.platform === "win32") {
      const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"], { encoding: "utf8" });
      rows = out.trim().split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number));
    } else {
      const out = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
      rows = out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
    }
  } catch {
    return [];
  }
  const found = [];
  let frontier = [rootPid];
  while (frontier.length) {
    const next = rows.filter(([, ppid]) => frontier.includes(ppid)).map(([pid]) => pid).filter((p) => !found.includes(p));
    found.push(...next);
    frontier = next;
  }
  return found;
}

async function main() {
  const tokenFile = path.join(TMP, "token.json");
  const env = {
    ...process.env,
    PORT: String(PORT),
    AGENT_VILLAGE_TOKEN_FILE: tokenFile,
    AGENT_VILLAGE_TERMINAL_SETTINGS_FILE: path.join(TMP, "terminal.json"),
    AGENT_VILLAGE_REGISTRY_FILE: path.join(TMP, "projects.json"),
    AGENT_VILLAGE_AUTO_OPEN: "0",
    AGENT_VILLAGE_EXIT_ON_STDIN_END: "1",
  };
  const server = spawn(process.execPath, [path.join(ROOT, "server", "src", "index.js")], { env, stdio: ["pipe", "pipe", "pipe"] });
  let log = "";
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
  const up = await waitFor(() => log.includes("listening"), 15000);
  if (!up) throw new Error(`server did not start:\n${log}`);
  const token = JSON.parse(fs.readFileSync(tokenFile, "utf8")).token;
  const cookie = `av_token_${PORT}=${token}`;
  const good = { Cookie: cookie, Origin: BASE };

  console.log("[token bootstrap]");
  const boot = await request("GET", `/?token=${token}&debug`);
  check("?token= sets an HttpOnly SameSite=Strict cookie", /HttpOnly/.test(boot.headers["set-cookie"] || "") && /SameSite=Strict/.test(boot.headers["set-cookie"] || ""));
  check("and redirects without the token", boot.status === 302 && boot.headers.location === "/?debug", boot.headers.location);
  const badBoot = await request("GET", "/?token=wrong");
  check("a wrong token sets no cookie", !badBoot.headers["set-cookie"]);

  console.log("[host / origin / token refusals]");
  const evilHost = await request("GET", "/api/snapshot", { headers: { Host: `evil.example:${PORT}` } });
  check("foreign Host header is refused everywhere (DNS rebinding)", evilHost.status === 403, String(evilHost.status));
  const status0 = await request("GET", "/api/terminal/status");
  check("status without a token reports no-token", status0.json && status0.json.access === "no-token");
  check("terminal is OFF by default", status0.json && status0.json.enabled === false);
  const enableNoTok = await request("PUT", "/api/terminal/settings", { headers: { Origin: BASE }, body: { enabled: true } });
  check("enabling without a token is refused", enableNoTok.status === 401, String(enableNoTok.status));
  const enableEvil = await request("PUT", "/api/terminal/settings", { headers: { Cookie: cookie, Origin: "http://evil.example" }, body: { enabled: true } });
  check("enabling from another Origin is refused", enableEvil.status === 403, String(enableEvil.status));
  const createOff = await request("POST", "/api/terminals", { headers: good, body: { kind: "shell" } });
  check("creating while OFF is refused", createOff.status === 403 && createOff.json.reason === "disabled");
  const enable = await request("PUT", "/api/terminal/settings", { headers: good, body: { enabled: true } });
  check("enabling with token + Origin works", enable.status === 200 && enable.json.enabled === true);
  const createNoOrigin = await request("POST", "/api/terminals", { headers: { Cookie: cookie }, body: { kind: "shell" } });
  check("creating without Origin is refused", createNoOrigin.status === 403, String(createNoOrigin.status));
  const createBadKind = await request("POST", "/api/terminals", { headers: good, body: { kind: "rm -rf" } });
  check("unknown kind is refused", createBadKind.status === 400);

  console.log("[shell terminal]");
  const created = await request("POST", "/api/terminals", { headers: good, body: { kind: "shell", cols: 100, rows: 30 } });
  check("shell starts", created.status === 200 && created.json.terminal && created.json.terminal.alive, created.text.slice(0, 200));
  const id = created.json.terminal.id;

  const noTok = await wsOpen(id, { Origin: BASE });
  check("WebSocket without token is refused", !noTok.ok, String(noTok.status));
  const evil = await wsOpen(id, { Cookie: cookie, Origin: "http://evil.example" });
  check("WebSocket from another Origin is refused", !evil.ok, String(evil.status));
  const noOrigin = await wsOpen(id, { Cookie: cookie });
  check("WebSocket without Origin is refused", !noOrigin.ok, String(noOrigin.status));
  const unknown = await wsOpen("0000", good);
  check("WebSocket to an unknown id is refused", !unknown.ok, String(unknown.status));

  let out = "";
  let gotReplay = false;
  const conn = await wsOpen(id, good, (m) => {
    if (m.t === "replay") gotReplay = true;
    if (m.t === "out" || m.t === "replay") out += m.d;
  });
  check("WebSocket with token + Origin connects", conn.ok);
  await waitFor(() => gotReplay, 3000);
  check("replay arrives first", gotReplay);
  await waitFor(() => out.length > 0, 8000); // prompt
  const marker = `AV_${Date.now()}`;
  conn.ws.send(JSON.stringify({ t: "resize", cols: 90, rows: 25 }));
  conn.ws.send(JSON.stringify({ t: "in", d: `echo ${marker}\r` }));
  // Look for the command's output on a line of its own. Counting two occurrences
  // (typed + output) breaks when a long prompt makes the shell wrap the typed line
  // (seen on macOS CI: "echo A \rV_...").
  // Escape sequences (colors, cursor) are removed first: PowerShell puts one before the output line.
  const plain = () => out.replace(/\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g, "");
  const echoed = await waitFor(() => new RegExp(`\\n${marker}\\r?\\n`).test(plain()), 10000);
  check("typed command runs and its output streams back", echoed, echoed ? "" : `output so far (${out.length} chars): ${JSON.stringify(out.slice(-600))}`);

  // design 19 §7: the hook reads this to tie a conversation to its tab.
  const envVar = process.platform === "win32" ? "$env:AGENT_VILLAGE_TERMINAL_ID" : "$AGENT_VILLAGE_TERMINAL_ID";
  conn.ws.send(JSON.stringify({ t: "in", d: `echo "TID:${envVar}"\r` }));
  const hasId = await waitFor(() => new RegExp(`\nTID:${id}\r?\n`).test(plain()), 10000);
  check("the terminal knows its own id (AGENT_VILLAGE_TERMINAL_ID)", hasId, hasId ? "" : JSON.stringify(plain().slice(-300)));

  let replay2 = "";
  const second = await wsOpen(id, good, (m) => {
    if (m.t === "replay") replay2 = m.d;
  });
  await waitFor(() => replay2.length > 0, 3000);
  check("a second page gets the earlier output replayed", replay2.includes(marker));
  second.ws.close();

  const listed = await request("GET", "/api/terminals", { headers: good });
  check("listed for this project", listed.json.terminals.some((t) => t.id === id));
  const renamed = await request("PATCH", `/api/terminals/${id}`, { headers: good, body: { title: "テスト用" } });
  check("rename works", renamed.json && renamed.json.terminal.title === "テスト用");

  console.log("[claude]");
  if (WITH_CLAUDE) {
    const c = await request("POST", "/api/terminals", { headers: good, body: { kind: "claude", cols: 100, rows: 30 } });
    check("claude starts", c.status === 200, c.text.slice(0, 200));
    if (c.status === 200) {
      let cout = "";
      const cw = await wsOpen(c.json.terminal.id, good, (m) => {
        if (m.t === "out" || m.t === "replay") cout += m.d;
      });
      const shown = await waitFor(() => /Claude Code/.test(cout), 20000);
      check("claude's interactive screen is shown", shown);
      check("no inherited child-session warning", !/CLAUDE_CODE_CHILD_SESSION/.test(cout));
      cw.ws.close();
      await request("DELETE", `/api/terminals/${c.json.terminal.id}`, { headers: good });
    }
  } else {
    console.log("  (skipped; pass --claude)");
  }

  console.log("[stopping]");
  const statusBefore = listed.json.terminals.find((t) => t.id === id);
  check("status entry is alive before stop", statusBefore && statusBefore.alive);
  let closed = false;
  conn.ws.on("close", () => (closed = true));
  const del = await request("DELETE", `/api/terminals/${id}`, { headers: good });
  check("DELETE stops it", del.status === 200);
  check("its WebSocket is closed", await waitFor(() => closed, 5000));
  await new Promise((r) => setTimeout(r, 1500));
  const listedAfter = await request("GET", "/api/terminals", { headers: good });
  check("removed from the list", !listedAfter.json.terminals.some((t) => t.id === id));

  // Server exit must take its terminals with it (§6.3). The pid is deliberately
  // not exposed over the API, so look the server's descendants up in the OS.
  const keep = await request("POST", "/api/terminals", { headers: good, body: { kind: "shell" } });
  check("a terminal is running before the server stops", keep.status === 200);
  await new Promise((r) => setTimeout(r, 1500));
  const kids = descendants(server.pid);
  check("its processes are visible as the server's descendants", kids.length > 0, `${kids.length} process(es)`);
  server.stdin.end(); // AGENT_VILLAGE_EXIT_ON_STDIN_END: a clean exit on every OS (Windows has no SIGTERM)
  const exited = await waitFor(() => server.exitCode !== null || server.signalCode !== null, 10000);
  check("server stops", exited);
  await new Promise((r) => setTimeout(r, 1500));
  const left = kids.filter(pidAlive);
  check("no terminal process is left behind", left.length === 0, left.join(","));

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
