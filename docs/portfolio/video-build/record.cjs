// Agent Village の画面を録画する（CDP screencast → 30fps の mp4）
// node record.cjs <シナリオ名> [--dsf 2]
// 方式は marketing/tools/capture/mk_capture と同じ（全画面 ticker・撮影時刻で並べ直し・ffconcat）。
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const pp = require('D:/Booth/marketing/tools/capture/mk_lite_local/node_modules/puppeteer');
const SCENARIOS = require('./scenarios.cjs');

const FFMPEG = process.env.FFMPEG || 'ffmpeg'; // 例: set FFMPEG=C:/.../ffmpeg.exe
const CURSOR_SVG = fs.readFileSync('D:/Booth/marketing/tools/capture/mk_lib/cursor.svg', 'utf8');
const OUT = path.resolve(__dirname, '..', 'video-assets');
const URL = 'http://127.0.0.1:4180/';
const VW = 1920, VH = 1080;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const name = process.argv[2];
  const dsf = +(process.argv[process.argv.indexOf('--dsf') + 1] || 2) || 2;
  const sc = SCENARIOS[name];
  if (!sc) { console.error('シナリオがありません: ' + name + '（' + Object.keys(SCENARIOS).join(', ') + '）'); process.exit(3); }
  fs.mkdirSync(OUT, { recursive: true });
  const FR = path.join(OUT, '_frames', name);
  fs.rmSync(FR, { recursive: true, force: true }); fs.mkdirSync(FR, { recursive: true });

  const browser = await pp.launch({ headless: true, defaultViewport: { width: VW, height: VH, deviceScaleFactor: dsf }, args: ['--hide-scrollbars', '--no-first-run'] });
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text()); });
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  if (sc.before) await sc.before();
  await page.goto(URL + (sc.query || ''), { waitUntil: 'networkidle2' });

  // ---- カーソル ----
  const cur = { x: VW / 2, y: VH / 2 };
  const setCur = async (x, y, vis) => {
    cur.x = x; cur.y = y;
    await page.evaluate((svg, x, y, vis) => {
      let d = document.getElementById('__cur');
      if (!d) { d = document.createElement('div'); d.id = '__cur'; d.innerHTML = svg; Object.assign(d.style, { position: 'fixed', left: '0px', top: '0px', width: '24px', height: '24px', zIndex: 2147483647, pointerEvents: 'none', transform: 'translate(-1.5px,-1.5px) scale(1.4)', transformOrigin: '1.5px 1.5px', visibility: 'hidden' }); document.documentElement.appendChild(d); }
      d.style.left = x + 'px'; d.style.top = y + 'px'; if (vis != null) d.style.visibility = vis ? 'visible' : 'hidden';
    }, CURSOR_SVG, x, y, vis);
    await page.mouse.move(x, y);
  };
  const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  let T0 = 0;
  const now = () => (Date.now() - T0) / 1000;
  const ctx = {
    page, sleep, now,
    at: async (t) => { const w = t - now(); if (w > 0) await sleep(w * 1000); },
    show: (vis = true) => setCur(cur.x, cur.y, vis),
    place: (x, y) => setCur(x, y),
    move: async (x, y, dur = 0.8) => {
      const sx = cur.x, sy = cur.y, t0 = now();
      for (;;) { const k = Math.min(1, (now() - t0) / dur); const e = ease(k); await setCur(sx + (x - sx) * e, sy + (y - sy) * e); if (k >= 1) break; await sleep(16); }
    },
    click: async () => {
      await page.evaluate((x, y) => { const r = document.createElement('div'); r.style.cssText = `position:fixed;left:${x - 18}px;top:${y - 18}px;width:36px;height:36px;border-radius:50%;border:3px solid #e8a33d;z-index:2147483646;pointer-events:none;transition:all .45s ease-out;opacity:1`; document.documentElement.appendChild(r); requestAnimationFrame(() => { r.style.transform = 'scale(1.8)'; r.style.opacity = '0'; }); setTimeout(() => r.remove(), 600); }, cur.x, cur.y);
      await page.mouse.down(); await sleep(70); await page.mouse.up();
    },
    center: async (sel) => {
      const b = await page.evaluate((sel) => { const e = typeof sel === 'string' ? document.querySelector(sel) : null; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, sel);
      if (!b) throw new Error('要素がありません: ' + sel);
      return b;
    },
    // テキストで要素を探して中心を返す
    centerText: async (selector, text) => {
      const b = await page.evaluate((selector, text) => { const e = [...document.querySelectorAll(selector)].find((x) => x.textContent.includes(text) && x.getBoundingClientRect().width > 0); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, selector, text);
      if (!b) throw new Error('要素がありません: ' + selector + ' / ' + text);
      return b;
    },
    log: (...a) => console.log(`[${now().toFixed(2)}]`, ...a),
  };

  if (sc.setup) await sc.setup(ctx);
  await setCur(cur.x, cur.y, false);

  // ---- 録画 ----
  await page.evaluate(() => {
    const ds = ['right:0;bottom:0', 'left:0;top:0'].map((c) => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;' + c + ';width:1px;height:1px;pointer-events:none;z-index:2147483645;background:#1a0f08'; document.documentElement.appendChild(d); return d; });
    let k = 0; const f = () => { k ^= 1; for (const d of ds) d.style.opacity = k ? '0.011' : '0.010'; requestAnimationFrame(f); }; requestAnimationFrame(f);
  });
  const cdp = await page.createCDPSession();
  const frames = []; const writes = [];
  let firstTs = null; let resolveFirst; const first = new Promise((r) => (resolveFirst = r));
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const fn = `f${String(frames.length).padStart(5, '0')}.jpg`;
    frames.push({ fn, ts: metadata.timestamp });
    writes.push(fs.promises.writeFile(path.join(FR, fn), Buffer.from(data, 'base64')));
    if (firstTs == null) { firstTs = metadata.timestamp; resolveFirst(); }
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1, maxWidth: VW * dsf, maxHeight: VH * dsf });
  await first;
  T0 = Date.now();
  const wallAtFirst = Date.now() / 1000; // firstTs と同時刻とみなす
  await sc.run(ctx);
  await ctx.at(sc.duration);
  await cdp.send('Page.stopScreencast');
  await sleep(400);
  await Promise.all(writes);
  await browser.close();
  if (sc.teardown) await sc.teardown();

  const endTs = firstTs + sc.duration;
  const fr = frames.filter((f) => f.ts <= endTs).sort((a, b) => a.ts - b.ts);
  let s = 'ffconcat version 1.0\n';
  for (let i = 0; i < fr.length; i++) { const next = i + 1 < fr.length ? fr[i + 1].ts : endTs; s += `file '${fr[i].fn}'\nduration ${Math.max(0.001, next - fr[i].ts).toFixed(6)}\n`; }
  s += `file '${fr[fr.length - 1].fn}'\n`;
  fs.writeFileSync(path.join(FR, 'frames.ffconcat'), s);
  const gaps = fr.slice(1).map((f, i) => f.ts - fr[i].ts);
  console.log(`frames=${fr.length} avg_fps=${(fr.length / sc.duration).toFixed(1)} max_gap=${Math.max(...gaps).toFixed(3)}s`);
  const mp4 = path.join(OUT, name + '.mp4');
  cp.execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(FR, 'frames.ffconcat'), '-vf', 'fps=30', '-c:v', 'libx264', '-preset', 'slow', '-crf', '12', '-pix_fmt', 'yuv420p', '-t', String(sc.duration), mp4], { stdio: 'inherit' });
  console.log('wrote', mp4, 'wall-offset', (wallAtFirst - T0 / 1000).toFixed(3));
})().catch((e) => { console.error(e); process.exit(1); });
