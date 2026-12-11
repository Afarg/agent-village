# 標準キャラクター20体：残りの生成プロンプト集（Nano Banana / Adobe Firefly 用、2026-12-11）

共通ルールは `business-characters-generation-prompts.md` の §0.1（基本ルール）と §0.2（まばたきとの相性の追加ルール）を**毎回先頭に付ける**。アングル表（正面は必須、斜め左右は推奨、横・後ろは任意）とファイル名も同じ。デザイン仕様（固定文）は5アングルすべてに全文入れる。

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
```
a 2.5-head-tall chibi character, young male office engineer, short neat light
brown hair (smooth flat shading), vivid teal-green eyes, wearing a light gray
vest over a white dress shirt with sleeves rolled to the elbows, a plain
dark green necktie, dark gray slacks, brown dress shoes, no glasses, no facial
hair, calm friendly expression
```
## B2 ビジネス男性：経理・事務（濃紺の髪）
```
a 2.5-head-tall chibi character, businessman, short tidy dark navy-blue hair
(smooth flat shading), vivid amber-orange eyes, wearing a beige business suit
with a white dress shirt and a plain brown necktie, dark brown dress shoes,
no glasses, no facial hair, calm polite expression
```
## B3 ビジネス男性：部長・年配（白髪まじりの黒）
```
a 2.5-head-tall chibi character, senior male manager, short slicked-back
salt-and-pepper hair (dark gray, smooth flat shading, no busy texture), vivid
blue eyes, wearing a dark brown three-piece suit (jacket, vest, trousers)
with a white dress shirt and a plain dark green necktie, black dress shoes,
no glasses, no facial hair, calm dignified expression
```
## B4 ビジネス女性：受付・広報（金髪ポニーテール）
```
a 2.5-head-tall chibi character, young businesswoman, blonde hair tied in a
simple low ponytail (smooth flat shading, hair does not extend past the
shoulders), vivid violet eyes, wearing a light gray skirt suit (blazer and
knee-length skirt) over a white blouse, plain black low-heel shoes,
no glasses, calm friendly expression
```
## B5 ビジネス女性：企画（黒髪ストレート）
```
a 2.5-head-tall chibi character, businesswoman, straight shoulder-length
black hair (smooth flat shading), vivid amber eyes, wearing a white blouse,
a light blue cardigan, beige wide trousers, plain brown low-heel shoes,
no glasses, calm professional expression
```
## B6 ビジネス女性：リーダー（ピンクブラウンのショート）
```
a 2.5-head-tall chibi character, female team leader, short pixie-cut
pinkish-brown hair (smooth flat shading), vivid green eyes, wearing a
burgundy blazer and black trousers over a plain light gray top, plain black
low-heel shoes, no glasses, calm confident expression
```

## C1 カジュアル男性・冬：ダウンジャケット
```
a 2.5-head-tall chibi character, casual young man in winter clothes, short
dark brown hair partly covered by a plain mustard-yellow knit beanie, vivid
blue eyes, wearing a puffy red down jacket (zipped), dark blue jeans, brown
winter boots, gray knit gloves, no glasses, no facial hair, calm cheerful
expression
```
## C2 カジュアル男性・夏：アロハシャツ
```
a 2.5-head-tall chibi character, casual young man in summer clothes, short
black hair (smooth flat shading), vivid orange eyes, wearing a short-sleeve
light blue Hawaiian shirt with a simple large white flower pattern, khaki
knee-length shorts, simple navy sandals, no glasses, no facial hair, calm
relaxed expression
```
## C3 カジュアル女性・冬：ダッフルコートと耳あて
```
a 2.5-head-tall chibi character, casual young woman in winter clothes,
shoulder-length light brown hair (smooth flat shading), vivid blue eyes,
white fluffy earmuffs, wearing a knee-length camel duffle coat with toggle
buttons, a plain red scarf, black tights, brown short boots, no glasses,
calm gentle expression
```
## C4 カジュアル女性・夏：麦わら帽子とワンピース
```
a 2.5-head-tall chibi character, casual young woman in summer clothes,
chin-length black bob hair (smooth flat shading), vivid amber eyes, a plain
straw hat with a blue ribbon, wearing a sleeveless white sundress that ends
at the knees, simple tan sandals, no glasses, calm cheerful expression
```
## C5 カジュアル女性・夏：Tシャツとショートパンツ（スポーティ）
```
a 2.5-head-tall chibi character, sporty young woman in summer clothes,
auburn hair in a short high ponytail (smooth flat shading), vivid green eyes,
wearing a plain yellow short-sleeve T-shirt, denim shorts, white sneakers,
a white sports cap worn forward, no glasses, calm energetic expression
```

## A1 動物：二足歩行の猫（茶色と白）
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
- business の §5 と同じ（瞳と髪の色相がはっきり違う・塗りが単純・頭身が極端でない）
- 冬の3体／夏の3体で、季節がひと目でわかるか
- 猫は柄（縞・ぶち）が細かくなっていないか（まばたき検出の誤りの元）
