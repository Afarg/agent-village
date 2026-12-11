// Standard agents and skills bundled with the app (design 21 §9.1):
// starter/<lang>/agents/<name>.md and starter/<lang>/skills/<name>/.
// Installed into a project's .claude/agents and .claude/skills. Nothing that
// exists is ever overwritten: a name already there is skipped and reported.
const fs = require("fs");
const path = require("path");
const { readAgentDef } = require("./agentDefs");

const ROOT = path.join(__dirname, "..", "..", "..", "starter");
const LANGS = ["ja", "en"];
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// The opening of a description: its first sentence ("。", or ". " before a
// capital), with a very short label sentence ("Planner.") joined to the next.
function firstSentence(text) {
  const parts = String(text || "").split(/(?<=。)|(?<=\.)\s+(?=[A-Z])/);
  let out = parts[0] || "";
  if (out.length < 24 && parts[1]) out = `${out} ${parts[1]}`;
  return out.length > 160 ? `${out.slice(0, 159)}…` : out;
}

function bundled(lang) {
  if (!LANGS.includes(lang)) throw new Error(`言語は ${LANGS.join(" / ")} のどれかです`);
  const aDir = path.join(ROOT, lang, "agents");
  const sDir = path.join(ROOT, lang, "skills");
  const agents = fs.existsSync(aDir)
    ? fs.readdirSync(aDir).filter((f) => f.endsWith(".md")).map((f) => {
        const def = readAgentDef(path.join(aDir, f));
        return { name: path.basename(f, ".md"), summary: firstSentence(def && def.description), model: (def && def.model) || null, room: (def && def.room) || null, look: (def && def.look) || null };
      })
    : [];
  const skills = fs.existsSync(sDir)
    ? fs.readdirSync(sDir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(sDir, e.name, "SKILL.md"))).map((e) => {
        const text = fs.readFileSync(path.join(sDir, e.name, "SKILL.md"), "utf8");
        const m = text.match(/^description:\s*(.+)$/m);
        return { name: e.name, summary: firstSentence(m && m[1]) };
      })
    : [];
  return { agents, skills };
}

// existingIds: agent ids the project already has (any file name).
// coveredRooms: rooms that already have an agent of the project.
function status(root, lang, { existingIds = [], coveredRooms = [] } = {}) {
  const b = bundled(lang);
  const ids = new Set(existingIds);
  const covered = new Set(coveredRooms);
  return {
    lang,
    langs: LANGS,
    agents: b.agents.map((a) => {
      const installed = ids.has(a.name) || fs.existsSync(path.join(root, ".claude", "agents", `${a.name}.md`));
      return { ...a, installed, roomCovered: !!a.room && covered.has(a.room) };
    }),
    skills: b.skills.map((s) => ({ ...s, installed: fs.existsSync(path.join(root, ".claude", "skills", s.name)) })),
  };
}

function copyDir(from, to, out) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b, out);
    else {
      fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL);
      out.push(b);
    }
  }
}

// -> { written: [relative paths], skipped: [{ kind, name, why }] } (dryRun: nothing written)
function install(root, lang, { agents = [], skills = [], dryRun = false, existingIds = [] } = {}) {
  const st = status(root, lang, { existingIds });
  const byAgent = new Map(st.agents.map((a) => [a.name, a]));
  const bySkill = new Map(st.skills.map((s) => [s.name, s]));
  for (const n of agents) if (!NAME_RE.test(n) || !byAgent.has(n)) throw new Error(`同梱にないエージェントです: ${n}`);
  for (const n of skills) if (!NAME_RE.test(n) || !bySkill.has(n)) throw new Error(`同梱にないスキルです: ${n}`);
  const written = [];
  const skipped = [];
  const rel = (p) => path.relative(root, p).split(path.sep).join("/");
  for (const n of agents) {
    const dest = path.join(root, ".claude", "agents", `${n}.md`);
    if (byAgent.get(n).installed) {
      skipped.push({ kind: "agent", name: n, why: "同じ名前のエージェントがあります" });
      continue;
    }
    if (dryRun) written.push(rel(dest));
    else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(ROOT, lang, "agents", `${n}.md`), dest, fs.constants.COPYFILE_EXCL);
      written.push(rel(dest));
    }
  }
  for (const n of skills) {
    const dest = path.join(root, ".claude", "skills", n);
    if (bySkill.get(n).installed) {
      skipped.push({ kind: "skill", name: n, why: "同じ名前のスキルがあります" });
      continue;
    }
    const src = path.join(ROOT, lang, "skills", n);
    if (dryRun) {
      const list = [];
      (function walk(d) {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : list.push(path.join(dest, path.relative(src, path.join(d, e.name))));
      })(src);
      written.push(...list.map(rel));
    } else {
      const out = [];
      copyDir(src, dest, out);
      written.push(...out.map(rel));
    }
  }
  return { written, skipped };
}

module.exports = { STARTER_ROOT: ROOT, LANGS, bundled, status, install };
