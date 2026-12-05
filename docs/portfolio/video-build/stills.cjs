// 機能紹介（場面5・7）用の高解像度静止画（deviceScaleFactor 2 = 3840x2160）
// node stills.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const pp = require('D:/Booth/marketing/tools/capture/mk_lite_local/node_modules/puppeteer');
const { make, DEMO } = require('./state.cjs');
const { CAST } = require('./scenarios.cjs');

const OUT = path.resolve(__dirname, '..', 'video-assets', 'stills');
const URL = 'http://127.0.0.1:4180/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function workingShop(S) {
  const t = {
    planner: ['今週の作業を整理', '担当を割り振りました'], 'code-reviewer': ['PR #42 のレビュー', '指摘を2件まとめています'],
    'test-runner': ['決済まわりのテスト', 'テストを実行中… 28/40'], 'frontend-dev': ['商品一覧ページの実装', 'カートボタンを追加中…'],
    'api-builder': ['注文APIの実装', 'npm install を実行したい'], researcher: ['決済サービスの比較調査', '比較表を作成中…'],
    'doc-writer': ['利用ガイドの更新', '画面写真を差し替え中…'], 'deploy-ops': ['本番環境の監視', 'サーバーの状態を確認中…'],
  };
  for (const id of CAST) { S.assign(id, t[id][0]); S.work(id, t[id][1], 0.5); }
  S.permission('api-builder', 'Bash');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const shop = make('online-shop');
  workingShop(shop);
  const blog = make('blog-site');
  blog.assign('editor', '来月の特集を企画'); blog.work('editor', '記事の構成を作成中…', 0.4);
  blog.assign('writer', '新製品レビュー記事'); blog.work('writer', '本文を執筆中… 1200字', 0.5);
  blog.assign('seo-checker', '公開前のチェック'); blog.work('seo-checker', 'タイトルを確認中…', 0.3);

  const b = await pp.launch({ headless: true, defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 2 }, args: ['--hide-scrollbars'] });
  const p = await b.newPage();
  p.on('dialog', (d) => d.dismiss().catch(() => {}));
  const shot = async (n) => { await p.screenshot({ path: path.join(OUT, n + '.png') }); console.log('shot', n); };
  const box = async (sel, text) => p.evaluate((sel, text) => { const e = [...document.querySelectorAll(sel)].find((x) => (!text || x.textContent.includes(text)) && x.getBoundingClientRect().width > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel, text);
  const click = async (sel, text) => { const r = await box(sel, text); if (!r) throw new Error('なし: ' + sel + ' ' + (text || '')); await p.mouse.click(r.x + r.w / 2, r.y + r.h / 2); return r; };
  const boxes = {};

  await p.goto(URL, { waitUntil: 'networkidle2' });
  await sleep(9000); // 全員が席に着くまで
  await shot('office');
  boxes.summary = await box('#status-summary');
  boxes.list = await box('#agent-list');
  boxes.canvas = await box('canvas');
  // 一覧で api-builder を選ぶ → 詳細
  await click('#agent-list .list-item', 'api-builder');
  await sleep(1200);
  await shot('list_detail');
  boxes.sidebar = await box('#hud-sidebar');
  // 構成
  await click('#view-switcher .tab-btn', '構成');
  await sleep(1500);
  await shot('config');
  // 用語の説明（マウスを乗せる）
  const term = await box('#config-view [data-term], #config-view .term, #config-view abbr');
  if (term) { await p.mouse.move(term.x + term.w / 2, term.y + term.h / 2); await sleep(800); await shot('config_term'); boxes.term = term; }
  await click('#view-switcher .tab-btn', 'オフィス');
  await sleep(1000);
  // プロジェクト切替
  boxes.project = await click('#project-current');
  await sleep(800);
  await shot('switcher_open');
  boxes.switchItem = await box('#project-menu .pm-switch', 'blog-site');
  if (boxes.switchItem) await p.mouse.click(boxes.switchItem.x + boxes.switchItem.w / 2, boxes.switchItem.y + boxes.switchItem.h / 2);
  await sleep(9000);
  await shot('blog_office');
  // 元に戻す
  await p.evaluate(async (path) => { await fetch('/api/projects/switch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) }); }, DEMO.replace(/\\/g, '/') + '/online-shop');
  await p.goto(URL, { waitUntil: 'networkidle2' });
  await sleep(6000);
  boxes.setupBtn = await click('#setup-open-btn');
  await sleep(1200);
  await shot('setup_modal');
  fs.writeFileSync(path.join(OUT, 'boxes.json'), JSON.stringify(boxes, null, 2));
  console.log(JSON.stringify(boxes));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
