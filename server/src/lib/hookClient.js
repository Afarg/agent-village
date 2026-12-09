// The hook's side of the approval channel (docs/design/19 §5.5). Every failure
// resolves to null: the hook then stays silent and the terminal's own prompt is
// used as if Agent Village were not there.
const crypto = require("crypto");
const http = require("http");
const { readJson, serverFile } = require("./liveStore");

const HELLO_TIMEOUT_MS = 500;
const MAX_REPLY_BYTES = 64 * 1024;

function helloMac(token, port, nonce) {
  return crypto.createHmac("sha256", token).update(`agent-village-hello:${port}:${nonce}`).digest("hex");
}

function post(port, urlPath, body, { headers = {}, timeoutMs }) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body));
    let timer = null;
    const done = (v) => {
      clearTimeout(timer);
      resolve(v);
    };
    const req = http.request(
      { host: "127.0.0.1", port, method: "POST", path: urlPath, agent: false, headers: { "Content-Type": "application/json", "Content-Length": data.length, ...headers } },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > MAX_REPLY_BYTES) req.destroy();
          else chunks.push(c);
        });
        res.on("end", () => {
          try {
            done(res.statusCode === 200 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null);
          } catch {
            done(null);
          }
        });
        res.on("error", () => done(null));
        res.on("close", () => done(null));
      }
    );
    req.on("error", () => done(null));
    timer = setTimeout(() => {
      req.destroy();
      done(null);
    }, timeoutMs);
    req.end(data);
  });
}

// Proves that whoever listens on `port` knows the token before anything is sent
// to it: a stale server.json may point at some other program's port.
async function hello(port, token) {
  if (!token || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const nonce = crypto.randomBytes(16).toString("hex");
  const r = await post(port, "/api/hook/hello", { nonce }, { timeoutMs: HELLO_TIMEOUT_MS });
  if (!r || typeof r.mac !== "string") return null;
  const a = Buffer.from(r.mac);
  const b = Buffer.from(helloMac(token, port, nonce));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { ...r, port } : null;
}

async function findServer(token) {
  const info = readJson(serverFile());
  return info ? hello(info.port, token) : null;
}

function requestDecision(server, token, body, timeoutMs) {
  return post(server.port, "/api/hook/permission", body, { headers: { Authorization: `Bearer ${token}` }, timeoutMs });
}

module.exports = { hello, helloMac, findServer, requestDecision };
