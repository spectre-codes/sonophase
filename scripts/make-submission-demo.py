#!/usr/bin/env python3
"""Generate two labelled, synthetic cantilever videos with simulated audio.

The mechanical housing is procedurally drawn. The arm surfaces reuse the
repository's synthetic optical fixtures. Audio is synthesized at each fixture's
nominal optical frequency. Timestamps are generated at 60 fps.
"""
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'frontend' / 'workstation' / 'demo'
WIDTH, HEIGHT, RATE, FRAMES = 640, 360, 60, 120
FONT = ImageFont.load_default(size=10)
SMALL = ImageFont.load_default(size=8)
rng = np.random.default_rng(390921)


def chassis():
    yy, xx = np.mgrid[:HEIGHT, :WIDTH]
    noise = rng.normal(0, 2.1, (HEIGHT, WIDTH))
    light = 15 + 6 * np.exp(-((xx - 300) ** 2 / 100000 + (yy - 100) ** 2 / 30000))
    base = np.clip(light + noise, 0, 255).astype(np.uint8)
    rgb = np.stack((base, base + 2, base + 4), axis=2)
    image = Image.fromarray(rgb, 'RGB')
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((35, 40, 605, 324), radius=10, fill=(29, 34, 38), outline=(84, 92, 96), width=2)
    draw.rounded_rectangle((46, 50, 594, 310), radius=5, fill=(17, 21, 24), outline=(53, 59, 63), width=2)
    for y in (96, 230):
        draw.rounded_rectangle((68, y - 23, 564, y + 35), radius=5, fill=(28, 33, 36), outline=(50, 56, 59))
        draw.line((77, y + 34, 555, y + 34), fill=(8, 10, 12), width=2)
        draw.rectangle((76, y - 19, 127, y + 30), fill=(73, 79, 80), outline=(120, 126, 122), width=2)
        draw.rectangle((84, y - 14, 119, y + 26), fill=(42, 47, 48), outline=(130, 134, 129))
        for x in (89, 115):
            draw.ellipse((x - 3, y + 2, x + 3, y + 8), fill=(168, 174, 169), outline=(16, 19, 20))
    for x in (55, 586):
        for y in (59, 302):
            draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(102, 109, 109), outline=(11, 12, 13))
            draw.line((x - 2, y, x + 2, y), fill=(26, 30, 31))
    draw.text((51, 17), 'SYNTHETIC CALIBRATION  /  SIMULATED VIDEO + AUDIO', font=FONT, fill=(181, 188, 181))
    draw.text((49, 335), 'A', font=FONT, fill=(204, 173, 119))
    draw.text((61, 335), 'OSCILLATING LEVERS', font=SMALL, fill=(129, 141, 143))
    draw.text((482, 335), 'PIXEL MOTION FIXTURE', font=SMALL, fill=(129, 141, 143))
    # A stationary, independently textured reference patch on the housing.
    for _ in range(700):
        x, y = int(rng.integers(504, 578)), int(rng.integers(146, 195))
        c = int(rng.integers(55, 155))
        draw.point((x, y), fill=(c, c + 2, c + 3))
    draw.rectangle((500, 142, 581, 199), outline=(92, 102, 103))
    draw.text((504, 201), 'ANCHOR', font=SMALL, fill=(125, 139, 140))
    return image


def make_arm(seed):
    local = np.random.default_rng(seed)
    w, h = 400, 60
    x = np.arange(w)[None, :]
    y = np.arange(h)[:, None]
    shading = 91 + 27 * np.exp(-((y - 7) / 6) ** 2) - 30 * (y / h) + 3 * np.sin(x / 16)
    shading = shading + local.normal(0, 32, (h, w))
    base = np.clip(shading, 20, 200).astype(np.uint8)
    rgba = np.dstack((base, np.clip(base.astype(int) + 3, 0, 255).astype('uint8'),
                      np.clip(base.astype(int) + 3, 0, 255).astype('uint8'), np.full((h, w), 255, dtype='uint8')))
    arm = Image.fromarray(rgba, 'RGBA').filter(ImageFilter.GaussianBlur(1.3))
    draw = ImageDraw.Draw(arm)
    draw.rectangle((0, 0, w - 1, h - 1), outline=(166, 171, 166), width=1)
    draw.line((2, 3, w - 4, 3), fill=(170, 175, 168), width=1)
    draw.line((2, h - 4, w - 4, h - 4), fill=(33, 37, 36), width=2)
    for _ in range(160):
        px, py = int(local.integers(3, w - 4)), int(local.integers(4, h - 5))
        c = int(local.integers(30, 200))
        draw.ellipse((px - 1, py - 1, px + 1, py + 1), fill=(c, c, c, 255))
    for px in (58, 172, 296, 380):
        draw.ellipse((px - 3, 27, px + 3, 33), fill=(42, 46, 45), outline=(189, 192, 183))
        draw.point((px - 1, 28), fill=(216, 218, 205))
    return arm


def encode(name, frequency, background, arms):
    output = OUTPUT / f'submission-{name}.webm'
    command = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
               '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', f'{WIDTH}x{HEIGHT}',
               '-framerate', str(RATE), '-i', 'pipe:0', '-f', 'lavfi', '-i',
               f'aevalsrc=0.20*cos(2*PI*{frequency}*t):s=48000:d={FRAMES / RATE}',
               '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libvpx-vp9', '-threads', '2',
               '-deadline', 'realtime', '-cpu-used', '5', '-crf', '18', '-b:v', '0',
               '-pix_fmt', 'yuv420p', '-c:a', 'libopus', '-b:a', '64k', '-shortest', str(output)]
    process = subprocess.Popen(command, stdin=subprocess.PIPE)
    source = subprocess.Popen(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i',
                               str(ROOT / 'test' / 'fixtures' / 'engine' / f'{name}.webm'),
                               '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], stdout=subprocess.PIPE)
    try:
        for index in range(FRAMES):
            frame = background.copy().convert('RGBA')
            assert source.stdout is not None
            pixels = source.stdout.read(160 * 96 * 3)
            if len(pixels) != 160 * 96 * 3:
                raise RuntimeError('Synthetic optical fixture ended early')
            decoded = Image.frombytes('RGB', (160, 96), pixels)
            for arm, y, crop in zip(arms, (96, 230), ((18, 11, 115, 41), (18, 56, 115, 86))):
                frame.alpha_composite(arm, (122, y - 25))
                surface = decoded.crop(crop).resize((388, 48), Image.Resampling.BICUBIC).convert('RGBA')
                frame.alpha_composite(surface, (128, y - 19))
            assert process.stdin is not None
            process.stdin.write(frame.convert('RGB').tobytes())
    finally:
        if process.stdin:
            process.stdin.close()
        if source.stdout:
            source.stdout.close()
        source.wait()
    if process.wait() != 0:
        raise RuntimeError(f'Failed to encode {output}')


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    background = chassis()
    arms = [make_arm(1108), make_arm(2910)]
    encode('before', 8.27, background, arms)
    encode('after', 11.43, background, arms)


if __name__ == '__main__':
    main()
