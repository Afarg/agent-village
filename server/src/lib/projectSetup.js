// What the setup guide needs to tell a new project from one already in use,
// and which .gitignore lines are still missing (docs/design/21 §8.5).
// Reads only: nothing here writes to the project.
const fs = require("fs");
const path = require("path");
const villageSettings = require("./villageSettings");

// The nearest folder holding .git (a folder, or a file for worktrees), up to the drive root.
function findGitRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function readLines(file) {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

// "agents/state/*.json" or "agents/" also keep agents/state/ out of git.
const covers = (line, want) => line === want || line.startsWith(`${want}/`) || want.startsWith(`${line}/`);
const norm = (p) => p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");

// Folders the dashboard writes into the project that change all the time or
// are one person's history. agents/config/ (rooms, assignments) and
// assets/custom/ (looks) are meant to be shared, so they are not listed.
function ignoreTargets(root) {
  const out = [
    { line: "agents/state/", what: "エージェントの今の状態（作業のたびに変わる）" },
    { line: "agents/logs/", what: "報告の履歴" },
  ];
  const settings = villageSettings.readSettings(root);
  const ml = path.resolve(root, settings.machineLog.dir);
  const rel = path.relative(root, ml);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) out.push({ line: `${norm(rel)}/`, what: "機械用ログ" });
  return out;
}

function status(root) {
  root = path.resolve(root);
  let agentCount = 0;
  try {
    agentCount = fs.readdirSync(path.join(root, ".claude", "agents")).filter((f) => f.toLowerCase().endsWith(".md")).length;
  } catch {
    // no agents folder
  }
  const gitRoot = findGitRoot(root);
  const targets = ignoreTargets(root);
  let gitignore = null;
  if (gitRoot) {
    // Lines in the project's own .gitignore are relative to the project; lines
    // in the repository's top .gitignore are relative to the repository.
    const own = readLines(path.join(root, ".gitignore")).map(norm);
    const prefix = norm(path.relative(gitRoot, root));
    const top = gitRoot === root ? [] : readLines(path.join(gitRoot, ".gitignore")).map(norm);
    gitignore = targets.map((t) => {
      const want = norm(t.line);
      const done = own.some((l) => covers(l, want)) || (prefix && top.some((l) => covers(l, `${prefix}/${want}`)));
      return { ...t, done: !!done };
    });
  }
  return {
    agentCount,
    hasClaudeMd: fs.existsSync(path.join(root, "CLAUDE.md")),
    git: !!gitRoot,
    gitignoreFile: gitRoot ? (gitRoot === root ? ".gitignore" : ".gitignore（このプロジェクトのフォルダ）") : null,
    gitignore,
    // §8.5: no agent definitions yet = most likely a new project.
    suggested: agentCount === 0 ? "new" : "existing",
  };
}

module.exports = { status, findGitRoot };
