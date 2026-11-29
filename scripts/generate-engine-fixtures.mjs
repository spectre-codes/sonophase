import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

const variants = [
  ['test/fixtures/engine/before.webm', 160, 96, 120, 8.27],
  ['test/fixtures/engine/after.webm', 160, 96, 120, 11.43],
  ['test/fixtures/engine/baseline.webm', 320, 180, 240, 8.27],
  ['test/fixtures/engine/detail.webm', 480, 270, 240, 8.27],
]
for (const [file, width, height, count, frequency] of variants) {
  if (process.argv[2] === 'small' && width > 160) continue
  await mkdir(dirname(file), { recursive: true })
  const modulated = width >= 320
  const audio = modulated ? ['-f', 'lavfi', '-i',
    `aevalsrc=0.48*(1+0.30*cos(2*PI*0.87*t))*cos(2*PI*${frequency}*t):s=48000:d=${count / 60}`,
    '-c:a', 'libopus'] : []
  const encoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', width + 'x' + height, '-framerate', '60', '-i', '-',
    ...audio, '-c:v', 'libvpx-vp9', '-row-mt', '1', '-threads', '2', '-deadline', 'realtime',
    '-cpu-used', '5', '-crf', '14', '-b:v', '0', '-pix_fmt', 'yuv420p', file], { stdio: ['pipe', 'inherit', 'inherit'] })
  const ended = once(encoder, 'exit')
  const errors = once(encoder.stdin, 'error').then(([error]) => { throw error })
  for (let n = 0; n < count; n++) {
    const pixels = Buffer.alloc(width * height)
    const phase = 2 * Math.PI * frequency * n / 60
    const motionGain = modulated ? 1 + 0.30 * Math.cos(2 * Math.PI * 0.87 * n / 60) : 1
    for (let row = 0; row < height; row++) {
      const partPhase = row < height / 2 ? 0 : 0.72
      const dy = motionGain * 0.27 * Math.cos(phase + partPhase)
      const dx = motionGain * 0.57 * Math.cos(phase + partPhase)
      for (let column = 0; column < width; column++) {
        const x = column - dx, y = row - dy
        pixels[row * width + column] = Math.round(126 + 26 * Math.sin(x * 0.56 + y * 0.16) +
          20 * Math.cos(-x * 0.19 + y * 0.53) + 14 * Math.sin(x * 0.39 - y * 0.64 + 0.2) +
          10 * Math.cos(x * 0.61 + y * 0.34))
      }
    }
    if (!encoder.stdin.write(pixels)) await Promise.race([once(encoder.stdin, 'drain'), errors])
  }
  encoder.stdin.end()
  const [code] = await ended
  if (code !== 0) throw new Error('ffmpeg fixture encoding failed for ' + file)
}
