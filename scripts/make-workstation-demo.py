#!/usr/bin/env python3
"""Create labelled synthetic workstation clips from the versioned engine fixtures.

The center pixels, including the two engine probe regions, come from the
original encoded fixtures. An 8.27 Hz or 11.43 Hz synthetic tone is generated
for its corresponding optical signal. Sound is simulated, not a recording.
"""
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
out = root / 'frontend' / 'workstation' / 'demo'
out.mkdir(parents=True, exist_ok=True)

# Keep the drawn frame clear of the original A and B probe rectangles.
frame = ','.join([
    'drawbox=x=0:y=0:w=iw:h=7:color=0x253443:t=fill',
    'drawbox=x=0:y=89:w=iw:h=7:color=0x253443:t=fill',
    'drawbox=x=0:y=7:w=14:h=82:color=0x344758:t=fill',
    'drawbox=x=146:y=7:w=14:h=82:color=0x344758:t=fill',
    'drawbox=x=14:y=44:w=132:h=8:color=0x344758:t=fill',
    'drawtext=font=DejaVu Sans:text=SIMULATED TEST:fontcolor=white:fontsize=5:x=4:y=1',
    'drawtext=font=DejaVu Sans:text=A:fontcolor=white:fontsize=7:x=4:y=20',
    'drawtext=font=DejaVu Sans:text=B:fontcolor=white:fontsize=7:x=4:y=67',
])
for name, frequency in [('before', 8.27), ('after', 11.43)]:
    subprocess.run([
        'ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
        '-i', str(root / 'test' / 'fixtures' / 'engine' / f'{name}.webm'),
        '-f', 'lavfi', '-i', f'aevalsrc=0.20*cos(2*PI*{frequency}*t):s=48000:d=2',
        '-map', '0:v:0', '-map', '1:a:0', '-vf', frame,
        '-c:v', 'libvpx-vp9', '-row-mt', '1', '-threads', '2', '-deadline', 'realtime',
        '-cpu-used', '5', '-crf', '10', '-b:v', '0', '-pix_fmt', 'yuv420p',
        '-c:a', 'libopus', '-b:a', '48k', '-shortest', str(out / f'synthetic-{name}.webm')
    ], check=True)
