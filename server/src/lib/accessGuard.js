// Access checks for the embedded terminal — docs/design/17-dashboard-terminal.md §8.
//
// The dashboard only listens on loopback, so the threats are (a) a malicious web
// page in the user's own browser talking to 127.0.0.1 behind their back
// (cross-site requests, WebSocket hijacking, DNS rebinding) and (b) other local
// programs guessing the port. The defenses:
//   - Host header allow-list (DNS rebinding)        -> hostGuard()
//   - Origin must be this dashboard                 -> originAllowed()
//   - a random token, delivered once via ?token= and kept in an HttpOnly,
//     SameSite=Strict cookie                        -> tokenFromRequest()/hasValidToken()
// No Claude credentials are involved anywhere: the terminal runs the user's own
// `claude`, which uses its own login (§8.4).
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isLoopbackBind(host) {
  return LOOPBACK_HOSTS.has(String(host));
}

// The token is persisted next to the project registry (.agent-village/, git-ignored)
// so a restart doesn't force the user to reopen the tokenized URL every time; the
// cookie lives 30 days. Anyone who can read this file can already run programs
// as the user, so storing it there adds no new exposure.
function loadOrCreateToken(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw && typeof raw.token === "string" && /^[0-9a-f]{64}$/.test(raw.token)) return raw.token;
  } catch {
    // missing or corrupt: make a new one
  }
  const token = crypto.randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ token, createdAt: new Date().toISOString() }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  } catch (err) {
    console.warn(`[access] could not persist the access token (${err.message}); it will change on every restart`);
  }
  return token;
}

function createGuard({ port, bindHost, tokenFile }) {
  const token = loadOrCreateToken(tokenFile);
  const cookieName = `av_token_${port}`; // cookies ignore ports; keep instances on different ports apart
  const loopback = isLoopbackBind(bindHost);
  const allowedHosts = new Set(["localhost", "127.0.0.1", "[::1]"].map((h) => `${h}:${port}`));

  function hostAllowed(req) {
    const host = String(req.headers.host || "").toLowerCase();
    return allowedHosts.has(host);
  }

  // Browsers always send Origin on WebSocket handshakes and on cross-site
  // fetches; `requireOrigin` is set for those paths so a missing header is a
  // refusal rather than a pass.
  function originAllowed(req, requireOrigin) {
    const origin = req.headers.origin;
    if (!origin) return !requireOrigin;
    try {
      const u = new URL(origin);
      return (u.protocol === "http:" && allowedHosts.has(u.host.toLowerCase()));
    } catch {
      return false;
    }
  }

  function tokenFromRequest(req) {
    const header = String(req.headers.cookie || "");
    for (const part of header.split(";")) {
      const i = part.indexOf("=");
      if (i === -1) continue;
      if (part.slice(0, i).trim() === cookieName) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return "";
  }

  function hasValidToken(req) {
    const given = Buffer.from(tokenFromRequest(req));
    const expected = Buffer.from(token);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  // Applied to every request while bound to loopback. With HOST=0.0.0.0 the user
  // explicitly opened the dashboard to the LAN, where other host names are
  // legitimate; the terminal is force-disabled in that mode instead (§8.1).
  function hostGuard(req, res, next) {
    if (!loopback || hostAllowed(req)) return next();
    res.status(403).type("text/plain; charset=utf-8").send("このアドレスからは開けません。http://localhost:" + port + " を使ってください。");
  }

  // GET /?token=... -> store the cookie and drop the token from the address bar.
  function tokenBootstrap(req, res, next) {
    if (req.method !== "GET" || typeof req.query.token !== "string") return next();
    const given = Buffer.from(req.query.token);
    const expected = Buffer.from(token);
    if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) {
      res.setHeader("Set-Cookie", `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 24 * 3600}`);
    }
    // Keep the other parameters exactly as written (e.g. a bare `?debug`).
    const raw = String(req.originalUrl || "").split("?")[1] || "";
    const qs = raw.split("&").filter((p) => p && !/^token(=|$)/.test(p)).join("&");
    res.redirect(302, req.path + (qs ? `?${qs}` : ""));
  }

  // For the terminal REST API and the WebSocket upgrade: every check at once.
  // Returns null when allowed, else { status, reason, message }.
  function checkTerminalAccess(req, { requireOrigin }) {
    if (!loopback) return { status: 403, reason: "not-loopback", message: "LAN に公開して起動しているため、ターミナルは使えません（HOST を 127.0.0.1 にしてください）" };
    if (!hostAllowed(req)) return { status: 403, reason: "bad-host", message: "このアドレスからは使えません" };
    if (!originAllowed(req, requireOrigin)) return { status: 403, reason: "bad-origin", message: "このダッシュボードの画面からのみ使えます" };
    if (!hasValidToken(req)) return { status: 401, reason: "no-token", message: "起動時に表示された URL（?token= 付き）から開き直してください" };
    return null;
  }

  // For the hook endpoints (docs/design/19 §5.5): a local program that can read
  // the token file. Browsers always send Origin on POST, so they never qualify.
  function hookAllowed(req, { requireToken }) {
    if (!loopback || !hostAllowed(req) || req.headers.origin) return false;
    if (!requireToken) return true;
    const given = Buffer.from(String(req.headers.authorization || ""));
    const expected = Buffer.from(`Bearer ${token}`);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  return {
    hookAllowed,
    token,
    loopback,
    cookieName,
    hostGuard,
    tokenBootstrap,
    hasValidToken,
    originAllowed,
    checkTerminalAccess,
    urlWithToken: (base) => `${base}/?token=${token}`,
  };
}

module.exports = { createGuard, isLoopbackBind };
