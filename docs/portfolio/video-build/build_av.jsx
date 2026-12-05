// Agent Village 紹介動画（docs/design/16a）を組み立てる。ae_run 形式 A。
// bash /d/Booth/marketing/tools/ae/ae_run/ae_run.sh build_av.jsx --out logs --timeout 900
// 1 コンポ = 1 場面（S1〜S8）→ MAIN（60 秒）と SHORT（15 秒）にまとめる。
// ドット絵は素材の段階で整数倍に拡大済み（ae/*_2x.mp4・*_3x/4x.png）。AE では 50% / 100% だけで止める。

var ROOT = "D:/app/agents_app/docs/portfolio/";
var A = ROOT + "video-assets/ae/";
var ST = ROOT + "video-assets/stills/";
var AEP = ROOT + "video/agent_village_portfolio.aep";
var RENDER = ROOT + "video/render/";
var W = 1920, H = 1080, FPS = 30;

function hex(h){ return [parseInt(h.substr(1,2),16)/255, parseInt(h.substr(3,2),16)/255, parseInt(h.substr(5,2),16)/255]; }
var C_BG = hex("#2b1a10"), C_BG2 = hex("#3a2416"), C_ACC = hex("#e8a33d"), C_CREAM = hex("#f5e6d0"), C_TERM = hex("#0e0d0c"), C_TBAR = hex("#262220");
var FONT = "YuGothic-Bold", FONT_M = "MS-Gothic";
var FONTS_SEEN = {};

R.newProject({force: false});
var P = app.project;
P.bitsPerChannel = 8;
var F_SRC = R.folder("SRC"), F_SC = R.folder("SCENES");

// ---------- 素材 ----------
function imp(path){
  var f = new File(path);
  if (!f.exists) throw new Error("素材がありません: " + path);
  var it = P.importFile(new ImportOptions(f));
  it.parentFolder = F_SRC;
  return it;
}
R.step("import");
var SRC = {
  office: imp(A + "office_v2_2x.mp4"),
  newc: imp(A + "new_character_2x.mp4"),
  orig: imp(A + "char_original.png"),
  dFront: imp(A + "d_front_4x.png"),
  dBlink: imp(A + "d_front_blink_3x.png"),
  dWalk1: imp(A + "d_front_walk1_3x.png"),
  dWalk2: imp(A + "d_front_walk2_3x.png"),
  logo: imp(A + "logo_4x.png"),
  sOffice: imp(ST + "v2_office.png"),
  sApi: imp(ST + "v2_detail_api.png"),
  sCr: imp(ST + "v2_detail_cr.png"),
  sRepAll: imp(ST + "v2_reports_all.png"),
  sRepWarn: imp(ST + "v2_reports_warn.png"),
  sSetup: imp(ST + "setup_modal.png")
};
SRC.cr = [];
for (var ci = 0; ci < 8; ci++) SRC.cr.push([imp(A + "cr" + ci + "_front_walk1.png"), imp(A + "cr" + ci + "_front_walk2.png")]);
SRC.office.mainSource.conformFrameRate = 30;
SRC.newc.mainSource.conformFrameRate = 30;

// ---------- 部品 ----------
function comp(name, dur){
  var c = P.items.addComp(name, W, H, 1, dur, FPS);
  c.parentFolder = F_SC;
  c.bgColor = C_BG;
  return c;
}
function tr(l){ return l.property("ADBE Transform Group"); }
function pos(l){ return tr(l).property("ADBE Position"); }
function scl(l){ return tr(l).property("ADBE Scale"); }
function opa(l){ return tr(l).property("ADBE Opacity"); }
function easeAll(prop){
  for (var k = 1; k <= prop.numKeys; k++) {
    var done = false;
    for (var n = 1; n <= 3 && !done; n++) {
      try {
        var arr = [];
        for (var j = 0; j < n; j++) arr.push(new KeyframeEase(0, 70));
        prop.setTemporalEaseAtKey(k, arr, arr);
        done = true;
      } catch (e) {}
    }
  }
}
// keys(prop, [[t, v], ...], ease)
function keys(prop, list, ease){
  for (var i = 0; i < list.length; i++) prop.setValueAtTime(list[i][0], list[i][1]);
  if (ease !== false) easeAll(prop);
}
function hold(prop, list){ // 段差（停止）キー
  for (var i = 0; i < list.length; i++) prop.setValueAtTime(list[i][0], list[i][1]);
  for (var k = 1; k <= prop.numKeys; k++) prop.setInterpolationTypeAtKey(k, KeyframeInterpolationType.HOLD, KeyframeInterpolationType.HOLD);
}
function solid(c, name, color){ var l = c.layers.addSolid(color, name, W, H, 1); return l; }
function text(c, str, o){
  o = o || {};
  var l = c.layers.addText(str);
  var p = l.property("ADBE Text Properties").property("ADBE Text Document");
  var td = p.value;
  td.resetCharStyle();
  td.resetParagraphStyle();
  td.font = o.font || FONT;
  td.fontSize = o.size || 54;
  td.applyFill = true;
  td.fillColor = o.color || C_CREAM;
  if (o.stroke) { td.applyStroke = true; td.strokeColor = o.stroke; td.strokeWidth = o.strokeW || 6; td.strokeOverFill = false; }
  else td.applyStroke = false;
  td.justification = o.left ? ParagraphJustification.LEFT_JUSTIFY : ParagraphJustification.CENTER_JUSTIFY;
  if (o.leading) { td.autoLeading = false; td.leading = o.leading; }
  if (o.tracking != null) td.tracking = o.tracking;
  p.setValue(td);
  var got = p.value.font;
  if (!FONTS_SEEN[got]) { FONTS_SEEN[got] = 1; R.log("font requested=" + (o.font || FONT) + " got=" + got); }
  if (!o.left) tr(l).property("ADBE Anchor Point").expression = "var r = sourceRectAtTime(time, false); [r.left + r.width / 2, r.top + r.height / 2];";
  if (o.pos) pos(l).setValue(o.pos);
  if (o.name) l.name = o.name;
  return l;
}
function rect(c, name, w, h, o){
  o = o || {};
  var l = c.layers.addShape();
  l.name = name;
  var g = l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
  var v = g.property("ADBE Vectors Group");
  var r = v.addProperty("ADBE Vector Shape - Rect");
  r.property("ADBE Vector Rect Size").setValue([w, h]);
  r.property("ADBE Vector Rect Roundness").setValue(o.round || 0);
  if (o.stroke) {
    var s = v.addProperty("ADBE Vector Graphic - Stroke");
    s.property("ADBE Vector Stroke Color").setValue(o.stroke);
    s.property("ADBE Vector Stroke Width").setValue(o.sw || 4);
  }
  if (o.fill) {
    var f = v.addProperty("ADBE Vector Graphic - Fill");
    f.property("ADBE Vector Fill Color").setValue(o.fill);
    if (o.fillOp != null) f.property("ADBE Vector Fill Opacity").setValue(o.fillOp);
  }
  pos(l).setValue(o.pos || [W / 2, H / 2]);
  // プロパティを足すと先に取った参照が無効になるので、最後に取り直す
  l.rectSize = l.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group").property("ADBE Vector Shape - Rect").property("ADBE Vector Rect Size");
  return l;
}
function ellipse(c, name, d, o){
  var l = c.layers.addShape();
  l.name = name;
  var v = l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group").property("ADBE Vectors Group");
  v.addProperty("ADBE Vector Shape - Ellipse").property("ADBE Vector Ellipse Size").setValue([d, d]);
  if (o.stroke) { var s = v.addProperty("ADBE Vector Graphic - Stroke"); s.property("ADBE Vector Stroke Color").setValue(o.stroke); s.property("ADBE Vector Stroke Width").setValue(o.sw || 4); }
  if (o.fill) { var f = v.addProperty("ADBE Vector Graphic - Fill"); f.property("ADBE Vector Fill Color").setValue(o.fill); }
  pos(l).setValue(o.pos || [W / 2, H / 2]);
  return l;
}
function fadeInOut(l, tIn, tOut, d){
  d = d || 0.25;
  var list = [[tIn, 0], [tIn + d, 100]];
  if (tOut != null) { list.push([tOut - d, 100]); list.push([tOut, 0]); }
  keys(opa(l), list, false);
}
function span(l, tIn, tOut){ l.inPoint = Math.max(0, tIn); if (tOut != null) l.outPoint = tOut; }

// テロップ（下の帯。1 画面 20 文字程度）
var telopN = 0;
function telop(c, str, tIn, tOut){
  telopN++;
  var name = "TELOP_" + telopN;
  var t = text(c, str, {size: 52, color: C_CREAM, name: name, pos: [W / 2, 990]});
  var plate = rect(c, name + "_PLATE", 100, 100, {fill: C_BG, fillOp: 90, stroke: C_ACC, sw: 3, round: 16, pos: [W / 2, 990]});
  plate.rectSize.expression = "var s = thisComp.layer(\"" + name + "\").sourceRectAtTime(time, false); [s.width + 100, s.height + 46];";
  plate.moveAfter(t);
  for (var i = 0; i < 2; i++) {
    var l = i ? plate : t;
    span(l, tIn, tOut);
    fadeInOut(l, tIn, tOut, 0.3);
    keys(pos(l), [[tIn, [W / 2, 1006]], [tIn + 0.35, [W / 2, 990]]]);
  }
  return t;
}
// 見出しチップ（左上）
function chip(c, str, tIn, tOut){
  var t = text(c, str, {size: 34, color: C_BG, name: "CHIP_" + str, pos: [60, 0], left: true});
  tr(t).property("ADBE Anchor Point").expression = "var r = sourceRectAtTime(time, false); [r.left, r.top + r.height / 2];";
  pos(t).setValue([84, 80]);
  var plate = rect(c, "CHIP_PLATE_" + str, 100, 60, {fill: C_ACC, round: 30, pos: [0, 80]});
  plate.rectSize.expression = "var s = thisComp.layer(\"CHIP_" + str + "\").sourceRectAtTime(time, false); [s.width + 48, 60];";
  pos(plate).expression = "var s = thisComp.layer(\"CHIP_" + str + "\").sourceRectAtTime(time, false); [84 + s.width / 2, 80];";
  plate.moveAfter(t);
  span(t, tIn, tOut); span(plate, tIn, tOut);
  fadeInOut(t, tIn, tOut, 0.25); fadeInOut(plate, tIn, tOut, 0.25);
  return t;
}
// 強調の枠（点滅しながら現れる）
function ring(c, name, cx, cy, w, h, tIn, tOut){
  var l = rect(c, name, w, h, {stroke: C_ACC, sw: 5, round: 12, pos: [cx, cy]});
  span(l, tIn, tOut);
  keys(scl(l), [[tIn, [130, 130]], [tIn + 0.3, [100, 100]]]);
  opa(l).expression = "var t = time - inPoint; var a = Math.min(1, t / 0.2) * 100; var o = (outPoint - time) < 0.25 ? (outPoint - time) / 0.25 * 100 : 100; Math.min(a, o) * (0.75 + 0.25 * Math.cos(t * 6));";
  return l;
}
// 2 倍素材（3840x2160）のカメラ: CSS 座標 (cx, cy) を画面中央に、倍率 s（0.5 = 全体、1 = 2 倍）
function cam(cx, cy, s){ return [W / 2 - (2 * cx - 1920) * s, H / 2 - (2 * cy - 1080) * s]; }
// カメラ (cx, cy, s) のとき、CSS 座標 (x, y) が画面のどこに来るか
function scr(cx, cy, s, x, y){ var p = cam(cx, cy, s); return [p[0] + (2 * x - 1920) * s, p[1] + (2 * y - 1080) * s]; }
function camKeys(l, list){ // list: [[t, cx, cy, s], ...]
  var pl = [], sl = [];
  for (var i = 0; i < list.length; i++) { pl.push([list[i][0], cam(list[i][1], list[i][2], list[i][3])]); sl.push([list[i][0], [list[i][3] * 100, list[i][3] * 100]]); }
  keys(pos(l), pl); keys(scl(l), sl);
}
function footage(c, src, startAt){ // startAt: 素材の何秒をコンポの 0 秒に合わせるか
  var l = c.layers.add(src);
  l.startTime = -startAt;
  l.inPoint = 0;
  l.outPoint = c.duration;
  scl(l).setValue([50, 50]);
  pos(l).setValue([W / 2, H / 2]);
  return l;
}
// カーソル（白い矢印・黒縁。先端が位置）
function cursor(c){
  var l = c.layers.addShape();
  l.name = "CURSOR";
  var v = l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group").property("ADBE Vectors Group");
  var sh = new Shape();
  var pts = [[1.5, 1.5], [1.5, 19.2], [6.2, 14.8], [9.6, 22.2], [12.9, 20.7], [9.6, 13.5], [16, 13.5]];
  var vs = [];
  for (var i = 0; i < pts.length; i++) vs.push([(pts[i][0] - 1.5) * 2, (pts[i][1] - 1.5) * 2]);
  sh.vertices = vs; sh.closed = true;
  v.addProperty("ADBE Vector Shape - Group").property("ADBE Vector Shape").setValue(sh);
  var s = v.addProperty("ADBE Vector Graphic - Stroke"); s.property("ADBE Vector Stroke Color").setValue([0, 0, 0]); s.property("ADBE Vector Stroke Width").setValue(3);
  var f = v.addProperty("ADBE Vector Graphic - Fill"); f.property("ADBE Vector Fill Color").setValue([1, 1, 1]);
  return l;
}
function clickFx(c, x, y, t){
  var l = ellipse(c, "CLICK", 40, {stroke: C_ACC, sw: 4, pos: [x, y]});
  span(l, t, t + 0.5);
  keys(scl(l), [[t, [60, 60]], [t + 0.45, [190, 190]]], false);
  keys(opa(l), [[t, 100], [t + 0.45, 0]], false);
  return l;
}
function bgSolid(c){ var l = solid(c, "BG", C_BG); return l; }

// ---------- 場面 1: ターミナル ----------
var TERM_LINES = [
  "$ claude",
  "┌──────────────────────────────┐",
  "│ ＊ Claude Code                │",
  "└──────────────────────────────┘",
  "> 商品一覧ページを作って、テストとレビューまで進めて",
  "● Task(planner)  作業を分解しています…",
  "  └ 6 件のタスクに分けました",
  "● Task(frontend-dev)  商品一覧ページの実装",
  "● Task(api-builder)  注文APIの実装",
  "● Task(test-runner)  決済まわりのテスト",
  "  └ Read src/pages/products.tsx",
  "  └ Edit src/components/ProductCard.tsx (+48 -3)",
  "  └ Read src/api/orders.ts",
  "● Task(code-reviewer)  PR #42 のレビュー",
  "  └ Grep \"price\" (34 件)",
  "  └ Bash npm run test -- checkout",
  "    OK cart.spec.ts (12)",
  "    OK price.spec.ts (8)",
  "  └ Edit src/api/orders.ts (+120 -0)",
  "● Task(researcher)  決済サービスの比較調査",
  "  └ WebSearch \"決済API 手数料 比較\"",
  "  └ Read docs/payment.md",
  "",
  "  └ Edit src/styles/card.css (+22 -6)",
  "  └ Bash npm run lint",
  "    OK 0 problems",
  "● Task(doc-writer)  利用ガイドの更新",
  "  └ Read docs/guide.md",
  "  └ Edit docs/guide.md (+15 -9)",
  "  └ Bash npm run test -- checkout",
  "    OK checkout.spec.ts (20)",
  "● Task(deploy-ops)  本番環境の監視",
  "  └ Bash curl -s https://shop.example/health",
  "    {\"status\":\"ok\"}",
  "  └ Read src/pages/cart.tsx",
  "  └ Edit src/pages/cart.tsx (+31 -12)",
  "  └ Grep \"TODO\" (7 件)",
  "  └ Read src/components/Header.tsx",
  "  └ Edit src/components/Header.tsx (+4 -1)",
  "  └ Bash npm run build",
  "    OK built in 4.2s",
  "  └ Read src/api/payment.ts",
  "  └ Edit src/api/payment.ts (+58 -2)",
  "  └ Bash npm run test",
  "    OK 40 passed",
  "  └ Read README.md",
  "  └ Edit README.md (+6 -0)",
  "  └ Read src/pages/products.tsx",
  "  └ Edit src/pages/products.tsx (+12 -4)",
  "  └ Grep \"stock\" (19 件)",
  "  └ Read src/api/stock.ts",
  "  └ Edit src/api/stock.ts (+27 -5)",
  "  └ Bash npm run lint",
  "    OK 0 problems",
  "  └ Read src/pages/order.tsx",
  "  └ Edit src/pages/order.tsx (+40 -8)",
  "  └ Read src/utils/format.ts",
  "  └ Edit src/utils/format.ts (+9 -2)",
  "  └ Bash npm run test -- order",
  "    OK order.spec.ts (14)",
  "  └ Read docs/api.md",
  "  └ Edit docs/api.md (+33 -1)",
  "  └ Grep \"price\" (36 件)",
  "  └ Read src/pages/cart.tsx",
  "  └ Edit src/pages/cart.tsx (+3 -3)",
  "  └ Bash npm run build",
  "    OK built in 4.0s",
  "  └ Read src/api/orders.ts",
  "  └ Edit src/api/orders.ts (+18 -6)",
  "  └ Bash npm run test",
  "    OK 52 passed",
  "  └ Read src/pages/mypage.tsx",
  "  └ Edit src/pages/mypage.tsx (+25 -0)",
  "  └ Bash npm run lint",
  "    OK 0 problems",
  "  └ Read src/pages/search.tsx",
  "  └ Edit src/pages/search.tsx (+16 -2)"
];
var TERM_WARN_IDX = 22; // 空行にしてある位置に、黄色の許可待ちの行を重ねる
var TERM_WARN = "  ? api-builder: Bash \"npm install stripe\" を許可しますか？ (y/n)";
var TERM_ROWS = 19, TERM_LH = 34;

// ターミナル本体（窓と流れるログ）。場面 1・2・短縮版で共用
function buildTermCore(){
  var c = comp("TERM_CORE", 10);
  c.bgColor = [0, 0, 0];
  var WX = 1440, WY = 720, X0 = (W - WX) / 2, Y0 = 470 - WY / 2;
  var win = rect(c, "WINDOW", WX, WY, {fill: C_TERM, round: 14, pos: [W / 2, 470], stroke: hex("#4a3a2c"), sw: 2});
  var bar = rect(c, "TITLEBAR", WX - 4, 44, {fill: C_TBAR, round: 12, pos: [W / 2, Y0 + 24]});
  var dots = [hex("#e0605a"), hex("#e8b33d"), hex("#5fbf5a")];
  for (var i = 0; i < 3; i++) ellipse(c, "DOT" + i, 16, {fill: dots[i], pos: [X0 + 30 + i * 26, Y0 + 24]});
  text(c, "claude — ~/online-shop", {font: FONT_M, size: 22, color: hex("#bdb3a8"), pos: [W / 2, Y0 + 24], name: "TITLE"});
  // ログ（Source Text をエクスプレッションで差し替え。末尾 TERM_ROWS 行だけ表示＝ターミナルのように下から流れる）
  var arr = [];
  for (var k = 0; k < TERM_LINES.length; k++) arr.push(k === TERM_WARN_IDX ? "" : TERM_LINES[k]);
  var js = "[";
  for (var k2 = 0; k2 < arr.length; k2++) js += (k2 ? "," : "") + "\"" + arr[k2].replace(/\\/g, "\\\\").replace(/"/g, "\\\"") + "\"";
  js += "]";
  var NEXPR = "var t = Math.max(0, time - 0.3); var n = Math.floor(5 + t * 5 + t * t * 1.4);";
  var log = text(c, "x", {font: FONT_M, size: 25, color: hex("#d8d2c8"), left: true, leading: TERM_LH, name: "LOG"});
  pos(log).setValue([X0 + 36, Y0 + 44 + 46]);
  log.property("ADBE Text Properties").property("ADBE Text Document").expression =
    "var L = " + js + "; " + NEXPR + " var k = Math.min(L.length, n); var s = Math.max(0, k - " + TERM_ROWS + "); L.slice(s, k).join(\"\\r\");";
  var warn = text(c, TERM_WARN, {font: FONT_M, size: 25, color: hex("#f2c14e"), left: true, name: "WARN"});
  pos(warn).expression = NEXPR + " var k = Math.min(" + TERM_LINES.length + ", n); var s = Math.max(0, k - " + TERM_ROWS + "); var row = " + TERM_WARN_IDX + " - s; [" + (X0 + 36) + ", " + (Y0 + 44 + 46) + " + row * " + TERM_LH + "];";
  opa(warn).expression = NEXPR + " var k = Math.min(" + TERM_LINES.length + ", n); var s = Math.max(0, k - " + TERM_ROWS + "); (" + TERM_WARN_IDX + " < k && " + TERM_WARN_IDX + " >= s) ? 100 : 0;";
  // カーソルの点滅
  var caret = rect(c, "CARET", 14, 26, {fill: hex("#d8d2c8"), pos: [X0 + 50, Y0 + WY - 40]});
  opa(caret).expression = "Math.floor(time * 2) % 2 ? 0 : 100;";
  return c;
}

function buildS1(name, dur, tIn, tOut){
  var c = comp(name, dur);
  bgSolid(c);
  var core = c.layers.add(TERM_CORE);
  span(core, 0, dur);
  keys(opa(core), [[0, 0], [0.3, 100]], false);
  telop(c, "裏で動くエージェント、見えていますか？", tIn, tOut);
  return c;
}

// ---------- 場面 2: ログが縮み、オフィスへ ----------
function buildS2(name, dur, o){
  var c = comp(name, dur);
  bgSolid(c);
  var off = footage(c, SRC.office, 0);
  var core = c.layers.add(TERM_CORE);
  core.startTime = -o.termFrom; core.inPoint = 0; core.outPoint = dur;
  keys(scl(core), [[o.shrink[0], [100, 100]], [o.shrink[1], [28, 28]]]);
  keys(pos(core), [[o.shrink[0], [W / 2, H / 2]], [o.shrink[1], [W / 2, 470]]]);
  keys(opa(core), [[o.shrink[1] - 0.35, 100], [o.shrink[1], 0]], false);
  keys(opa(off), [[o.shrink[1] - 0.5, 0], [o.shrink[1] + 0.1, 100]], false);
  keys(scl(off), [[o.shrink[1] - 0.5, [44, 44]], [o.shrink[1] + 0.4, [50, 50]]]);
  telop(c, "それなら、目に見えるようにしよう", o.tIn, o.tOut);
  return c;
}

// ---------- 場面 3: オフィス全体（働く様子・許可待ち） ----------
// 録画 office_v2（scenarios.cjs）: 許可待ち 10.0 秒、code-reviewer 完了 12.0 秒（吹き出しは 15.4 秒に消える）、test-runner 完了 16.0 秒
function buildS3(name, dur, o){
  var c = comp(name, dur);
  bgSolid(c);
  var off = footage(c, SRC.office, o.footFrom);
  var tp = 10.0 - o.footFrom; // 許可待ちが出る時刻（この場面の中）
  if (tp > 0 && tp < dur - 1) {
    ring(c, "RING_BUBBLE", 1300, 263, 200, 36, tp + 1.6, dur - 0.1); // 録画では吹き出しが部屋の上に積まれ、1.5 秒ほど遅れて出る
    ring(c, "RING_BADGE", 576, 27, 190, 36, tp + 0.8, dur - 0.1);
  }
  telop(c, o.telop, o.tIn, o.tOut);
  return c;
}

// ---------- 場面 3b: 吹き出しは一瞬（code-reviewer の完了報告が消え、✉ だけが残る） ----------
function buildS3b(){
  var c = comp("S3B_MOMENT", 3);
  bgSolid(c);
  var off = footage(c, SRC.office, 13.8);
  camKeys(off, [[0, 960, 540, 0.5], [0.6, 400, 330, 1]]);
  var dim = solid(c, "DIM", [0, 0, 0]);
  keys(opa(dim), [[2.0, 0], [2.9, 35]], false);
  dim.moveBefore(off);
  telop(c, "でも、吹き出しは一瞬", 0.2, 2.9);
  return c;
}

// ---------- 場面 4: 詳細パネル（現在のタスク・何の許可を待っているか・作業ごとの報告） ----------
function still(c, src, tIn, tOut){ var l = c.layers.add(src); span(l, tIn, tOut); scl(l).setValue([50, 50]); pos(l).setValue([W / 2, H / 2]); return l; }
// 2 倍表示（s=1）の静止画の上に、CSS の箱を囲む枠
function ringAt(c, name, camv, x, y, w, h, tIn, tOut){ var p = scr(camv[0], camv[1], camv[2], x, y); return ring(c, name, p[0], p[1], w * 2 * camv[2], h * 2 * camv[2], tIn, tOut); }
var PANEL = [1440, 800, 1], LISTV = [1440, 400, 1];
function buildS4(name, dur, o){
  var c = comp(name, dur);
  bgSolid(c);
  // オフィス（頭上の ✉・未読の数）→ 一覧の api-builder をクリック
  var of = still(c, SRC.sOffice, 0, o.tApi);
  ring(c, "RING_UNREAD", 1845, 129, 150, 36, o.tUnread, o.tApi - 0.1);
  var cur = cursor(c);
  span(cur, o.tCur, o.tApi + 0.6);
  keys(pos(cur), [[o.tCur, [1150, 700]], [o.tApi - 0.25, [1734, 377]]]);
  clickFx(c, 1734, 377, o.tApi - 0.1);
  // api-builder の詳細 → パネルへ寄る
  var api = still(c, SRC.sApi, o.tApi, o.tCr || dur);
  var z = o.tApi + 0.2, zz = z + 0.8;
  camKeys(api, [[z, 960, 540, 0.5], [zz, PANEL[0], PANEL[1], 1]]);
  var r = o.rings;
  for (var i = 0; i < r.length; i++) ringAt(c, "RING_" + r[i][0], PANEL, r[i][1], r[i][2], r[i][3], r[i][4], zz + r[i][5], zz + r[i][6]);
  chip(c, "詳細パネル", zz, dur);
  if (o.tCr) {
    // 一覧へ戻って code-reviewer をクリック → 完了報告（次にしてほしいこと）
    keys(pos(api), [[o.tCr - 1.0, cam(PANEL[0], PANEL[1], 1)], [o.tCr - 0.4, cam(LISTV[0], LISTV[1], 1)]]);
    var ci = scr(LISTV[0], LISTV[1], 1, 1734, 207);
    var cur2 = cursor(c);
    span(cur2, o.tCr - 0.9, o.tCr + 0.5);
    keys(pos(cur2), [[o.tCr - 0.9, [1300, 800]], [o.tCr - 0.2, ci]]);
    clickFx(c, ci[0], ci[1], o.tCr - 0.1);
    var cr = still(c, SRC.sCr, o.tCr, dur);
    keys(pos(cr), [[o.tCr, cam(LISTV[0], LISTV[1], 1)], [o.tCr + 0.7, cam(PANEL[0], PANEL[1], 1)]]);
    scl(cr).setValue([100, 100]);
    ringAt(c, "RING_RESULT", PANEL, 1731, 809, 330, 32, o.tCr + 0.9, dur - 0.1);
  }
  for (var t = 0; t < o.telops.length; t++) telop(c, o.telops[t][0], o.telops[t][1], o.telops[t][2]);
  return c;
}

// ---------- 場面 5: レポート画面（全員の報告 → 許可待ちだけ） ----------
var REPV = [480, 330, 1]; // 左上（絞り込みの欄と報告の本文）
function buildS5(){
  var c = comp("S5_REPORTS", 6);
  bgSolid(c);
  var a = still(c, SRC.sCr, 0, 1.0);
  var cur = cursor(c);
  span(cur, 0, 1.1);
  keys(pos(cur), [[0, [1300, 500]], [0.75, [273, 27]]]);
  clickFx(c, 273, 27, 0.85);
  var all = still(c, SRC.sRepAll, 1.0, 3.9);
  camKeys(all, [[1.1, 960, 540, 0.5], [1.8, REPV[0], REPV[1], 1]]);
  var ci = scr(REPV[0], REPV[1], 1, 156, 84), cr = scr(REPV[0], REPV[1], 1, 318, 84);
  var cur2 = cursor(c);
  span(cur2, 2.3, 4.5);
  keys(pos(cur2), [[2.3, [900, 700]], [2.9, ci], [3.35, ci], [3.7, cr]], false);
  clickFx(c, ci[0], ci[1], 3.0);
  clickFx(c, cr[0], cr[1], 3.8);
  var warn = still(c, SRC.sRepWarn, 3.9, 6);
  camKeys(warn, [[3.9, REPV[0], REPV[1], 1]]);
  chip(c, "レポート画面", 1.8, 3.9);
  chip(c, "許可待ちだけを表示", 4.0, 6);
  telop(c, "全員の報告を、あとから一覧で", 0.3, 5.85);
  return c;
}

// ---------- 場面 6: 好きなキャラ → ドット絵 → まばたき・歩行 → オフィスへ ----------
function label(c, str, x, y, tIn, tOut){ var t = text(c, str, {size: 38, color: C_ACC, pos: [x, y], name: "LBL_" + str}); span(t, tIn, tOut); fadeInOut(t, tIn, tOut, 0.3); return t; }
function arrow(c, x, y, tIn, tOut){ var t = text(c, "▶", {size: 60, color: C_ACC, pos: [x, y], name: "ARROW"}); span(t, tIn, tOut); fadeInOut(t, tIn, tOut, 0.3); keys(pos(t), [[tIn, [x - 30, y]], [tIn + 0.4, [x, y]]]); return t; }
function buildS6(){
  var c = comp("S6_CHARACTER", 11);
  bgSolid(c);
  var T1 = 5.3; // 比較の終わり
  // 背景のカード
  var cards = [[360, "好きな画像", 0.2], [960, "ドット絵", 1.4], [1560, "まばたき・歩行", 2.6]];
  for (var i = 0; i < 3; i++) {
    var cd = rect(c, "CARD" + i, 520, 700, {fill: C_BG2, stroke: hex("#5a3a24"), sw: 2, round: 18, pos: [cards[i][0], 470]});
    span(cd, cards[i][2], T1); fadeInOut(cd, cards[i][2], T1, 0.3);
    label(c, cards[i][1], cards[i][0], 170, cards[i][2], T1);
  }
  // 元の画像（写真・イラスト）
  var o = c.layers.add(SRC.orig);
  span(o, 0.2, T1); scl(o).setValue([56, 56]); pos(o).setValue([360, 520]);
  var m = o.property("ADBE Mask Parade").addProperty("ADBE Mask Atom");
  var sh = new Shape(); sh.vertices = [[262, 80], [762, 80], [762, 1000], [262, 1000]]; sh.closed = true;
  m.property("ADBE Mask Shape").setValue(sh);
  fadeInOut(o, 0.2, T1, 0.3);
  arrow(c, 660, 500, 1.2, T1);
  // ドット絵（4 倍）
  var d = c.layers.add(SRC.dFront);
  span(d, 1.4, T1); pos(d).setValue([960, 500]); fadeInOut(d, 1.4, T1, 0.3);
  arrow(c, 1260, 500, 2.4, T1);
  // まばたき・歩行の 3 コマ（3 倍）。順に明るくして「連続」を見せる
  var fr = [[SRC.dBlink, "まばたき"], [SRC.dWalk1, "歩行1"], [SRC.dWalk2, "歩行2"]];
  for (var j = 0; j < 3; j++) {
    var x = 1560 + (j - 1) * 150;
    var f = c.layers.add(fr[j][0]);
    span(f, 2.6 + j * 0.25, T1); pos(f).setValue([x, 500]);
    opa(f).expression = "var t = time - inPoint; var a = Math.min(1, t / 0.3); var k = Math.floor((time - 3.6) / 0.35) % 3; var on = (time < 3.6) ? 1 : (k == " + j + " ? 1 : 0.45); var o = (outPoint - time) < 0.3 ? (outPoint - time) / 0.3 : 1; a * on * o * 100;";
    var lt = text(c, fr[j][1], {size: 26, color: C_CREAM, pos: [x, 760], name: "FRL" + j});
    span(lt, 2.6 + j * 0.25, T1); fadeInOut(lt, 2.6 + j * 0.25, T1, 0.3);
  }
  // オフィスの空席へ（素材 0.5〜12.5 秒を残りの長さに縮める。デザイン部屋と休憩所に寄る）
  var nc = c.layers.add(SRC.newc);
  var sp = (c.duration - (T1 - 0.3)) / 12; // 伸縮率（素材 12 秒分をこの長さに縮める）
  nc.stretch = sp * 100;
  nc.startTime = (T1 - 0.3) - 0.5 * sp;
  nc.inPoint = T1 - 0.3; nc.outPoint = c.duration;
  camKeys(nc, [[T1 - 0.3, 978, 568, 1]]);
  keys(opa(nc), [[T1 - 0.3, 0], [T1 + 0.1, 100]], false);
  chip(c, "新しく導入したキャラ", T1 + 0.2, c.duration);
  telop(c, "好きなキャラクターを、あなたのエージェントに", 0.3, c.duration - 0.2);
  return c;
}

// ---------- 場面 7: 導入のやり方 ----------
function buildS7(){
  var c = comp("S7_SETUP", 4);
  bgSolid(c);
  var off = footage(c, SRC.office, 18);
  var cur = cursor(c);
  span(cur, 0.3, 4);
  keys(pos(cur), [[0.3, [1150, 720]], [1.4, [427, 27]]]);
  ring(c, "RING_SETUP", 427, 27, 140, 46, 1.0, 1.8);
  clickFx(c, 427, 27, 1.65);
  var m = still(c, SRC.sSetup, 1.8, 4);
  telop(c, "導入方法は、こちらのボタンに記載されています", 0.3, 3.85);
  return c;
}

// ---------- 場面 8: クレジット ----------
function buildEnd(name, dur, o){
  var c = comp(name, dur);
  bgSolid(c);
  var lg = c.layers.add(SRC.logo);
  pos(lg).setValue([W / 2, o.logoY]);
  keys(opa(lg), [[0, 0], [0.5, 100]], false);
  keys(scl(lg), [[0, [92, 92]], [0.6, [100, 100]]]);
  var sub = text(c, "Claude Code のエージェントを、ドット絵のオフィスで可視化", {size: 38, color: C_CREAM, pos: [W / 2, o.logoY + 120], name: "SUB"});
  fadeInOut(sub, 0.3, null, 0.4);
  if (o.walkers) {
    for (var i = 0; i < 8; i++) {
      var x = W / 2 + (i - 3.5) * 140;
      for (var k = 0; k < 2; k++) {
        var l = c.layers.add(SRC.cr[i][k]);
        pos(l).setValue([x, 640]);
        opa(l).expression = "var a = Math.min(1, Math.max(0, (time - 0.6 - " + (i * 0.06) + ") / 0.3)); (Math.floor(time * 4 + " + i + ") % 2 == " + k + " ? 100 : 0) * a;";
      }
    }
  }
  if (o.credit) {
    var cr = text(c, "個人で企画・設計・開発・検証", {size: 40, color: C_ACC, pos: [W / 2, 820], name: "CREDIT"});
    fadeInOut(cr, 1.0, null, 0.4);
  }
  if (o.telop) telop(c, o.telop, o.tIn, o.tOut);
  return c;
}

// ---------- 組み立て ----------
R.step("scenes");
R.step("TERM_CORE"); var TERM_CORE = buildTermCore();
R.step("S1"); var S1 = buildS1("S1_PROBLEM", 4, 0.4, 3.85);
R.step("S2"); var S2 = buildS2("S2_IDEA", 4, {termFrom: 4, shrink: [0.5, 1.5], tIn: 1.3, tOut: 3.85});
R.step("S3"); var S3 = buildS3("S3_OFFICE", 10, {footFrom: 4, telop: "誰が何をしているか、ひと目で", tIn: 0.3, tOut: 9.85});
R.step("S3B"); var S3B = buildS3b();
// 詳細パネルの枠: [名前, CSS 中心 x, y, 幅, 高さ, 寄り終わりからの開始, 終了]（stills/v2_boxes.json）
R.step("S4"); var S4 = buildS4("S4_DETAIL", 13, {tUnread: 0.3, tCur: 0.9, tApi: 2.0, tCr: 9.0, rings: [
  ["TASK", 1731, 687, 340, 30, 0.3, 2.0],
  ["PERM", 1731, 714, 340, 30, 2.0, 3.9],
  ["TODAY", 1731, 810, 345, 96, 3.9, 4.9],
  ["PAST", 1731, 917, 345, 124, 4.2, 4.9]
], telops: [["見逃しても、ここで全部分かる", 0.3, 4.9], ["何を待っているか、次に何をするか", 5.1, 12.85]]});
R.step("S5"); var S5 = buildS5();
R.step("S6"); var S6 = buildS6();
R.step("S7"); var S7 = buildS7();
R.step("S8"); var S8 = buildEnd("S8_CREDIT", 5, {logoY: 330, walkers: true, credit: true, telop: "Agent Village — 個人制作", tIn: 0.8, tOut: 4.9});

function sequence(name, list){
  var c = P.items.addComp(name, W, H, 1, 1, FPS);
  var t = 0, i;
  for (i = 0; i < list.length; i++) t += list[i].duration;
  c.duration = t;
  c.bgColor = C_BG;
  t = 0;
  for (i = 0; i < list.length; i++) {
    var l = c.layers.add(list[i]);
    l.startTime = t;
    t += list[i].duration;
  }
  return c;
}
R.step("main");
var MAIN = sequence("MAIN_60s", [S1, S2, S3, S3B, S4, S5, S6, S7, S8]);
R.log("MAIN duration=" + MAIN.duration);

// 短縮版（15 秒）: オフィスで働く様子 5 → 詳細パネル 7 → ロゴ 3
R.step("short");
R.step("SH1"); var SH1 = buildS3("SH1_OFFICE", 5, {footFrom: 5.5, telop: "エージェントの仕事が、ひと目で分かる", tIn: 0.3, tOut: 4.9});
R.step("SH2"); var SH2 = buildS4("SH2_DETAIL", 7, {tUnread: 0.2, tCur: 0.3, tApi: 1.2, rings: [
  ["PERM", 1731, 714, 340, 30, 0.2, 2.4],
  ["TODAY", 1731, 810, 345, 96, 2.4, 4.9],
  ["PAST", 1731, 917, 345, 124, 2.8, 4.9]
], telops: [["見逃した報告も、ここで分かる", 0.3, 6.9]]});
R.step("SH3"); var SH3 = buildEnd("SH3_END", 3, {logoY: 440, walkers: false, credit: false, telop: "Agent Village — 個人制作", tIn: 0.4, tOut: 2.95});
var SHORT = sequence("SHORT_15s", [SH1, SH2, SH3]);
R.log("SHORT duration=" + SHORT.duration);

// ---------- レンダーキュー ----------
R.step("render queue");
new Folder(RENDER).create();
var outs = [[MAIN, "agent_village_main"], [SHORT, "agent_village_short"]];
for (var q = 0; q < outs.length; q++) {
  var rq = P.renderQueue.items.add(outs[q][0]);
  try { rq.applyTemplate("最良設定"); } catch (e) { R.log("RS template: " + e.message); }
  var om = rq.outputModule(1);
  // AVI（ロスレス圧縮）は 2GB で切れるため「PNG シーケンス」（この環境では PNG 圧縮の QuickTime f.mov になる）。finish.sh で MP4 にする
  R.pickTemplate(om, ["PNG シーケンス", "PNG Sequence"]);
  new Folder(RENDER + outs[q][1]).create();
  om.file = new File(RENDER + outs[q][1] + "/f_[#####].png");
  R.log("OM file=" + om.file.fsName);
}
new Folder(ROOT + "video").create();
R.saveAs(AEP);
