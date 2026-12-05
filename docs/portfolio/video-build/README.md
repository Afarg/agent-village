# ポートフォリオ動画の制作手順（16a-portfolio-video-brief.md・改訂版 v2）

完成品: `../video/agent_village_main.mp4`（60 秒）・`../video/agent_village_short.mp4`（15 秒）。1920x1080・30fps・H.264・無音。
v2（2026-10-25）は「オフィスで働く風景 → 吹き出しは一瞬 → 詳細パネル・レポート画面で全部分かる」の構成。

## 作り直す順
1. `node setup_demo.cjs` … 撮影用のデモプロジェクト（`../demo/online-shop`・`blog-site`）を作る。agents_app 本体のデータは触らない
2. `node seed_past.cjs` … 過去の作業（昨日・一昨日）の報告履歴を書く。**サーバー起動より前に**行う（レポート画面は取り込んだ順に並ぶため）
3. サーバー起動（ポート 4180。本体の登録ファイル・~/.claude は使わない）
   `PORT=4180 AGENT_VILLAGE_REGISTRY_FILE=D:/app/agents_app/docs/portfolio/demo/_registry/projects.json AGENT_VILLAGE_USER_CLAUDE_DIR=D:/app/agents_app/docs/portfolio/demo/_userclaude node server/src/index.js --target D:/app/agents_app/docs/portfolio/demo/online-shop`
4. 録画 `node record.cjs office_v2`（`scenarios.cjs`。今日の報告は state.cjs が録画中に書く）→ 続けて同じサーバーのまま `node stills2.cjs`（詳細パネル・レポート画面の 2 倍静止画と `stills/v2_boxes.json`）
   - 場面 6 の `new_character`・場面 7 の `setup_modal.png`・ロゴ（`logo.cjs`）は v1 の素材をそのまま使っている
5. `bash upscale.sh` … ドット絵を整数倍に拡大（ニアレストネイバー）して `../video-assets/ae/` へ。`char_original.png`（元のイラスト）だけは手で置いたもの
6. `bash /d/Booth/marketing/tools/ae/ae_run/ae_run.sh build_av.jsx --out logs --timeout 900` … `../video/agent_village_portfolio.aep` を作る（1 場面 = 1 コンポ S1〜S8、MAIN_60s・SHORT_15s）
7. `aerender.exe -project ...agent_village_portfolio.aep` → `bash finish.sh`

## 注意
- 報告履歴（`agents/logs/*.ndjson`）に書くのは、実際のフックが残すものだけ（開始しました／許可待ち: ツール名／完了時の要約）。
- 詳細パネルの「未読」はブラウザの localStorage。録画・静止画では過去の作業を既読にしてから撮る（`seed_past.cjs` の `setReadMarks`）。
- サーバーは報告履歴をメモリに持つ。履歴を消して撮り直すときは、サーバーを止めて 1 からやり直す。
- AE の書き出し設定（最良）は拡大を補間するため、ドット絵は素材の段階で整数倍にしておき、AE では 50% / 100% で止める。
- 「ロスレス圧縮」（AVI）は 2GB で切れる。「PNG シーケンス」はこの環境では PNG 圧縮の QuickTime（f.mov）になる。
- headless Chrome の screencast は deviceScaleFactor を無視して 1920x1080 で届く（UI の拡大は 2 倍の静止画で行う）。
