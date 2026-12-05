#!/usr/bin/env bash
# ドット絵の素材をニアレストネイバーで整数倍に拡大して ../video-assets/ae/ へ置く（AE では 50% / 100% でだけ使う）
# bash upscale.sh   （OUT=別の場所 bash upscale.sh で出力先を変えられる）
# char_original.png（元のイラスト 1024x1024）は手で置いたもの。このスクリプトでは作らない
set -euo pipefail
. /d/Booth/marketing/tools/config.sh
P=/d/app/agents_app/docs/portfolio
OUT=${OUT:-$P/video-assets/ae}
mkdir -p "$OUT"
# 録画 1920x1080 → 3840x2160
for n in office_v2 office_main new_character; do
  "$FFMPEG" -y -loglevel error -i "$P/video-assets/$n.mp4" -vf scale=3840:2160:flags=neighbor -c:v libx264 -crf 12 -pix_fmt yuv420p "$OUT/${n}_2x.mp4"
done
# キャラ画像 128x128 → 後から入る designer は 4 倍・3 倍、クレジットの 8 体（cr0〜cr7）は 2 倍
# planner（agent-creator）は正面の歩行コマがないので、クレジットでは designer を代わりに入れている
python - "$P/demo/online-shop/assets/custom/characters" "$OUT" <<'PY'
import sys
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
up = lambda f, k, dst: Image.open(f).convert('RGBA').resize((128 * k, 128 * k), Image.NEAREST).save(dst)
d = src + '/designer/'
up(d + 'front.png', 4, out + '/d_front_4x.png')
for v in ['blink', 'walk1', 'walk2']:
    up(d + f'front_{v}.png', 3, out + f'/d_front_{v}_3x.png')
cast = ['deploy-ops', 'code-reviewer', 'frontend-dev', 'designer', 'test-runner', 'researcher', 'api-builder', 'doc-writer']
for i, slug in enumerate(cast):
    for v in ['walk1', 'walk2']:
        up(f'{src}/{slug}/front_{v}.png', 2, f'{out}/cr{i}_front_{v}.png')
PY
ls -la "$OUT"
