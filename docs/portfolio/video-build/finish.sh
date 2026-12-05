#!/usr/bin/env bash
# aerender の PNG 圧縮 QuickTime（render/<名前>/f.mov） → 配信用 MP4（H.264・無音・30fps）＋確認用のコマ一覧
# bash finish.sh
set -euo pipefail
. /d/Booth/marketing/tools/config.sh
V=/d/app/agents_app/docs/portfolio/video
R=$V/render
mkdir -p "$R/_checks"
for n in main short; do
  dir="$R/agent_village_${n}"
  out="$V/agent_village_${n}.mp4"
  "$FFMPEG" -y -loglevel error -i "$dir/f.mov" -map 0:v:0 -an -dn -map_metadata -1 -c:v libx264 -preset slow -crf 16 -pix_fmt yuv420p -movflags +faststart "$out"
  "$FFPROBE" -v error -show_entries stream=codec_name,width,height,r_frame_rate,nb_frames:format=duration -of compact "$out"
  "$FFMPEG" -y -loglevel error -i "$out" -vf "fps=1,scale=480:-1,tile=6x10" -frames:v 1 "$R/_checks/${n}_contact.png"
done
ls -la "$V"/*.mp4
