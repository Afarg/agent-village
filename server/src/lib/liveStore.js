// Live sessions and permission waits of every project on this PC
// (docs/design/19-multi-project-and-approval.md §5.1). Written by the hook,
// read by the server. One file per wait, so hooks running at the same time
// never write to the same file. Commands and file contents are never stored.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { maskString } = require("./secretMask");

const INSTALL_ROOT = path.resolve(__dirname, "..", "..", "..");
const TITLE_MAX = 40;
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

// AGENT_VILLAGE_DATA_DIR exists for tests, so they never touch the real files.
const dataDir = () => process.env.AGENT_VILLAGE_DATA_DIR || path.join(INSTALL_ROOT, ".agent-village");
const liveDir = () => path.join(dataDir(), "live");
const dirOf = (kind) => path.join(liveDir(), kind);
const tokenFile = () => process.env.AGENT_VILLAGE_TOKEN_FILE || path.join(dataDir(), "access-token.json");
const serverFile = () => path.join(dataDir(), "server.json");

const validId = (id) => typeof id === "string" && ID_RE.test(id);

function fileOf(kind, id) {
  if (!validId(id)) throw new Error(`invalid ${kind} id`);
  return path.join(dirOf(kind), `${id}.json`);
}

function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

// Windows refuses to replace or delete a file while another process has it open
// (the server reads these as the hooks write them). That lasts a moment: retry.
function retryBusy(fn) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (err) {
      if (i >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj), { encoding: "utf8", mode: 0o600 });
  try {
    retryBusy(() => fs.renameSync(tmp, file));
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function list(kind) {
  let names;
  try {
    names = fs.readdirSync(dirOf(kind));
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".json") && validId(n.slice(0, -5)))
    .map((n) => readJson(path.join(dirOf(kind), n)))
    .filter(Boolean);
}

function remove(kind, id) {
  if (validId(id)) retryBusy(() => fs.rmSync(fileOf(kind, id), { force: true }));
}

const exists = (kind, id) => validId(id) && fs.existsSync(fileOf(kind, id));
const readSession = (id) => (validId(id) ? readJson(fileOf("sessions", id)) : null);
const writeSession = (s) => writeJson(fileOf("sessions", s.sessionId), s);
const writeWait = (w) => writeJson(fileOf("waits", w.requestId), w);

// Waits of one session that belong to the given agent (null = the main
// conversation), or all of them when `agentId` is undefined.
function clearWaits(sessionId, agentId, match = () => true) {
  const gone = list("waits").filter((w) => w.sessionId === sessionId && (agentId === undefined || (w.agentId || null) === agentId) && match(w));
  for (const w of gone) remove("waits", w.requestId);
  return gone;
}

// The session's name in the list: the start of the latest instruction, with
// secret-looking parts hidden. Claude Code also submits its own messages
// (<task-notification> when a subagent finishes); those are not a name.
function titleFromPrompt(prompt) {
  const text = String(prompt || "").trim();
  if (!text || /^<[a-z][\w-]*>/i.test(text)) return null;
  const chars = [...maskString(text.slice(0, 2000)).replace(/\s+/g, " ")];
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX).join("")}…` : chars.join("");
}

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

// Ties an answer to exactly what was shown, and a PostToolUse to its wait. Keyed
// with the access token so the stored value can't be used to guess a short command.
function inputHash(tool, input, key) {
  return crypto.createHmac("sha256", String(key || "")).update(`${tool}\n${stable(input)}`).digest("hex");
}

function readToken() {
  const raw = readJson(tokenFile());
  return raw && typeof raw.token === "string" && /^[0-9a-f]{64}$/.test(raw.token) ? raw.token : "";
}

module.exports = {
  dataDir,
  liveDir,
  tokenFile,
  serverFile,
  validId,
  readJson,
  writeJson,
  list,
  remove,
  exists,
  readSession,
  writeSession,
  retryBusy,
  writeWait,
  clearWaits,
  titleFromPrompt,
  inputHash,
  readToken,
};
