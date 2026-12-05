// 録画シナリオ。時刻は録画開始からの秒。
'use strict';
const fs = require('fs');
const path = require('path');
const { make, DEMO } = require('./state.cjs');

const CAST = ['planner', 'code-reviewer', 'test-runner', 'frontend-dev', 'api-builder', 'researcher', 'doc-writer', 'deploy-ops'];
const shop = () => make('online-shop');
const LATE_MD = path.join(DEMO, 'online-shop', '.claude', 'agents', 'designer.md');

function removeLate() { if (fs.existsSync(LATE_MD)) fs.rmSync(LATE_MD); const st = path.join(DEMO, 'online-shop', 'agents', 'state', 'designer.json'); if (fs.existsSync(st)) fs.rmSync(st); }

// 全員が休憩所 → 作業開始 → 吹き出し → 許可待ち → 解除 → 完了
async function officeRun(c, S, { permission = true } = {}) {
  const plan = [
    [0.5, () => S.assign('planner', '今週の作業を整理')],
    [1.0, () => S.assign('frontend-dev', '商品一覧ページの実装')],
    [1.4, () => S.assign('api-builder', '注文APIの実装')],
    [1.8, () => S.assign('test-runner', '決済まわりのテスト')],
    [2.2, () => S.assign('code-reviewer', 'PR #42 のレビュー')],
    [2.6, () => S.assign('researcher', '決済サービスの比較調査')],
    [3.0, () => S.assign('doc-writer', '利用ガイドの更新')],
    [3.4, () => S.assign('deploy-ops', '本番環境の監視')],
    [3.2, () => S.work('planner', '今週のタスクを整理中…', 0.2)],
    [3.8, () => S.work('frontend-dev', '商品カードを作成中…', 0.2)],
    [4.4, () => S.work('api-builder', '注文データの形を設計中…', 0.15)],
    [5.0, () => S.work('test-runner', 'テストを実行中… 12/40', 0.3)],
    [5.6, () => S.work('code-reviewer', '差分を読んでいます…', 0.2)],
    [6.2, () => S.work('researcher', '決済APIの仕様を調査中…', 0.3)],
    [6.8, () => S.work('doc-writer', '画面写真を差し替え中…', 0.4)],
    [7.4, () => S.work('deploy-ops', 'サーバーの状態を確認中…', 0.5)],
    [9.0, () => S.work('frontend-dev', 'カートボタンを追加中…', 0.45)],
    [10.0, () => S.work('test-runner', 'テストを実行中… 28/40', 0.6)],
    [11.0, () => S.work('planner', '担当を割り振りました', 0.6)],
    [12.0, () => S.work('code-reviewer', '指摘を2件まとめています', 0.5)],
    [13.0, () => S.work('researcher', '比較表を作成中…', 0.6)],
  ];
  if (permission) {
    plan.push(
      [15.0, () => S.work('api-builder', 'npm install を実行したい', 0.3)],
      [15.3, () => S.permission('api-builder', 'Bash')],
      [17.0, () => S.work('frontend-dev', 'スマホ表示を調整中…', 0.7)],
      [19.0, () => S.done('test-runner', 'テスト 40件 すべて成功')],
      [26.0, () => S.work('api-builder', '許可されました。インストール中…', 0.5)],
    );
  }
  plan.sort((a, b) => a[0] - b[0]);
  for (const [t, f] of plan) { await c.at(t + (c.offset || 0)); f(); }
}

// v2: 許可待ちと完了報告を早めに起こす（場面3の10秒に収める）。報告履歴は state.cjs が書く
async function officeRunV2(c, S) {
  const plan = [
    [0.5, () => S.assign('planner', '今週の作業を整理')],
    [0.9, () => S.assign('frontend-dev', '商品一覧ページの実装')],
    [1.3, () => S.assign('api-builder', '注文APIの実装')],
    [1.7, () => S.assign('test-runner', '決済まわりのテスト')],
    [2.1, () => S.assign('code-reviewer', 'PR #42 のレビュー')],
    [2.5, () => S.assign('researcher', '決済サービスの比較調査')],
    [2.9, () => S.assign('doc-writer', '利用ガイドの更新')],
    [3.3, () => S.assign('deploy-ops', '本番環境の監視')],
    [4.4, () => S.work('planner', '今週のタスクを整理中…', 0.2)],
    [4.9, () => S.work('frontend-dev', '商品カードを作成中…', 0.2)],
    [5.4, () => S.work('code-reviewer', '差分を読んでいます…', 0.4)],
    [5.9, () => S.work('test-runner', 'テストを実行中… 12/40', 0.3)],
    [6.4, () => S.work('researcher', '決済APIの仕様を調査中…', 0.3)],
    [6.9, () => S.work('doc-writer', '画面写真を差し替え中…', 0.4)],
    [7.4, () => S.work('deploy-ops', 'サーバーの状態を確認中…', 0.5)],
    [8.4, () => S.work('api-builder', 'npm install を実行したい', 0.3)],
    [9.0, () => S.permission('api-builder', 'Bash')],
    [10.0, () => S.work('frontend-dev', 'カートボタンを追加中…', 0.45)],
    [11.0, () => S.done('code-reviewer', 'レビュー完了。指摘2件の修正をお願いします')],
    [12.5, () => S.work('planner', '担当を割り振りました', 0.6)],
    [13.5, () => S.work('researcher', '比較表を作成中…', 0.6)],
    [15.0, () => S.done('test-runner', 'テスト 40件 すべて成功')],
    [16.5, () => S.work('doc-writer', '手順書を見直し中…', 0.7)],
  ];
  plan.sort((a, b) => a[0] - b[0]);
  for (const [t, f] of plan) { await c.at(t + (c.offset || 0)); f(); }
}

module.exports = {
  // v2 の場面3・4・短縮版
  office_v2: {
    duration: 24,
    async before() { removeLate(); shop().resetAll(CAST, { keepLogs: true }); await new Promise((r) => setTimeout(r, 800)); },
    async setup(c) { await require('./seed_past.cjs').setReadMarks(c.page); await c.sleep(3000); },
    async run(c) { c.offset = 1.0; await officeRunV2(c, shop()); },
  },
  // A: オフィス全体（v1 の場面2・3・4）
  office_main: {
    duration: 32,
    async before() { removeLate(); shop().resetAll(CAST); await new Promise((r) => setTimeout(r, 800)); },
    async setup(c) { await c.sleep(3000); },
    async run(c) { c.offset = 1.0; await officeRun(c, shop()); },
  },
  // C: 後から導入したキャラが休憩所に現れ、空いているデザイン部屋へ歩いて働き始める（場面6の後半）
  new_character: {
    duration: 18,
    async before() {
      removeLate();
      const S = shop();
      const t = { planner: '担当を割り振りました', 'code-reviewer': '指摘を2件まとめています', 'test-runner': 'テストを実行中… 28/40', 'frontend-dev': 'カートボタンを追加中…', 'api-builder': '注文APIを実装中…', researcher: '比較表を作成中…', 'doc-writer': '画面写真を差し替え中…', 'deploy-ops': 'サーバーの状態を確認中…' };
      for (const id of CAST) { S.assign(id, '作業'); S.work(id, t[id], 0.5); }
      await new Promise((r) => setTimeout(r, 800));
    },
    async setup(c) { await c.sleep(9000); },
    async run(c) {
      const S = shop();
      await c.at(1.0);
      S.idle('designer');
      fs.copyFileSync(path.join(DEMO, 'late_designer.md'), LATE_MD);
      c.log('designer added');
      await c.at(4.0); S.assign('designer', 'トップページのデザイン');
      await c.at(5.0); S.work('designer', 'トップページを作成中…', 0.2);
      await c.at(11.0); S.work('designer', '配色を3案つくっています', 0.4);
    },
  },
};
module.exports.CAST = CAST;
