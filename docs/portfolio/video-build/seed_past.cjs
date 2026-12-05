// 過去の作業（昨日・一昨日）の報告履歴を書く。報告画面は取り込んだ順に並ぶので、サーバーを起動する前に実行する
// node setup_demo.cjs && node seed_past.cjs → サーバー起動 → node record.cjs office_v2 → node stills2.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { make, DEMO } = require('./state.cjs');

const ago = (h, m = 0) => new Date(Date.now() - (h * 60 + m) * 60000).toISOString();
const MARK_FILE = path.join(DEMO, '_read_mark.txt');

// 過去の作業（昨日・一昨日）。報告の中身は実際のフックが残すものに合わせる
const PAST = {
  'api-builder': [
    [[30, 10], [29, 52], '在庫APIの不具合を修正しました。在庫数がマイナスにならないようにしています', null],
    [[21, 40], [21, 5], '商品APIを実装しました。テストの追加をお願いします', [21, 22, 'Bash']],
  ],
  'code-reviewer': [[[22, 30], [22, 12], 'PR #41 レビュー完了。問題なし、マージできます', null]],
  'test-runner': [[[23, 0], [22, 41], 'テスト 32件中 2件失敗。注文の金額計算を確認してください', null]],
  'frontend-dev': [[[20, 15], [19, 30], 'トップページのレイアウトを直しました。スマホ表示の確認をお願いします', null]],
  researcher: [[[25, 0], [24, 20], '決済サービス3社を比較しました。表は docs/payment.md にあります', null]],
  'doc-writer': [[[26, 10], [25, 40], '利用ガイドの画面写真を差し替えました', null]],
  'deploy-ops': [[[24, 30], [24, 25], '本番環境は正常です。エラーは0件でした', null]],
  planner: [[[27, 0], [26, 45], '来週の作業を6件に分けて、各担当に割り振りました', null]],
};

// 過去の作業は既読にする（ブラウザの既読の印 = エージェントごとの最後に読んだ時刻）。ページを開いたあとに呼ぶ
async function setReadMarks(page) {
  const cut = fs.readFileSync(MARK_FILE, 'utf8').trim();
  await page.evaluate(async (cut) => {
    const cur = await (await fetch('/api/projects')).json();
    const key = String(cur.current?.path || '').toLowerCase();
    const snap = await (await fetch('/api/snapshot')).json();
    const marks = {};
    for (const a of snap.agents) marks[a.agentId] = cut;
    localStorage.setItem('agentVillage.readMarks', JSON.stringify({ [key]: marks }));
  }, cut);
  await page.reload({ waitUntil: 'networkidle2' });
}

if (require.main === module) {
  const shop = make('online-shop');
  for (const [id, list] of Object.entries(PAST)) {
    list.forEach(([start, end, text, perm], i) => {
      const taskId = 'past-' + id + '-' + i;
      shop.report(id, 'info', '開始しました', taskId, ago(...start));
      if (perm) shop.report(id, 'warn', '許可待ち: ' + perm[2], taskId, ago(perm[0], perm[1]));
      shop.report(id, 'result', text, taskId, ago(...end));
    });
  }
  fs.writeFileSync(MARK_FILE, new Date().toISOString());
  console.log('past reports written');
}
module.exports = { setReadMarks };
