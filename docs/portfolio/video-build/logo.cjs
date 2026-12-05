// ロゴ（ヘッダーの「Agent Village」）を 4 倍で切り出す
const pp = require('D:/Booth/marketing/tools/capture/mk_lite_local/node_modules/puppeteer');
(async () => {
  const b = await pp.launch({ headless: true, defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 4 }, args: ['--hide-scrollbars'] });
  const p = await b.newPage();
  await p.goto('http://127.0.0.1:4180/', { waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 1500));
  const r = await p.evaluate(() => { const h = document.querySelector('header h1, header .logo, h1') ; const x = h.getBoundingClientRect(); return { x: x.x, y: x.y, width: x.width, height: x.height, html: h.outerHTML.slice(0, 200) }; });
  console.log(JSON.stringify(r));
  await p.evaluate(() => { const h = document.querySelector('header h1, header .logo, h1'); h.parentElement.style.background = 'transparent'; document.documentElement.style.background = 'transparent'; document.body.style.background = 'transparent'; });
  await p.screenshot({ path: '../video-assets/ae/logo_4x.png', clip: { x: r.x - 4, y: r.y - 4, width: r.width + 8, height: r.height + 8 }, omitBackground: true });
  await b.close();
})();
