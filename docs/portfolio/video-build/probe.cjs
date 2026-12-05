// 見た目の下調べ用: 状態を書いて静止画を撮る
'use strict';
const pp = require('D:/Booth/marketing/tools/capture/mk_lite_local/node_modules/puppeteer');
const { make } = require('./state.cjs');
const OUT = process.env.PROBE_OUT || require('path').join(require('os').tmpdir(), 'av-shots') + '/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const S = make('online-shop');
  const ids = ['planner', 'code-reviewer', 'test-runner', 'frontend-dev', 'api-builder', 'researcher', 'doc-writer', 'deploy-ops'];
  S.resetAll(ids);
  const b = await pp.launch({ headless: true, defaultViewport: { width: 1920, height: 1080 }, args: ['--hide-scrollbars'] });
  const p = await b.newPage();
  await p.goto('http://127.0.0.1:4180/', { waitUntil: 'networkidle2' });
  await sleep(2000);
  S.assign('frontend-dev', '商品一覧ページの実装'); S.assign('test-runner', '決済まわりのテスト');
  await sleep(500);
  S.work('frontend-dev', '商品カードを作成中…', 0.3); S.work('test-runner', 'テストを実行中… 12/40', 0.3);
  S.work('researcher', '決済APIの仕様を調査中…', 0.4); S.work('planner', '今週のタスクを整理中…', 0.5);
  await sleep(6000);
  await p.screenshot({ path: OUT + 'p1_working.png' });
  S.permission('api-builder', 'Bash'); S.work('api-builder', 'npm install を実行したい', 0.2); S.permission('api-builder', 'Bash');
  await sleep(4000);
  await p.screenshot({ path: OUT + 'p2_perm.png' });
  await b.close();
})();
