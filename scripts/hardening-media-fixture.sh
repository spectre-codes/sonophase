#!/usr/bin/env bash
set -euo pipefail

fixture=test/fixtures/media/long-vfr-1080p.webm
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i 'testsrc2=size=1920x1080:rate=60:duration=6' \
  -f lavfi -i 'aevalsrc=0.22*sin(2*PI*(301*t+40*t*t))+0.16*sin(2*PI*(1237*t+27*t*t)):s=48000:d=6' \
  -vf "select='not(eq(mod(n,13),4))'" -fps_mode vfr \
  -c:v libvpx-vp9 -threads 2 -row-mt 1 -deadline realtime -cpu-used 8 -g 60 -crf 32 -b:v 3M -maxrate 5M -bufsize 5M \
  -c:a libopus -b:a 96k "$fixture"
ffprobe -v error -select_streams v:0 -show_frames \
  -show_entries frame=best_effort_timestamp_time -of csv=p=0 "$fixture" > "${fixture%.*}.decode.csv"
