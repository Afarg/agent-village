# 20. Windows 向けの商品化（パッケージ化とデスクトップアイコン）

- ステータス: **方針を決定（2026-12-10）。アイコン画像と、開発版のデスクトップアイコン起動（§8）は実装済み。インストーラーなど商品化の本体は未実装**
- 決定: まずは **Node を同梱し、いつものブラウザで画面を開く形**（§3 の案 A）で商品にする。専用ウィンドウ（§5 の Tauri 2 ＋ Node 同梱）は、将来の拡張の候補として記録しておく。
- 関連: `04-multi-project-integration.md`（インストールルートとターゲットルート）、`11-project-switcher.md`（登録リスト）、`15-setup-guide-and-glossary.md`（フックの自動設定）、`17-dashboard-terminal.md`（合言葉・ターミナル・ブラウザを閉じたときの動き）、`19-multi-project-and-approval.md`

## 1. 要望（2026-12-10）

Windows で商品として扱えるようにパッケージ化し、デスクトップのアイコンから起動できるようにしたい。アイコン画像は Adobe Firefly で作る。

## 2. 決めたこと

| 項目 | 決定 | 理由 |
|---|---|---|
| 画面 | いつものブラウザで開く | このアプリは「手元のサーバー＋ブラウザ」で作られていて、合言葉、ブラウザを閉じたときの確認（17 §6.3）、端末機能もこれが前提。今の機能を削らずに商品にできる |
| 実行環境 | Node（`node.exe`）を同梱する | お客様の PC に Node がなくても動く。同梱する版は自分で選べるので、最新の Node を使える |
| 配り方 | インストーラー（Inno Setup を第一候補） | デスクトップとスタートメニューのアイコン、アンインストール、アイコン画像の設定ができる |
| 専用ウィンドウ | 今は作らない。将来の候補は Tauri 2 ＋ Node 同梱（§5） | ユーザーの判断（2026-12-10）。拡張するときのために比較と理由を残す |

## 3. 案 A: Node 同梱＋ブラウザ（採用）

お客様から見た動き:

1. インストーラー（例: `AgentVillage-Setup.exe`）を実行すると、デスクトップとスタートメニューにアイコンができる。
2. アイコンをダブルクリックすると、裏でサーバーが起動し、合言葉付きの URL でいつものブラウザが開く。黒いコンソール画面は出さない。
3. すでに動いていれば、2つ目は起動せず、動いている画面を開くだけにする（`server.json` で判断できる）。
4. 「アプリ」の一覧から普通にアンインストールできる。

サイズの目安は約50〜80MB（大半は Node）。

## 4. 必要な作業（どの案でも 1〜3 は共通）

| # | 作業 | 内容・理由 |
|---|---|---|
| 1 | データの置き場所 | 今はインストール先の `.agent-village`。インストール先（Program Files）は書き込めないので、`%LOCALAPPDATA%\AgentVillage` にする。切り替えの仕組み（`AGENT_VILLAGE_DATA_DIR`、`AGENT_VILLAGE_REGISTRY_FILE`、`AGENT_VILLAGE_TERMINAL_SETTINGS_FILE`）はすでにある。合言葉のファイルも同じ場所へ |
| 2 | プロジェクトを指定しない起動 | 今は「起動した場所＝監視するプロジェクト」（`--target` かカレントディレクトリ）。アイコンからの起動では、前回開いたプロジェクトを開くか、最初の画面で選んでもらう。起動時のプロジェクト（`home`）を持たない状態の扱いを決める |
| 3 | フックが同梱の Node を使う | 「導入のやり方」（`hookSetup.js`）が書き込むフックは `node <パス>/bin/agent-village-hook.js`。お客様の PC に Node がないと動かず、キャラクターが動かない。同梱した `node.exe` の絶対パスを書き込む。インストール先が変わったとき（更新・移動）に、古いパスのフックを「更新が必要」と表示して直せるようにする |
| 4 | 起動用プログラム | 二重起動の確認 → 起動 → ブラウザで開く。コンソールを出さない（例: 小さな起動用 exe、または `wscript` 経由） |
| 5 | インストーラー | Inno Setup。デスクトップとスタートメニューのアイコン、アンインストール（データ `%LOCALAPPDATA%\AgentVillage` を消すかどうかを聞く）、`.ico` の設定 |
| 6 | 終了の手段 | 画面を閉じてもサーバーは残る。今ある「終了…」メニューに加えて、通知領域（タスクバー右下）のアイコンから終了できると親切（案 A では別途作る必要がある） |
| 7 | コード署名 | 署名のない exe は「Windows によって PC が保護されました」と警告が出る。フレームワークでは解決しない。証明書の費用と、個人で取得できるかを事前に調べる |
| 8 | 販売用の整え | 利用条件（ライセンス）、販売用の説明書、無料版と有料版の分け方（以前からの残り） |

進める場所: 本番版（`agent-village-pro`）。ただし 1〜3 は開発版にも役立つので、開発版で作って本番版へ取り込む方針（開発版＝`agents_app`、本番版＝`agent-village-pro`）に合わせる。

## 5. 将来の候補: 専用ウィンドウ（2026-12-10 時点の比較）

「最新の Node が使える・拡張しやすい・安全・無料」を条件に比べた。

| | Tauri 2 ＋ Node 同梱 | Electron | 案 A（Node 同梱＋ブラウザ） | NW.js |
|---|---|---|---|---|
| 最新の Node | ◎ 同梱する版を選べる | △ Electron に入っている版に固定。最新版より遅れがち | ◎ | △ |
| 画面 | 専用ウィンドウ（Windows 標準の WebView2） | 専用ウィンドウ（Chromium を同梱） | いつものブラウザ | 専用ウィンドウ |
| サイズの目安 | 約40〜70MB | 約150〜200MB | 約50〜80MB | 約150MB以上 |
| 安全 | ◎ 画面に許す操作を一つずつ指定する方式。WebView2 は Microsoft が自動で更新 | ○ 正しく設定すれば安全。Chromium の更新はアプリを出し直す必要がある | ○ 自分で作った仕組み（合言葉など）に頼る | △ 利用者が少なく更新も遅め |
| 拡張 | ◎ 通知領域のアイコン、二重起動の防止、署名付きの自動更新、インストーラー作成が公式の部品で揃う | ◎ 部品・情報が最も多い | △ ウィンドウやトレイは自作 | △ |
| 作る側の負担 | 開発 PC に Rust の道具が必要（お客様には不要） | JavaScript だけ | 最も少ない | 少なめ |
| 費用 | 無料 | 無料 | 無料 | 無料 |

専用ウィンドウにするなら **Tauri 2 ＋ Node 同梱** を第一候補とする。理由:

1. 今のサーバーを、選んだ版の `node.exe` で動かす（Tauri の「サイドカー」）。端末機能の部品 node-pty も今のまま動く（Electron では Electron 用に作り直しが要る）。
2. ウィンドウが `http://127.0.0.1:…` を開くだけなので、オフィス・ターミナル・操作待ちなどの機能は残る。
3. アプリが合言葉付きの URL を自分で開くので、お客様が URL を扱わなくて済む。
4. 画面からアプリ本体への操作は許可したものしか通らない。今回の使い方では何も許可しない設定にできる。
5. インストーラー、二重起動の防止、通知領域のアイコン、署名付きの自動更新が公式に揃う。

拡張するときの注意:

- WebView2 は Windows 10/11 に普通入っている。古い PC 向けにはインストーラーで入れる設定にする。Phaser と xterm.js は動く見込みだが、実機で確かめる。
- ブラウザを閉じたときの確認（17 §6.3）は、ウィンドウを閉じたときの動きとして作り直す。
- 案 A の作業 1〜3 はそのまま使える。4〜6 は Tauri の部品に置き換わる。
- 試作で確かめること: node-pty が同梱の Node で動くか、WebView2 で全機能が動くか、インストーラーとデスクトップアイコン。

## 6. アイコン画像（Adobe Firefly 用のプロンプト）

設定: 縦横比は正方形（1:1）、コンテンツの種類はアート、スタイルに「ピクセルアート」があれば選ぶ。英語のほうが細かい指示が通りやすい。

**案1（おすすめ）: 小さなオフィスの建物と人影**

```
A pixel art app icon of a cozy small office building at night, warm amber light glowing from its windows, three tiny pixel characters visible inside working at desks, simple bold silhouette, thick dark outline, limited warm palette of amber, honey orange and dark chocolate brown, clean flat background, centered composition with generous margin, readable at very small sizes, crisp pixels, no text, no letters, no logo, no watermark
```

**案2: キャラクター1人の顔**

```
A pixel art app icon of a friendly cartoon office worker character's face with a small headset, front view, big readable shapes, thick dark outline, warm palette of amber, cream and dark brown, plain solid background, centered with margin, simple enough to recognize at 16 pixels, crisp pixels, no text, no letters, no watermark
```

**案3: 家の形の中に人の印（いちばん単純）**

```
A minimal pixel art app icon: a small house shape with a glowing amber window and a tiny person silhouette in the doorway, bold geometric shapes, thick outline, two to four colors only (amber, cream, dark brown), plain background, centered, extremely readable at small sizes, no text, no watermark
```

注意:

- 16px に縮めても分かることを最優先にする。候補は縮小して見比べる。
- 背景を透明にするときは、作った後に Adobe Express などの「背景を削除」を使う。
- 1024px 以上の PNG から、`.ico`（16・24・32・48・64・128・256px を1つにまとめたもの）を作る。
- 既存のゲームの名前や作風をプロンプトに入れない（商品のアイコンなので、権利の面で避ける）。
- 色は画面の暖色（琥珀色 `#e8a33d`、こげ茶 `#2b1d14` 前後）に合わせる。

## 7. 未決定

- 起動用プログラムの作り方（小さな exe か、スクリプト経由か）
- コード署名の方法と費用
- 自動更新を案 A でどう扱うか（案 A では、新しいインストーラーを配る形が最も単純）
- 無料版と有料版の分け方、ライセンス
- ~~アイコン画像~~ → 決定（§8）

## 8. 実装済みのもの（2026-12-10）

### 8.1 アイコン画像（確定）

ユーザーが Firefly で作った画像（案2: ヘッドセットのキャラクターの顔）に決定。

- 元画像（1024×1024、四隅が白）から、**画像の端につながった白だけ**を透明にした。顔のクリーム色は白ではないので残る。角の境目のぼかしは、縁のこげ茶と白の混ざり具合から透明度を計算し、白っぽい縁が出ないようにした。
- 作ったファイル: `assets/icon/agent-village.ico`（16・24・32・48・64・128・256px をまとめたもの）、`assets/icon/agent-village-icon-1024.png`、`assets/icon/agent-village-icon-256.png`、ブラウザのタブのアイコン `public/favicon.png`（64px）。
- 元画像は `img/desktop_icon/`（git 管理外）。明るい背景・暗い背景の両方で、16px まで縮めて見えることを確かめた。

### 8.2 デスクトップアイコンからの起動（開発版）

インストーラーができるまでの間、開発版をデスクトップのアイコンから起動できるようにした。§4 の作業4（起動用プログラム）の先行実装で、商品版でもこの仕組みを使う。

- `bin/agent-village-desktop.vbs`: コンソール画面を出さずに、次の `agent-village-desktop.js` を動かす。
- `bin/agent-village-desktop.js`: すでにこのインストールのサーバーが動いていれば（`server.json` のポートに合言葉で確認）、そのページを合言葉付きで開くだけ。動いていなければ、サーバーを裏で起動する（サーバーがページを開く）。サーバーの出力はデータフォルダの `desktop-launch.log` に残す。`--target` で最初に表示するプロジェクトを指定する（省略するとこのフォルダ）。
- `bin/create-desktop-shortcut.ps1`: デスクトップに「Agent Village」のショートカット（アイコン付き）を作る。`-Target` で最初に表示するプロジェクトを指定できる。
- 今は PC に入っている Node を使う。商品版では同梱の `node.exe` に置き換える（§4 作業3）。
- 終了の手段はまだない（§4 作業6）。今はタスクマネージャーで `node.exe` を止める。

確認（使い捨てのデータフォルダ・ポート 4199）: 1回目は裏で起動してすぐ戻る、サーバーが応答する、`server.json` が書かれる、指定したプロジェクトを監視する、2回目は動いているページを合言葉付きで開くだけで2つ目は起動しない、の7項目すべて合格。
