#!/usr/bin/env bash
set -euo pipefail
out=test/fixtures/verification
mkdir -p "$out"
encoder=${SONOPHASE_X264_FFMPEG:-ffmpeg}
# A rotated MP4 with B-frame reorder and an AAC track whose edit begins after video.
"$encoder" -hide_banner -loglevel error -y \
  -f lavfi -i 'testsrc2=size=160x90:rate=24:duration=2' \
  -itsoffset 0.275 -f lavfi -i 'sine=frequency=311:sample_rate=48000:duration=1.6' \
  -c:v libx264 -pix_fmt yuv420p -g 24 -bf 2 -x264-params b-adapt=0 -c:a aac "$out/av-unrotated.mp4"
ffmpeg -hide_banner -loglevel error -y -display_rotation 90 -i "$out/av-unrotated.mp4" -c copy "$out/av-rotated.mp4"
rm "$out/av-unrotated.mp4"
# Intentionally discard timestamp-indexed frames without replacing their times.
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i 'testsrc2=size=160x90:rate=24:duration=2' \
  -f lavfi -i 'sine=frequency=311:sample_rate=48000:duration=2' \
  -vf "select='not(eq(mod(n,5),2))'" -fps_mode vfr -c:v libvpx-vp9 -c:a libopus "$out/vfr-vp9-opus.webm"
for media in "$out/av-rotated.mp4" "$out/vfr-vp9-opus.webm"; do
  ffprobe -v error -select_streams v:0 -show_frames -show_streams \
    -show_entries 'frame=best_effort_timestamp_time,pict_type:stream=has_b_frames,codec_name:stream_side_data=rotation' \
    -of json "$media" > "${media%.*}.ffprobe.json"
done
"$encoder" -hide_banner -i "$out/av-rotated.mp4" -map 0:v:0 -vf showinfo -an -f null - 2>&1 |
  sed -nE 's/.*n:[[:space:]]*([0-9]+).*pts_time:[[:space:]]*([^[:space:]]+).*type:([IPB]).*/\1,\2,\3/p' > "$out/av-rotated.decode.csv"
test "$(awk -F, '$3 == "B" {n++} END {print n+0}' "$out/av-rotated.decode.csv")" -gt 0
