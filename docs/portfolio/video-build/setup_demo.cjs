// ポートフォリオ動画の撮影用デモプロジェクトを作り直す（agents_app 本体のデータは触らない）
// node setup_demo.cjs
'use strict';
const fs = require('fs');
const path = require('path');

const APP = 'D:/app/agents_app';
const DEMO = path.resolve(__dirname, '..', 'demo');
const CHARS = path.join(APP, 'assets', 'custom', 'characters');
const HOOK = `node \\"${APP}/bin/agent-village-hook.js\\"`;

// 撮影用キャスト: slug → { 部屋, 見た目（既存のキャラ画像フォルダ）, 説明 }
const PROJECTS = {
  'online-shop': {
    'planner': { room: 'planner', look: 'agent-creator', model: 'opus', desc: '要件を整理し、作業を各担当に振り分ける' },
    'code-reviewer': { room: 'reviewer', look: 'business-character-b', model: 'opus', desc: '変更差分をレビューする' },
    'test-runner': { room: 'tester', look: 'test-character-a', model: 'sonnet', desc: 'テストを実行して結果を報告する' },
    'frontend-dev': { room: 'coder', look: 'business-character-c', model: 'sonnet', desc: '画面を実装する' },
    'api-builder': { room: 'coder', look: 'test-character-c', model: 'sonnet', desc: 'API を実装する' },
    'researcher': { room: 'researcher', look: 'test-character-b', model: 'sonnet', desc: '技術調査を行う' },
    'doc-writer': { room: 'documenter', look: 'test-character-d', model: 'haiku', desc: '文書を整える' },
    'deploy-ops': { room: 'ops', look: 'business-character-a', model: 'sonnet', desc: 'デプロイと監視を行う' },
  },
  'blog-site': {
    'editor': { room: 'planner', look: 'business-character-c', model: 'opus', desc: '記事の構成を決める' },
    'writer': { room: 'documenter', look: 'test-character-b', model: 'sonnet', desc: '記事を書く' },
    'seo-checker': { room: 'reviewer', look: 'business-character-b', model: 'sonnet', desc: 'SEO を確認する' },
  },
};
// 差別化の場面で「後から導入する」キャラ（online-shop に追加する）
const LATE = { slug: 'designer', room: 'designer', look: 'business-character-d', model: 'sonnet', desc: '画面のデザインを作る' };

function agentMd(slug, a) {
  return `---\nname: ${slug}\ndescription: ${a.desc}\nmodel: ${a.model}\nroom: ${a.room}\ntools: Read, Edit, Bash\n---\n\n撮影用のデモエージェント。\n`;
}
function copyLook(root, slug, look) {
  const src = path.join(CHARS, look);
  const dst = path.join(root, 'assets', 'custom', 'characters', slug);
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    let buf = fs.readFileSync(path.join(src, f));
    if (f === 'anim-manifest.json') {
      const m = JSON.parse(buf.toString('utf8')); m.characterId = slug; buf = Buffer.from(JSON.stringify(m, null, 2));
    }
    fs.writeFileSync(path.join(dst, f), buf);
  }
}
function idle(slug) {
  return { schemaVersion: 1, agentId: slug, status: 'idle', updatedAt: new Date().toISOString(), task: null, log: [], result: null };
}

fs.rmSync(DEMO, { recursive: true, force: true });
for (const [name, cast] of Object.entries(PROJECTS)) {
  const root = path.join(DEMO, name);
  for (const d of ['.claude/agents', 'agents/state', 'agents/logs', 'agents/config', 'assets/custom/characters', 'assets/custom/rooms', 'assets/custom/decor']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.copyFileSync(path.join(APP, 'agents', 'config', 'rooms.json'), path.join(root, 'agents', 'config', 'rooms.json'));
  fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), `{ "hooks": {
  "SubagentStart": [{ "matcher": "", "hooks": [{ "type": "command", "command": "${HOOK}" }] }],
  "SubagentStop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "${HOOK}" }] }],
  "PermissionRequest": [{ "matcher": "", "hooks": [{ "type": "command", "command": "${HOOK}" }] }]
} }\n`);
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), `# ${name}\n\n撮影用のデモプロジェクト。\n`);
  for (const [slug, a] of Object.entries(cast)) {
    fs.writeFileSync(path.join(root, '.claude', 'agents', `${slug}.md`), agentMd(slug, a));
    copyLook(root, slug, a.look);
    fs.writeFileSync(path.join(root, 'agents', 'state', `${slug}.json`), JSON.stringify(idle(slug), null, 2));
  }
}
// 後から導入するキャラの画像は先に置いておき、.md だけを撮影中に追加する
copyLook(path.join(DEMO, 'online-shop'), LATE.slug, LATE.look);
fs.writeFileSync(path.join(DEMO, 'late_designer.md'), agentMd(LATE.slug, LATE));

// プロジェクト切替用の登録ファイル（本体の .agent-village/projects.json とは別）
const reg = path.join(DEMO, '_registry', 'projects.json');
fs.mkdirSync(path.dirname(reg), { recursive: true });
fs.writeFileSync(reg, JSON.stringify({ projects: Object.keys(PROJECTS).map((n) => ({ path: path.join(DEMO, n), label: n, addedAt: new Date().toISOString() })) }, null, 2));
fs.mkdirSync(path.join(DEMO, '_userclaude'), { recursive: true });
fs.writeFileSync(path.join(DEMO, '_userclaude', 'settings.json'), '{}\n');
console.log('demo ready:', DEMO);
