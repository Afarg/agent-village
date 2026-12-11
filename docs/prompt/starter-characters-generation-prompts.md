# 標準キャラクター20体：残りの生成プロンプト集（Nano Banana / Adobe Firefly 用、2026-12-11）

共通ルールは `business-characters-generation-prompts.md` の §0.1（基本ルール）と §0.2（まばたきとの相性の追加ルール）を**毎回先頭に付ける**。アングル表（正面は必須、斜め左右は推奨、横・後ろは任意）とファイル名も同じ。デザイン仕様（固定文）は5アングルすべてに全文入れる。

## 生成の設定（Firefly の Nano Banana）

| 項目 | 設定 | 理由 |
|---|---|---|
| アスペクト比 | **1:1（正方形）** | 既存8体と同じ。共通ルールの `square image` と合う。横長は被写体が小さくなり、縦長は既存8体と体の大きさがそろわない |
| 解像度 | **1024×1024（1K）** | 既存8体と同じ。ドット絵では 64〜128px まで縮めるので、2K・4K にしても仕上がりは変わらず、背景除去が遅くなるだけ。512 以下は顔・目が粗くなり、まばたきの目の検出がしにくい |
| 枚数 | 1キャラにつき、正面（必須）＋斜め左・斜め右（推奨）。横・後ろは任意 | 斜めがあると、歩くときの向きが増える |

## 保存場所とファイル名（次の工程・引き継ぎ用）

生成した画像は、キャラごとのフォルダに**次の名前で**保存する（Firefly の長いファイル名のままにしない）。

```
img/starter/<キャラID>/front.png            正面（必須）
img/starter/<キャラID>/diagonal_left.png    斜め左（推奨）
img/starter/<キャラID>/diagonal_right.png   斜め右（推奨）
img/starter/<キャラID>/side.png             横向き（任意）
img/starter/<キャラID>/back.png             後ろ向き（任意）
```

### 生成した画像の下ごしらえ（背景を消して切り抜く）

生成した画像は、景色の背景・床の影・効果線（動きの線）が入ることがあるので、ドット絵にする前に下ごしらえする。元の画像は `img/starter/<キャラID>/original/front.png` に残し、下ごしらえした画像を `front.png` にする。

- 背景を消す: rembg の **isnet-anime** モデル（アニメ調のキャラ向け）。img_to_pixcel_app 標準の u2netp は、肌の色が背景に近いと脚・足が消えることがあった（casual-character-d で確認、`docs/error_log.md`）
- 床の影・キャラから離れた欠片（影・草・効果線）を消す
- 無地の明るいグレー（232,232,232）の 1024×1024 に、キャラの高さが 65% になるように中央に置く
- 最後に、img_to_pixcel_app の背景除去と正面立ちの判定（幅/高さ 0.75 以下）を通るか確かめる
- 背景を透明にした切り抜き `front_cutout.png` も保存する（ドット絵はこちらから作る。下の①）

```powershell
cd img_to_pixcel_app
.venv\Scripts\python.exe -I ..\docs\prompt\tools\prepare_source_cut.py ..\img\starter <確認用の出力フォルダ> isnet-anime --write
.venv\Scripts\python.exe ..\docs\prompt\tools\prepare_source_clean.py ..\img\starter
.venv\Scripts\python.exe ..\docs\prompt\tools\prepare_source_check.py ..\img\starter
```

`--write` を付けると、`original/front.png` がなければ元の画像をそこへ移してから `front.png` を書き換える（2回目以降は `original/` から作り直す）。斜め・横・後ろの画像を足すときは、スクリプトのファイル名（`front.png`）を変えて同じ手順で行う。

そのあとの工程（2026-12-12 に12体ぶん完了。手順とスクリプトは `docs/prompt/tools/`）:

| 工程 | 入力 | 出力（保存先） | コマンド（`D:\app\agents_app` から） |
|---|---|---|---|
| ① ドット絵 | `img/starter/<キャラID>/front_cutout.png` | `img/starter/<キャラID>/pixel/`（`front.png`・`front.pre.png`・`manifest.json`。img_to_pixcel_app の書き出しと同じ形） | `cd img_to_pixcel_app` → `.venv\Scripts\python.exe ..\docs\prompt\tools\pixelize_starter.py ..\img\starter <確認用フォルダ> [キャラID ...]` |
| ② まばたき・歩行 | `img/starter/<キャラID>/pixel/` | `starter/characters/<キャラID>/`（`anim-manifest.json`・`front.png`・`front_blink.png`・`front_walk1.png`・`front_walk2.png`） | `cd ani_convert_app` → `.venv\Scripts\python.exe ..\docs\prompt\tools\animate_starter.py ..\img\starter ..\starter\characters [キャラID ...]` |
| ③ アイコン | `starter/characters/<キャラID>/front.png` | `assets/custom/characters/icon/<キャラID>.png`（頭と肩、128px） | `img_to_pixcel_app\.venv\Scripts\python.exe docs\prompt\tools\make_icons.py starter\characters assets\custom\characters\icon <キャラID ...>` |
| ④ 標準エージェントへの割り当て | — | `starter/<ja\|en>/agents/*.md` の `look:` | 手で書き換える（tester を business-character-e にして、a の重なりをなくした） |

①〜③の決めごと（キャラを足すときも同じにする）:

- **① ドット絵**: 代表設定は grid 128・colors 10・output 128（`docs/project-status.md` §11.5）。casual-character-d だけ colors 12（10 だと黒髪の半分が麦わら帽子と同じ茶色になる。スクリプトの `COLORS`）。CLAUDE.md の12パターン（grid 32/64/128 × colors 8/10 × output 64/128）も毎回変換し、12体×12パターンすべて完走・形の崩れなしを確認済み
  - 入力は下ごしらえの切り抜き（`front_cutout.png`）。img_to_pixcel_app の背景除去（u2netp）をもう一度通すと、グレーの背景で白い服（casual-character-d のワンピース）が消えるため。そのあとの工程（切り出し・縮小・減色・輪郭）はアプリのものをそのまま使う
  - 切り抜きの半透明は「不透明か透明か」にしてから使う（半透明のままだと減色の色選びがずれ、茶色の猫がオリーブ色、黒いズボンが緑になった）
- **② まばたき**: 目の中心を ani_convert_app の手動指定（`ani_convert_app/data/eye_overrides/<キャラID>.json`）に保存し、そのうえで目の範囲（スクリプトの `EYE_BOXES`、128px の画像上の座標）を肌の色で塗り、まつ毛の色で閉じた目の線を1本引く。アプリの標準のまばたきは 6×6px で、このキャラたちの大きな目（8〜10px）では目のふちが残るため。アプリ本体は変えていない（既存キャラの見た目を変えないため）
  - 確認: 目にしか使われていない色が、まばたきの画像の目のまわりに1画素も残っていないこと、目のまわり以外が1画素も変わっていないことを、12体とも数えて確認済み
- **② 歩行**: 人間はアプリの標準（片足を前に出す）。猫だけは足を動かすと丸い胴が腰の線で切れるので、全身が 3px・1px 上がる小さなジャンプにした（スクリプトの `HOP`）
- **③ アイコン**: `front.png` の頭の上 2px から 64×64 を切り出し、ぼかさずに 2 倍（128px）。既存の8体と同じ作り方（中心は ±1px 違うことがある）

## キャラIDと進み具合（ここを更新していく）

| 記号 | キャラID | 内容 | 生成 | ドット絵 | アニメ | アイコン |
|---|---|---|---|---|---|---|
| B1 | `business-character-e` | ビジネス男性・若手エンジニア（明るい茶髪）。標準エージェント tester の見た目 | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| B2 | `business-character-f` | ビジネス男性・経理（濃紺の髪） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| B3 | `business-character-g` | ビジネス男性・部長（白髪まじり） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| B4 | `business-character-h` | ビジネス女性・受付（金髪ポニーテール） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| B5 | `business-character-i` | ビジネス女性・企画（黒髪ストレート） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| B6 | `business-character-j` | ビジネス女性・リーダー（ピンクブラウン） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| C1 | `casual-character-a` | カジュアル男性・冬（ダウンジャケット） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| C2 | `casual-character-b` | カジュアル男性・夏（アロハシャツ） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| C3 | `casual-character-c` | カジュアル女性・冬（ダッフルコート） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| C4 | `casual-character-d` | カジュアル女性・夏（麦わら帽子） | ✅（正面・下ごしらえ済み） | ✅（colors 12） | ✅ | ✅ |
| C5 | `casual-character-e` | カジュアル女性・夏（スポーティ） | ✅（正面・下ごしらえ済み） | ✅ | ✅ | ✅ |
| A1 | `animal-character-cat` | 動物・茶白の二足歩行の猫 | ✅（正面・下ごしらえ済み） | ✅ | ✅（歩行はジャンプ） | ✅ |

既存の8体: `business-character-a〜d`（ビジネス）、`test-character-a`（魔法使い）・`b`（巫女）・`c`（マフラーの少年＝冬）・`d`（クマ）。元画像は `img/imgs1/`・`img/imgs2/`。

## 20体の内訳

| 区分 | 体数 | すでにあるもの | 今回作るもの |
|---|---|---|---|
| ビジネス 男性 | 5 | business-a・b | **B1〜B3** |
| ビジネス 女性 | 5 | business-c・d | **B4〜B6** |
| カジュアル 男性 | 4 | test-a（魔法使い）・test-c（マフラーのパーカー少年＝冬） | **C1（冬）・C2（夏）** |
| カジュアル 女性 | 4 | test-b（巫女） | **C3（冬）・C4（夏）・C5（夏）** |
| 動物 | 2 | test-d（クマ） | **A1（猫）** |

※ agent-creator は数に入れない（パックに入れない）。手元の8体を除くと **12体** になる（ご指示の「11体」と1体ずれます。1体減らす場合は C5 を外す想定）。

---

## B1 ビジネス男性：若手エンジニア（明るい茶髪）
保存先: `img/starter/business-character-e/`
```
a 2.5-head-tall chibi character, young male office engineer, short neat light
brown hair (smooth flat shading), vivid teal-green eyes, wearing a light gray
vest over a white dress shirt with sleeves rolled to the elbows, a plain
dark green necktie, dark gray slacks, brown dress shoes, no glasses, no facial
hair, calm friendly expression
```
## B2 ビジネス男性：経理・事務（濃紺の髪）
保存先: `img/starter/business-character-f/`
```
a 2.5-head-tall chibi character, businessman, short tidy dark navy-blue hair
(smooth flat shading), vivid amber-orange eyes, wearing a beige business suit
with a white dress shirt and a plain brown necktie, dark brown dress shoes,
no glasses, no facial hair, calm polite expression
```
## B3 ビジネス男性：部長・年配（白髪まじりの黒）
保存先: `img/starter/business-character-g/`
```
a 2.5-head-tall chibi character, senior male manager, short slicked-back
salt-and-pepper hair (dark gray, smooth flat shading, no busy texture), vivid
blue eyes, wearing a dark brown three-piece suit (jacket, vest, trousers)
with a white dress shirt and a plain dark green necktie, black dress shoes,
no glasses, no facial hair, calm dignified expression
```
## B4 ビジネス女性：受付・広報（金髪ポニーテール）
保存先: `img/starter/business-character-h/`
```
a 2.5-head-tall chibi character, young businesswoman, blonde hair tied in a
simple low ponytail (smooth flat shading, hair does not extend past the
shoulders), vivid violet eyes, wearing a light gray skirt suit (blazer and
knee-length skirt) over a white blouse, plain black low-heel shoes,
no glasses, calm friendly expression
```
## B5 ビジネス女性：企画（黒髪ストレート）
保存先: `img/starter/business-character-i/`
```
a 2.5-head-tall chibi character, businesswoman, straight shoulder-length
black hair (smooth flat shading), vivid amber eyes, wearing a white blouse,
a light blue cardigan, beige wide trousers, plain brown low-heel shoes,
no glasses, calm professional expression
```
## B6 ビジネス女性：リーダー（ピンクブラウンのショート）
保存先: `img/starter/business-character-j/`
```
a 2.5-head-tall chibi character, female team leader, short pixie-cut
pinkish-brown hair (smooth flat shading), vivid green eyes, wearing a
burgundy blazer and black trousers over a plain light gray top, plain black
low-heel shoes, no glasses, calm confident expression
```

## C1 カジュアル男性・冬：ダウンジャケット
保存先: `img/starter/casual-character-a/`
```
a 2.5-head-tall chibi character, casual young man in winter clothes, short
dark brown hair partly covered by a plain mustard-yellow knit beanie, vivid
blue eyes, wearing a puffy red down jacket (zipped), dark blue jeans, brown
winter boots, gray knit gloves, no glasses, no facial hair, calm cheerful
expression
```
## C2 カジュアル男性・夏：アロハシャツ
保存先: `img/starter/casual-character-b/`
```
a 2.5-head-tall chibi character, casual young man in summer clothes, short
black hair (smooth flat shading), vivid orange eyes, wearing a short-sleeve
light blue Hawaiian shirt with a simple large white flower pattern, khaki
knee-length shorts, simple navy sandals, no glasses, no facial hair, calm
relaxed expression
```
## C3 カジュアル女性・冬：ダッフルコートと耳あて
保存先: `img/starter/casual-character-c/`
```
a 2.5-head-tall chibi character, casual young woman in winter clothes,
shoulder-length light brown hair (smooth flat shading), vivid blue eyes,
white fluffy earmuffs, wearing a knee-length camel duffle coat with toggle
buttons, a plain red scarf, black tights, brown short boots, no glasses,
calm gentle expression
```
## C4 カジュアル女性・夏：麦わら帽子とワンピース
保存先: `img/starter/casual-character-d/`
```
a 2.5-head-tall chibi character, casual young woman in summer clothes,
chin-length black bob hair (smooth flat shading), vivid amber eyes, a plain
straw hat with a blue ribbon, wearing a sleeveless white sundress that ends
at the knees, simple tan sandals, no glasses, calm cheerful expression
```
## C5 カジュアル女性・夏：Tシャツとショートパンツ（スポーティ）
保存先: `img/starter/casual-character-e/`
```
a 2.5-head-tall chibi character, sporty young woman in summer clothes,
auburn hair in a short high ponytail (smooth flat shading), vivid green eyes,
wearing a plain yellow short-sleeve T-shirt, denim shorts, white sneakers,
a white sports cap worn forward, no glasses, calm energetic expression
```

## A1 動物：二足歩行の猫（茶色と白）
保存先: `img/starter/animal-character-cat/`
（§0.2 の「髪」は「毛」に読み替える。クマ（test-d）と同じく、ずんぐりしすぎない体型にする）
```
a 2.5-head-tall chibi cute cat character standing upright on two legs like a
person, brown and white fur (brown on the head, back and ears, white on the
face around the mouth, chest, belly and paws), simple flat fur shading with
no stripes or speckles, vivid green eyes clearly visible, small pink nose,
short brown tail, wearing a plain blue neckerchief only, arms relaxed down
at the sides, calm adorable expression
```

## 生成後のチェック
- 保存先のフォルダ名とファイル名が上の表どおりか（`front.png` など）。保存したら、上の進み具合の表の「生成」を ✅ にする
- business の §5 と同じ（瞳と髪の色相がはっきり違う・塗りが単純・頭身が極端でない）
- 冬の3体／夏の3体で、季節がひと目でわかるか
- 猫は柄（縞・ぶち）が細かくなっていないか（まばたき検出の誤りの元）
