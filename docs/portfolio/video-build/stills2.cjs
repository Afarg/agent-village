// v2 の詳細パネル・レポート画面（場面 S4・S5）用の高解像度静止画（deviceScaleFactor 2 = 3840x2160）
// node record.cjs office_v2 の直後に、同じサーバーのまま実行する（過去の作業は seed_past.cjs、今日の報告は録画で書かれたもの）
// node stills2.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const pp = require('D:/Booth/marketing/tools/capture/mk_lite_local/node_modules/puppeteer');
const { setReadMarks } = require('./seed_past.cjs');

const OUT = path.resolve(__dirname, '..', 'video-assets', 'stills');
const URL = 'http://127.0.0.1:4180/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const b = await pp.launch({ headless: true, defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 2 }, args: ['--hide-scrollbars'] });
  const p = await b.newPage();
  p.on('dialog', (d) => d.dismiss().catch(() => {}));
  const shot = async (n) => { await p.screenshot({ path: path.join(OUT, n + '.png') }); console.log('shot', n); };
  const box = async (sel, text) => p.evaluate((sel, text) => { const e = [...document.querySelectorAll(sel)].find((x) => (!text || x.textContent.includes(text)) && x.getBoundingClientRect().width > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel, text);
  const click = async (sel, text) => { const r = await box(sel, text); if (!r) throw new Error('なし: ' + sel + ' ' + (text || '')); await p.mouse.click(r.x + r.w / 2, r.y + r.h / 2); return r; };
  const boxes = {};

  // 過去の作業は既読、今日の報告だけ未読にする（既読の印 = エージェントごとの最後に読んだ時刻）
  await p.goto(URL, { waitUntil: 'networkidle2' });
  await setReadMarks(p);
  await p.reload({ waitUntil: 'networkidle2' });
  await sleep(9000);
  await shot('v2_office');
  boxes.unread = await box('#unread-badge');
  boxes.itemApi = await box('#agent-list .list-item', 'api-builder');
  boxes.itemCr = await box('#agent-list .list-item', 'code-reviewer');
  boxes.tabReports = await box('#view-switcher .tab-btn', 'レポート');

  const detail = async (id, name) => {
    await click('#agent-list .list-item', id);
    await sleep(1500);
    // 詳細パネルが右の列の上に来るまでスクロール
    await p.evaluate(() => document.querySelector('#agent-detail-panel').scrollIntoView({ block: 'start' }));
    await sleep(600);
    await shot(name);
    boxes[name] = {
      panel: await box('#agent-detail-panel'),
      task: await box('#agent-detail-panel .meta', '現在のタスク'),
      perm: await box('#agent-detail-panel .meta', '権限待ち'),
      blocks: await p.evaluate(() => [...document.querySelectorAll('#agent-detail-panel .ctx-block')].map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })),
      rows: await p.evaluate(() => [...document.querySelectorAll('#agent-detail-panel .ctx-block')].slice(0, 1).flatMap((blk) => [...blk.children].map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim().slice(0, 40), x: r.x, y: r.y, w: r.width, h: r.height }; }))),
    };
  };
  await detail('api-builder', 'v2_detail_api');
  await p.evaluate(() => document.querySelector('#hud-sidebar').scrollTo(0, 0));
  await p.evaluate(() => document.querySelectorAll('#hud-sidebar, #tab-agents').forEach((e) => (e.scrollTop = 0)));
  await sleep(400);
  boxes.itemCr2 = await box('#agent-list .list-item', 'code-reviewer');
  await detail('code-reviewer', 'v2_detail_cr');

  // レポート画面（全員）→ 許可待ち（warn）だけ
  await click('#view-switcher .tab-btn', 'レポート');
  await sleep(2000);
  await shot('v2_reports_all');
  boxes.cbInfo = await box('.reports-level-cb[value="info"]');
  boxes.cbResult = await box('.reports-level-cb[value="result"]');
  await click('.reports-level-cb[value="info"]');
  await sleep(500);
  await click('.reports-level-cb[value="result"]');
  await sleep(1500);
  await shot('v2_reports_warn');
  fs.writeFileSync(path.join(OUT, 'v2_boxes.json'), JSON.stringify(boxes, null, 2));
  console.log(JSON.stringify(boxes));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
