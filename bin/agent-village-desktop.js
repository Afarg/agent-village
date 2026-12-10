#!/usr/bin/env node
// Desktop-icon launcher (docs/design/20-windows-packaging.md §4, items 4 and 6).
// Started by agent-village-desktop.vbs so no console window appears.
//   - If this install's server is already running, just open its page.
//   - Otherwise start the server in the background; it opens the page itself.
// Usage: agent-village-desktop.js [--target <project folder>]
const fs = require("fs");
const path = require("path");
const { spawn, exec } = require("child_process");
const live = require("../server/src/lib/liveStore");
const { hello } = require("../server/src/lib/hookClient");

const INSTALL_ROOT = path.resolve(__dirname, "..");
const argIdx = process.argv.indexOf("--target");
const target = path.resolve(argIdx !== -1 && process.argv[argIdx + 1] ? process.argv[argIdx + 1] : INSTALL_ROOT);

function openPage(port, token) {
  const url = `http://localhost:${port}/${token ? `?token=${token}` : ""}`;
  if (process.env.AGENT_VILLAGE_AUTO_OPEN === "0") return console.log(url); // tests: don't open a browser
  const cmd = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd);
}

async function main() {
  const cur = live.readJson(live.serverFile());
  const token = live.readToken();
  if (cur && Number.isInteger(cur.port) && token && (await hello(cur.port, token))) {
    openPage(cur.port, token);
    return;
  }
  fs.mkdirSync(live.dataDir(), { recursive: true });
  const log = fs.openSync(path.join(live.dataDir(), "desktop-launch.log"), "a");
  const child = spawn(process.execPath, [path.join(__dirname, "agent-village.js"), "--target", target], {
    cwd: target,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, AGENT_VILLAGE_AUTO_OPEN: process.env.AGENT_VILLAGE_AUTO_OPEN || "1" },
  });
  child.unref();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
