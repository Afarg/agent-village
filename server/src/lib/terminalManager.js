// Embedded terminals — docs/design/17-dashboard-terminal.md §5-§6, §9-§10.
//
// Each terminal is a pseudo-terminal (node-pty) running either the user's own
// `claude` in interactive mode or a plain shell (PowerShell / the user's login
// shell), with the target project as its working directory. Terminals outlive
// browser tabs: output is kept in a ring buffer (last 2MB) and replayed when a
// page reconnects. They are only stopped explicitly, or when the server exits.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");

let pty = null;
let ptyLoadError = null;
try {
  pty = require("node-pty");
} catch (err) {
  ptyLoadError = err;
}

// node-pty 1.1.0 ships prebuilds/darwin-*/spawn-helper without the execute bit
// (mode 644 in the published tarball), so every spawn on macOS fails with
// "posix_spawnp failed". Restore it once at load (design 17 §10).
function ensureSpawnHelperExecutable() {
  if (!pty || process.platform === "win32") return;
  let root;
  try {
    root = path.dirname(require.resolve("node-pty/package.json"));
  } catch {
    return;
  }
  for (const dir of [path.join(root, "prebuilds", `${process.platform}-${process.arch}`), path.join(root, "build", "Release")]) {
    const helper = path.join(dir, "spawn-helper");
    try {
      const mode = fs.statSync(helper).mode;
      if ((mode & 0o111) !== 0o111) fs.chmodSync(helper, mode | 0o755);
    } catch {
      // not present in this layout, or not ours to change — spawn will report it
    }
  }
}
ensureSpawnHelperExecutable();

const IS_WIN = process.platform === "win32";
const MAX_LIVE = 8;
const BUFFER_LIMIT = 2 * 1024 * 1024;
const KINDS = ["claude", "shell"];

const terminals = new Map(); // id -> terminal
const seq = { claude: 0, shell: 0 };

// ---- environment (§6.2) ----------------------------------------------------
// Claude Code marks its own child processes (CLAUDECODE, CLAUDE_CODE_*); if the
// dashboard was itself started from inside Claude Code those markers would make
// the embedded `claude` think it is a sub-session (verified in §3: transcript
// saving got turned off).
function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_")) continue;
    env[k] = v;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

// ---- finding programs ---------------------------------------------------------
function onPath(names, env) {
  const dirs = String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const p = path.join(dir, name);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        // not here
      }
    }
  }
  return null;
}

let cachedClaude; // undefined = not looked up yet, null = not found
function findClaude(env) {
  if (cachedClaude !== undefined && cachedClaude !== null) return cachedClaude;
  if (IS_WIN) {
    cachedClaude = onPath(["claude.cmd", "claude.exe", "claude.bat"], env);
    return cachedClaude;
  }
  let found = onPath(["claude"], env);
  // macOS: a server started from a GUI (Finder, an app launcher) gets a short
  // PATH without the user's shell setup, so ask a login shell (§6.1).
  if (!found) {
    try {
      const sh = env.SHELL || "/bin/zsh";
      const out = execFileSync(sh, ["-l", "-c", "command -v claude"], { encoding: "utf8", timeout: 5000, env }).trim();
      if (out && out.startsWith("/")) found = out.split("\n").pop();
    } catch {
      // not found
    }
  }
  cachedClaude = found;
  return found;
}

function shellInfo(env) {
  if (IS_WIN) {
    const pwsh = onPath(["pwsh.exe"], env);
    return { file: pwsh || "powershell.exe", args: ["-NoLogo"], label: "PowerShell" };
  }
  const sh = env.SHELL || "/bin/zsh";
  return { file: sh, args: ["-l"], label: path.basename(sh) };
}

function shellLabel() {
  return shellInfo(childEnv()).label;
}

function launchSpec(kind, mode, env) {
  if (kind === "shell") return shellInfo(env);
  const claude = findClaude(env);
  if (!claude) return { error: "claude-missing" };
  const extra = mode === "continue" ? ["--continue"] : [];
  // claude.cmd is an npm shim and can't be spawned directly through ConPTY.
  if (IS_WIN) return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", "claude", ...extra], label: "claude" };
  return { file: claude, args: extra, label: "claude" };
}

// ---- lifecycle --------------------------------------------------------------
function publicInfo(t) {
  return {
    id: t.id,
    kind: t.kind,
    mode: t.mode,
    title: t.title,
    root: t.root,
    createdAt: t.createdAt,
    alive: !t.exited,
    exitCode: t.exitCode,
    clients: t.clients.size,
  };
}

function liveCount() {
  let n = 0;
  for (const t of terminals.values()) if (!t.exited && !t.removed) n++;
  return n;
}

function list(root, samePath) {
  return [...terminals.values()].filter((t) => !t.removed && samePath(t.root, root)).map(publicInfo);
}

function nextTitle(kind, label) {
  seq[kind]++;
  return kind === "claude" ? `会話 ${seq[kind]}` : `${label} ${seq[kind]}`;
}

function clamp(n, lo, hi, fallback) {
  const v = Number.parseInt(n, 10);
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

function broadcast(t, msg) {
  const data = JSON.stringify(msg);
  for (const ws of t.clients) {
    try {
      ws.send(data);
    } catch {
      // a dead socket is dropped by its own close handler
    }
  }
}

function create({ root, kind, mode, cols, rows }) {
  if (!pty) return { error: "pty-missing", message: `疑似ターミナルの部品（node-pty）を読み込めませんでした: ${ptyLoadError && ptyLoadError.message}` };
  if (!KINDS.includes(kind)) return { error: "bad-kind", message: "kind は claude か shell で指定してください" };
  if (liveCount() >= MAX_LIVE) return { error: "too-many", message: `同時に動かせるのは ${MAX_LIVE} 個までです。使っていないタブを閉じてください` };
  const env = childEnv();
  const id = crypto.randomBytes(8).toString("hex");
  // The hook records it, so the 操作待ち list can open this tab (design 19 §7).
  env.AGENT_VILLAGE_TERMINAL_ID = id;
  const spec = launchSpec(kind, mode === "continue" ? "continue" : "new", env);
  if (spec.error === "claude-missing") return { error: "claude-missing", message: "Claude Code（claude コマンド）が見つかりません。先に Claude Code をインストールしてログインしてください" };

  const c = clamp(cols, 20, 500, 120);
  const r = clamp(rows, 5, 200, 30);
  let proc;
  try {
    proc = pty.spawn(spec.file, spec.args, { name: "xterm-256color", cols: c, rows: r, cwd: root, env });
  } catch (err) {
    return { error: "spawn-failed", message: `起動できませんでした: ${err.message}` };
  }

  const t = {
    id,
    kind,
    mode: kind === "claude" ? (mode === "continue" ? "continue" : "new") : null,
    title: nextTitle(kind, spec.label),
    root,
    createdAt: new Date().toISOString(),
    proc,
    pid: proc.pid,
    chunks: [],
    size: 0,
    clients: new Set(),
    exited: false,
    exitCode: null,
    cols: c,
    rows: r,
  };
  proc.onData((d) => {
    t.chunks.push(d);
    t.size += d.length;
    while (t.size > BUFFER_LIMIT && t.chunks.length > 1) t.size -= t.chunks.shift().length;
    broadcast(t, { t: "out", d });
  });
  proc.onExit(({ exitCode }) => {
    t.exited = true;
    t.exitCode = exitCode;
    broadcast(t, { t: "exit", code: exitCode });
    if (t.onExitHook) t.onExitHook(t);
  });
  terminals.set(t.id, t);
  return { terminal: publicInfo(t) };
}

function get(id) {
  const t = terminals.get(id);
  return t && !t.removed ? t : null;
}

function rename(id, title) {
  const t = get(id);
  if (!t) return null;
  const clean = String(title || "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40);
  if (clean) t.title = clean;
  return publicInfo(t);
}

// §10: on Windows node-pty's kill() spawns a helper that fails with
// "AttachConsole failed", and cmd.exe -> node -> claude is a process tree, so
// the whole tree is stopped with taskkill instead (verified 2026-12-02: no
// error, no leftover processes). Elsewhere the pty child leads its own process
// group: SIGHUP the group, then SIGKILL if it lingers.
function killTree(t) {
  if (t.exited) return;
  if (IS_WIN) {
    execFile("taskkill", ["/PID", String(t.pid), "/T", "/F"], { windowsHide: true }, () => {});
    return;
  }
  const signal = (sig) => {
    try {
      process.kill(-t.pid, sig);
    } catch {
      try {
        process.kill(t.pid, sig);
      } catch {
        // already gone
      }
    }
  };
  signal("SIGHUP");
  setTimeout(() => {
    if (!t.exited) signal("SIGKILL");
  }, 3000).unref();
}

// Ask the program to quit the way a person would before forcing it (§10):
// claude saves its session on a normal exit (so "前回の続き" works) and an
// abrupt kill during startup makes it fall back to its classic renderer on the
// next launch. Ctrl+C twice exits claude; a shell gets Ctrl+C then `exit`.
const GRACE_MS = 4000;

function stopGracefully(t) {
  const write = (d) => {
    try {
      t.proc.write(d);
    } catch {
      // already closing
    }
  };
  if (t.kind === "claude") {
    write("\x03");
    setTimeout(() => write("\x03"), 400).unref();
    setTimeout(() => write("\x03"), 1200).unref();
  } else {
    write("\x03");
    setTimeout(() => write("exit\r"), 300).unref();
  }
  setTimeout(() => {
    if (!t.exited) killTree(t);
  }, GRACE_MS).unref();
}

// Stops the process. The entry disappears from the list and can no longer be
// attached to right away, even though the process may take a few seconds to
// finish (a page reloaded in that window must not show it again).
function remove(id) {
  const t = terminals.get(id);
  if (!t || t.removed) return false;
  t.removed = true;
  for (const ws of t.clients) {
    try {
      ws.close(4000, "closed");
    } catch {
      // ignore
    }
  }
  t.clients.clear();
  if (t.exited) terminals.delete(id);
  else {
    t.onExitHook = () => terminals.delete(id);
    stopGracefully(t);
  }
  return true;
}

// Synchronous, for process exit: nothing async runs after "exit".
function killAllSync() {
  for (const t of terminals.values()) {
    if (t.exited) continue;
    try {
      if (IS_WIN) execFileSync("taskkill", ["/PID", String(t.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      else process.kill(-t.pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

// ---- WebSocket attachment (§5) -----------------------------------------------
const MAX_INPUT = 1024 * 1024;

function attach(t, ws) {
  t.clients.add(ws);
  ws.send(JSON.stringify({ t: "replay", d: t.chunks.join("") }));
  ws.send(JSON.stringify({ t: "info", terminal: publicInfo(t) }));
  if (t.exited) ws.send(JSON.stringify({ t: "exit", code: t.exitCode }));

  ws.on("message", (raw) => {
    if (raw.length > MAX_INPUT) return;
    let msg;
    try {
      msg = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || t.exited) return;
    if (msg.t === "in" && typeof msg.d === "string") {
      t.proc.write(msg.d);
    } else if (msg.t === "resize") {
      const c = clamp(msg.cols, 20, 500, t.cols);
      const r = clamp(msg.rows, 5, 200, t.rows);
      if (c !== t.cols || r !== t.rows) {
        t.cols = c;
        t.rows = r;
        try {
          t.proc.resize(c, r);
        } catch {
          // the process may be exiting
        }
      }
    }
  });
  ws.on("close", () => t.clients.delete(ws));
  ws.on("error", () => t.clients.delete(ws));
}

module.exports = {
  available: () => !!pty,
  loadError: () => (ptyLoadError ? ptyLoadError.message : null),
  platform: process.platform,
  shellLabel,
  list,
  create,
  get,
  rename,
  remove,
  attach,
  killAllSync,
  MAX_LIVE,
};
