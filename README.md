# Agent Village

Claude Code のサブエージェント群を、ピクセルアート風の「村（オフィス）」でキャラクターとして可視化するローカルダッシュボード。`.claude/agents/*.md`（サブエージェント定義）と `agents/state/*.json`（実行時の状態、Claude Code の hooks から書き込まれる）を読み取り、各エージェントを1体のドット絵キャラクターとしてブラウザ上にリアルタイム表示する。

**現在のバージョン**: 0.1.0（開発版・フェーズ② 2-6d まで実装済み。詳細は [`docs/design/09-ai-office-redesign.md`](docs/design/09-ai-office-redesign.md) の実装ステップ表）

> A local dashboard that visualizes Claude Code sub-agents as pixel-art characters wandering a Game Boy–style "village". It watches each agent's live state (written via Claude Code hooks) and streams updates to the browser over SSE. Idle agents wait in a break room; working agents occupy a role-appropriate room, with progress logs shown as chat bubbles.

## これは何に使うか（用途）

- Claude Code で複数のサブエージェントを並行運用しているとき、「今どのエージェントが何をしているか」をターミナルのログではなく一目で把握したいとき。
- 権限待ち（`PermissionRequest`）で止まっているエージェントを見逃さず、素早く気づきたいとき。
- 開発の様子をチームや視聴者に「見せる」用途（配信・デモ・社内共有など）。

## 実際の画面

**Before**: hooksが無い状態だと、エージェントの状況は `agents/state/*.json` の生ログを都度確認するしかない。

```json
{
  "agentId": "agent-creator",
  "status": "working",
  "task": { "title": "PDF抽出エージェントの新規作成", "progress": 0.2 },
  "log": [{ "ts": "2026-07-30T06:59:43.381Z", "level": "info", "text": "既存エージェント一覧を確認中…" }]
}
```

**After**: `npm start` して開いたダッシュボード。部屋ごとに分かれたオフィスにキャラクターが配置され、右側の一覧（部屋ごとにまとめて開閉）でエージェントの状態（作業中/待機中/割当済み）が一目で分かる。作業中は部屋の上に進捗ログの吹き出しがリアルタイムに表示される（下図は `npm run demo` のダミーデータで撮影）。

![Agent Village dashboard screenshot](docs/images/dashboard.png)

## 図解: システム構成

```mermaid
flowchart LR
    AGENTS[".claude/agents/*.md\n(サブエージェント定義)"] -->|chokidarで監視| SRV["server/\n(Node/Express)"]
    STATE["agents/state/*.json\n(実行時状態)"] -->|chokidarで監視| SRV
    HOOKS["Claude Code hooks\nSubagentStart / SubagentStop\n/ PermissionRequest"] -->|状態を書き込み| STATE
    SRV -->|"GET /api/events (SSE)"| BROWSER["ブラウザ (Phaser 3)"]
    BROWSER --> VILLAGE["ドット絵キャラクターが\n部屋を移動・吹き出しで進捗表示"]
```

## 図解: エージェント1体の状態遷移

```mermaid
stateDiagram-v2
    [*] --> 休憩所
    休憩所 --> 作業部屋: SubagentStart
    作業部屋 --> 許可待ち: PermissionRequest
    許可待ち --> 作業部屋: 許可/拒否
    作業部屋 --> 完了演出: SubagentStop
    完了演出 --> 休憩所: 5秒後に自動遷移
```

## 特徴

- **エージェント = キャラクター**: 待機中は休憩所に、作業中は役職に応じた部屋に配置され、進捗ログをチャット吹き出しで表示する。
- **リアルタイム更新**: Node.js のローカルサーバーがファイル（`.claude/agents/`・`agents/state/`）を [chokidar](https://github.com/paulmillr/chokidar) で監視し、Server-Sent Events でブラウザへ配信する。
- **Claude Code hooks 連携**: `SubagentStart` / `SubagentStop` / `PermissionRequest` の各 hook から状態ファイルを書き込むことで、実際のサブエージェントの動きをそのまま可視化する（`bin/agent-village-hook.js`）。
- **どのプロジェクトでも動く**: `agent-village` を1個のCLIコマンドとして起動すると、実行時のカレントディレクトリを自動的に監視対象（ターゲットルート）にする。このツール自体（インストールルート）と監視対象プロジェクト（ターゲットルート）は別プロジェクトでもよい。
- **ドット絵アートスタイル**: ポケモン金銀（GBC）期を基準にした見下ろし型・タイルグリッド・4方向スプライトのレトロなビジュアル（`docs/design/01-visual-concept.md`）。
- **AIオフィス風の部屋**: 床・壁・敷物・家具・壁飾りをレイヤーで組み立てる暖色・木目調のモダンオフィス。部品ごとに差し替え可能で、画像のアップロードにも対応（`docs/design/09-ai-office-redesign.md`）。
- **デスクトップ向け16:9レイアウトと全画面表示**: 横長の部屋配置を追加（モバイル用の配置も残している。`docs/design/14-desktop-layout.md`）。
- **操作待ちの一覧と、画面からの許可・拒否**: 全プロジェクトの許可待ち・質問・次の指示待ちを1か所で見られる。設定でオンにすると、内容を確かめてその場で許可・拒否でき、Claude からの質問への回答や計画の承認・修正依頼もできる（初期設定はオフ）。ダッシュボードの端末で動いている会話なら、一覧からその端末のタブを開ける（`docs/design/19`）。
- **状況サマリーとブラウザ通知**: 許可待ち・エラー・未読を優先して表示し、気づきやすくする。
- **一覧の部屋ごとグループ化と「応答なし？」表示**: 長く更新のない「作業中」のエージェントを検知する（しきい値は設定可。`docs/design/13-room-groups-and-stale.md`）。
- **未読の報告管理と機械用ログ**: 報告を作業（コンテキスト）ごとにまとめ、既読管理・永続履歴を持つ（`docs/design/08`・`12`）。レポート画面のタイムラインで、誰がいつ作業していたかを横棒で見られる（`docs/design/18`）。
- **「構成」画面**: プロジェクトのエージェント・スキル・コマンド・MCP・プラグイン・フック・権限・CLAUDE.md を読み取り専用で一覧表示（秘密情報は伏せる）。用語にマウスを乗せると説明が出る（`docs/design/10`・`15`）。
- **プロジェクト切替と同時表示**: 登録した複数プロジェクトを、起動したまま切り替えられる。ヘッダーの下のタブに各プロジェクトの作業中・操作待ちの数が出て、ブラウザのタブごとに別のプロジェクトを開ける。待ち受けは `127.0.0.1` に限定（`docs/design/11-project-switcher.md`・`19`）。
- **メインの会話もキャラクターに**: Claude Code の会話そのものも、★付きのキャラクターとしてフリー部屋（作業中）か休憩所（指示待ち）に出る（`docs/design/19` §6.3）。
- **フリー部屋と「部屋未設定」の知らせ**: 名前や説明から働く部屋を決められないエージェントはフリー部屋で働き、状況バー・一覧・詳細に「部屋未設定」と出る。その場で部屋を選べる。フリー部屋と休憩所は削除できない。Claude Code に最初からある Explore・Plan なども、作業中は一時的なキャラクターとして出る（`docs/design/21` §7）。
- **部屋の割り振りと導入の手順**: 説明文から決めた部屋には「🔍 要確認」が付き、「部屋」タブの「🗂 部屋の割り振り」で全員の部屋を表で見直してまとめて決められる（表から部屋も足せる）。「導入のやり方」は最初に「新しく始める／すでに使っている」を選び、それぞれの手順（フック・部屋の割り振り・`.gitignore` の案内など）を示す（`docs/design/21` §8）。
- **標準のエージェントとスキルの同梱**: 「導入のやり方」の「② エージェントとスキル」から、企画・調査・実装・レビュー・テストの5体と、引き継ぎ（handoff）・繰り返しの作業をスクリプトにする（repeat-to-script）スキルを、日本語か英語で入れられる。同じ名前のものは上書きしない。Anthropic 公式スキルの入れ方も案内する（`starter/`、`docs/design/21` §10.2）。
- **標準のキャラクター**: アプリに同梱したビジネスキャラ（`starter/characters/`）を、定義に `look: <名前>` と書いたエージェントの見た目に使う。メインの会話（★）は最初からビジネスキャラ（b）で、プロジェクトごとに画像・アニメーションを差し替えられる。どちらも「色の人形にする」を選べば服の色を選べる（`docs/design/21` §9.2・§10）。
- **見た目の調整**: エージェントと会話の服の色・働く部屋、会話の名前を詳細欄から変えられる（定義ファイルは書き換えない）。ターミナルの文字の大きさと配色（黒・紺・白）も選べる（`docs/design/19` §7.2）。
- **「導入のやり方」モーダル**: ヘッダーのボタンから、フックの自動設定とキャラクター導入の手順を案内する（`docs/design/15-setup-guide-and-glossary.md`）。
- **カスタムキャラクター画像の取り込み**: [img_to_pixcel_app](https://github.com/Afarg/img_to_pixcel_app)（写真→ピクセルキャラ変換）と [ani_convert_app](https://github.com/Afarg/ani_convert_app)（まばたき・歩行差分生成）と組み合わせることで、任意の画像から作ったキャラクターをエージェントの見た目として差し替えられる。

## パイプライン全体像

このツールは3プロジェクトから成るパイプラインの最終段（表示側）。

```
① img_to_pixcel_app          ② ani_convert_app              ③ agents_app (this repo)
   写真 → ピクセルキャラ変換   →   まばたき・歩行差分生成    →   ダッシュボードで表示
```

## 使い方

### インストールと起動

```bash
npm install
npm start          # 監視対象は実行時のカレントディレクトリ
```

`npm start` を実行したディレクトリの `.claude/agents/*.md` が自動的に監視対象になる。別プロジェクトを監視したい場合は `--target` オプションで指定する。

```bash
node server/src/index.js --target "/path/to/your/project"
```

デモ用のダミーデータで動作を見たい場合:

```bash
npm run demo
```

### ダッシュボードから Claude Code に指示を出す（ターミナル）

ダッシュボードの中で、いつもの `claude`（対話モード）と PowerShell / zsh を動かせる。ターミナルで操作するのと同じことがすべてでき、出した指示に合わせて村のキャラクターも動く（`docs/design/17-dashboard-terminal.md`）。

1. 起動時にログへ表示される **`?token=` 付きの URL** で開く（`agent-village` コマンドなら自動で開く）。一度開けば 30 日間はトークンなしの URL でよい。
2. ヘッダーの **⌨** ボタン →「ターミナル機能を ON にする…」（初期設定は OFF）。
3. ⌨ ボタンや、タブ列の「＋」から「新しい会話」「前回の会話の続き」「PowerShell（Mac は zsh）」を開く。

- 「会話」「エージェント」「部屋」はどれもタブで、**ドラッグで村の下のパネルと右のサイドバーの間を移動できる**（右クリックでも移動できる）。配置はブラウザに保存される。
- ブラウザを閉じても会話は動き続け、開き直すと続きが表示される。止めるときは ⌨ →「終了…」で「すべて終了する」を選ぶ。
- 待ち受けは `127.0.0.1` のみ。トークン・接続元（Origin/Host）の確認で、他のサイトや他の PC からは使えない。Claude のログイン情報はこのアプリでは扱わない。
- 対応 OS は Windows と macOS（macOS は自動テストのみで、実機での確認はまだ）。

### Claude Code の hooks と連携させる（推奨）

**最も簡単な方法**: ダッシュボード右上付近の「導入のやり方」ボタン（フックが未設定のプロジェクトを開くと自動で開く）から、ボタン一つで監視対象プロジェクトの `.claude/settings.local.json`（または `settings.json`）にフックを書き足せる。

手動で設定する場合は以下のとおり。これを設定しないと「誰がいるか」の一覧表示にしかならない。設定すると、実際のサブエージェント実行に連動してキャラクターが自動で動く。監視対象プロジェクトの `.claude/settings.json`（またはローカルのみなら `settings.local.json`）に以下を追記する（`<agent-village-path>` は本リポジトリをクローンしたパスに置き換える）。

```jsonc
{
  "hooks": {
    "SubagentStart": [
      { "matcher": "", "hooks": [{ "type": "command", "command": "node \"<agent-village-path>/bin/agent-village-hook.js\"" }] }
    ],
    "SubagentStop": [
      { "matcher": "", "hooks": [{ "type": "command", "command": "node \"<agent-village-path>/bin/agent-village-hook.js\"" }] }
    ],
    "PermissionRequest": [
      { "matcher": "", "hooks": [{ "type": "command", "command": "node \"<agent-village-path>/bin/agent-village-hook.js\"" }] }
    ]
  }
}
```

この3つで、キャラクターの動きと許可待ちの吹き出しが使える。「操作待ち」の一覧と画面からの許可・拒否には、ほかに6つのフックと待ち時間の指定が要るので、上のボタンで導入する（導入済みの場合も、同じボタンで更新できる）。

詳細な導入手順・トラブルシューティングは `docs/manual-install-guide.md`（要点版）または `docs/setup.md`（詳細版）を参照。

### 主なAPI

| メソッド・パス | 内容 |
|---|---|
| `GET /api/snapshot` | 現在の全エージェント・部屋の状態を1回取得 |
| `GET /api/rooms` | 部屋定義の取得 |
| `GET /api/events` | 状態変化をリアルタイム配信する SSE エンドポイント |
| `GET /api/config` | 「構成」画面用のプロジェクト構成（エージェント・スキル・フック等） |
| `GET /api/reports` / `GET /api/reports/contexts` / `GET /api/reports/timeline` / `POST /api/reports/unread` | 報告の履歴・作業ごとのまとめ・期間内の作業・既読管理 |
| `GET /POST /api/setup/hooks` | フックの導入状況の確認・自動設定 |
| `GET /api/attention`、`POST /api/attention/:requestId/answer`、`POST /api/attention/dismiss`、`PUT /api/approvals/settings` | 操作待ちの一覧、許可・拒否、一覧から消す、承認の設定 |
| `GET /PUT /api/village-settings` | 村の設定（応答なし？のしきい値、ログの保存場所など） |
| `GET /POST /DELETE /api/projects`、`POST /api/projects/switch`、`GET /api/projects/tabs` | 監視対象プロジェクトの登録・削除・切替（移動先の URL を返す）、タブの件数 |
| `/api/p/<pid>/…`、`/assets/p/<pid>/…` | 上の API と差し替え画像を、起動時以外の登録済みプロジェクトに対して使う（`pid` はパスから求めた12文字。`/api/…` は起動時のプロジェクト） |
| `GET /api/decor`、`POST /DELETE /api/decor/:category`、`PUT /DELETE /api/rooms/:roomId/decor` | 部屋の部品ライブラリと、部屋ごとの部品の組み合わせ |
| `POST /api/agents/:agentId/reset-idle`、`GET /api/agents/:agentId/investigate` | 「応答なし？」のリセット・調査 |
| `PATCH /api/agents/:agentId/name` | エージェントの表示名を変更 |
| `GET /api/looks`、`PUT /api/agents/:agentId/look`、`PUT /api/sessions/:sessionId/look` | 選べる服の色、エージェントの服の色・働く部屋、会話の名前・服の色・作業する部屋 |
| `POST /api/agents/:agentId/sprite` | キャラクター画像を差し替え |
| `POST /api/agents/:agentId/animation` | まばたき・歩行のアニメーション画像一式を登録 |
| `PATCH /POST /DELETE /api/rooms` | 部屋の追加・編集・削除 |
| `POST /DELETE /api/rooms/:roomId/tile` | 部屋の背景タイル差し替え |

## 技術スタック

- Node.js / Express（ローカルサーバー、`server/`）
- chokidar（ファイル監視） / Server-Sent Events（リアルタイム配信）
- Phaser 3（フロントエンドのゲーム描画、CDN経由で読み込み、`public/`）
- multer（画像アップロード）

## ドキュメント

| ドキュメント | 内容 |
|---|---|
| `docs/setup.md` | 導入手順（詳細版） |
| `docs/manual-install-guide.md` | 導入手順（要点版） |
| `docs/operations-guide.md` | 運用ガイド |
| `docs/system-architecture.md` | システムアーキテクチャ |
| `docs/project-status.md` | プロジェクト全体の現状・引き継ぎ（前段パイプライン①②の経緯が中心） |
| `docs/design/` | 設計ドキュメント（01〜21）。ビジュアル・状態モデル・フック・AIオフィス化（09）・構成画面（10）・プロジェクト切替（11）・未読報告（12）・部屋グループ（13）・デスクトップ配置（14）・導入ガイドと用語説明（15）・ダッシュボード内ターミナル（17）・タイムライン（18）・操作待ちと承認（19）・Windows 向けの商品化（20、方針のみ）・同梱スキルと部屋の割り当て（21） |

## 既知の課題・改善計画

今後の予定: 全体の検証（2-7）の手動確認。

現状の課題と修正方針は [`IMPROVEMENTS.md`](IMPROVEMENTS.md) にまとめている。
