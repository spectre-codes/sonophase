import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { openMedia } from '../src/media'

const fixtures = new URL('./fixtures/verification/', import.meta.url)
type FrameReference = { frames: { best_effort_timestamp_time: string }[] }

for (const media of ['av-rotated.mp4', 'vfr-vp9-opus.webm']) {
  test(`matches independent decoded-frame timestamps for ${media}`, async ({ page }, info) => {
    await page.goto('/harness/')
    const result = await page.evaluate(async media => {
      const path = '/src/media/index.ts'
      const sourceApi: { openMedia: typeof openMedia } = await import(/* @vite-ignore */ path)
      const bytes = await (await fetch('/test/fixtures/verification/' + media)).blob()
      const source = await sourceApi.openMedia(bytes).catch((error: Error & { code?: string }) => error)
      if (source instanceof Error) return { code: 'code' in source ? source.code : source.message }
      try {
        const times = source.metadata.timeline.frames.map(frame => frame.ptsUs)
        const last = await source.frame(times.length - 1)
        const window = await source.analysisWindow({ startIndex: 2, endIndex: Math.min(20, times.length - 1) })
        const audio = await source.audio()
        return { metadata: source.metadata, times, frame: [last.width, last.height, last.ptsUs],
          window: window.frames.map(frame => frame.ptsUs), audioStart: audio?.blocks[0]?.ptsUs ?? null }
      } finally { source.dispose() }
    }, media)
    await info.attach('decoded-metadata', { body: JSON.stringify(result), contentType: 'application/json' })
    if (!('metadata' in result) || !result.metadata) {
      // Type-specific runtime rejection is acceptable only for the MP4 codec check.
      expect(media).toBe('av-rotated.mp4')
      expect(result.code).toBe('UNSUPPORTED_VIDEO_CODEC')
      return
    }
    const basename = media.split('.')[0]
    const independent: FrameReference = JSON.parse(readFileSync(new URL(basename + '.ffprobe.json', fixtures), 'utf8'))
    const pts = independent.frames.map(frame => Math.round(1e6 * Number(frame.best_effort_timestamp_time)))
    expect(result.times).toHaveLength(pts.length)
    result.times?.forEach((observed, index) => expect(Math.abs(observed - pts[index])).toBeLessThanOrEqual(1))
    expect(result.window).toEqual(result.times?.slice(2, 21))
    expect(result.frame?.[2]).toBe(result.times?.at(-1))
    if (media.endsWith('.mp4')) {
      const csv = readFileSync(new URL('av-rotated.decode.csv', fixtures), 'utf8').trim().split('\n')
      expect(csv.some(line => line.endsWith(',B'))).toBe(true)
      expect(csv).toHaveLength(pts.length)
      expect(result.metadata.orientation).not.toBe(0)
      expect(result.frame?.slice(0, 2)).toEqual([90, 160])
      if (result.metadata.audio.state === 'available') {
        expect(result.audioStart).toBeGreaterThan(240_000)
        expect(result.audioStart).toBeLessThan(280_000)
      } else expect(result.metadata.audio.state).toBe('unsupported')
    } else {
      const periods = pts.slice(1).map((n, i) => n - pts[i])
      expect(Math.max(...periods)).toBeGreaterThan(1.5 * Math.min(...periods))
      expect(result.metadata.audio.state).toBe('available')
    }
  })
}

test('reports malformed bytes and invalid intervals distinctly', async ({ page }) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const path = '/src/media/index.ts'
    const sourceApi: { openMedia: typeof openMedia } = await import(/* @vite-ignore */ path)
    const malformed = await sourceApi.openMedia(new Blob([new Uint8Array(800)], { type: 'video/webm' }))
      .then(() => 'unexpected admission', error => error.code)
    const bytes = await (await fetch('/test/fixtures/verification/vfr-vp9-opus.webm')).blob()
    const source = await sourceApi.openMedia(bytes)
    try {
      const outside = await source.analysisWindow({ startIndex: -1, endIndex: 8 }).then(() => 'unexpected admission', error => error.code)
      return { malformed, outside }
    } finally { source.dispose() }
  })
  expect(result).toEqual({ malformed: 'UNSUPPORTED_MEDIA', outside: 'OUT_OF_RANGE' })
})

test('checks image signatures and declared dimensions before allocating decoded pixels', async ({ page }) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const path = '/src/media/index.ts'
    const sourceApi: { openMedia: typeof openMedia } = await import(/* @vite-ignore */ path)
    const canvas = new OffscreenCanvas(14, 10)
    canvas.getContext('2d')!.fillRect(0, 0, 14, 10)
    const encoded = await canvas.convertToBlob({ type: 'image/jpeg' })
    const jpeg = await sourceApi.openMedia(new Blob([encoded]))
    const canvasPng = await canvas.convertToBlob()
    const header = new Uint8Array(await canvasPng.slice(0, 24).arrayBuffer())
    new DataView(header.buffer).setUint32(16, 100_000)
    const huge = await sourceApi.openMedia(new Blob([header], { type: 'image/png' }))
      .then(() => 'unexpected admission', error => error.code)
    try { return { size: jpeg.metadata.sourceSize, kind: jpeg.metadata.container, huge } }
    finally { jpeg.dispose() }
  })
  expect(result).toEqual({ size: { width: 14, height: 10 }, kind: 'image/jpeg', huge: 'UNSUPPORTED_DIMENSIONS' })
})

test('round-trips source-oriented AVC video and delayed audio where encoder support is available', async ({ page }, info) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const mediaUrl = '/src/media/index.ts'
    const exportUrl = '/src/export/video/index.ts'
    const media: typeof import('../src/media') = await import(/* @vite-ignore */ mediaUrl)
    const exporter: typeof import('../src/export/video') = await import(/* @vite-ignore */ exportUrl)
    const blob = await (await fetch('/test/fixtures/verification/av-rotated.mp4')).blob()
    let source
    try { source = await media.openMedia(blob) }
    catch (error) { if (error instanceof media.MediaError) return { codecState: error.code, detail: error.message }; throw error }
    const capabilities = await exporter.probeVideoExportCapabilities(source.metadata)
    try {
      const webm = capabilities.find(capability => capability.container === 'webm' && capability.codec === 'vp9')
      const mp4 = capabilities.find(capability => capability.container === 'mp4')
      const capabilitiesSummary = { mp4: mp4?.preserve, webm: webm?.preserve }
      const output = await exporter.exportProcessedVideo(source, original => original, {
        startIndex: 0, endIndex: 16, container: 'mp4', codec: 'avc', audio: 'preserve'
      })
      const reopen = await media.openMedia(output.blob)
      try {
        const pcm = await reopen.audio()
        return {
          codecState: 'available', ...capabilitiesSummary, count: reopen.metadata.timeline.frames.length, dimensions: reopen.metadata.sourceSize,
          audioStart: pcm?.blocks[0]?.ptsUs, timeline: reopen.metadata.timeline.frames.map(frame => frame.ptsUs),
          sidecar: output.sidecar
        }
      } finally { reopen.dispose() }
    } catch (error) {
      if (error instanceof media.MediaError && ['UNSUPPORTED_VIDEO_CODEC', 'UNSUPPORTED_MEDIA'].includes(error.code)) return { codecState: error.code, detail: error.message, mp4: capabilities.find(capability => capability.container === 'mp4')?.preserve,
        webm: capabilities.find(capability => capability.container === 'webm' && capability.codec === 'vp9')?.preserve }
      throw error
    } finally { source.dispose() }
  })
  await info.attach('mp4-export-capability', { body: JSON.stringify(result), contentType: 'application/json' })
  if (result.codecState !== 'available') {
    expect(['UNSUPPORTED_VIDEO_CODEC', 'UNSUPPORTED_MEDIA']).toContain(result.codecState)
    if ('mp4' in result && result.mp4) {
      expect(result.mp4.supported).toBe(false)
      if ('webm' in result && result.webm) expect(result.webm.supported).toBe(true)
    }
    return
  }
  expect(result.count).toBe(17)
  expect(result.dimensions).toEqual({ width: 90, height: 160 })
  expect(result.sidecar?.audioCodec).toBe('aac')
  expect(result.audioStart).toBeGreaterThan(230_000)
  expect(result.audioStart).toBeLessThan(290_000)
  result.timeline?.forEach((time, i) => {
    expect(Math.abs(time - (result.sidecar?.timestampsUs[i] ?? Number.NaN))).toBeLessThanOrEqual(10)
  })
})

test('matches Canvas2D orientation and luma parity via copyTo pixel extraction', async ({ page }) => {
  await page.goto('/harness/')
  const parity = await page.evaluate(async () => {
    const mediaPath = '/src/media/index.ts'
    const mbPath = '/node_modules/mediabunny/dist/modules/src/index.js'
    const { openMedia } = await import(/* @vite-ignore */ mediaPath)
    const mb: typeof import('mediabunny') = await import(/* @vite-ignore */ mbPath)
    const measure = async (url: string, detail: boolean) => {
      const blob = await (await fetch(url)).blob()
      const source = await openMedia(blob)
      try {
        const frame = await source.frame(0)
        const window = await source.analysisWindow({ startIndex: 0, endIndex: 0, detail })
        const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS })
        try {
          const track = await input.getPrimaryVideoTrack()
          if (!track) throw new Error('missing track')
          const sink = new mb.VideoSampleSink(track)
          let refRgba = new Uint8ClampedArray(0)
          let refLuma = new Uint8Array(0)
          for await (const sample of sink.samples()) {
            try {
              const colorCanvas = new OffscreenCanvas(frame.width, frame.height)
              const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true })!
              sample.draw(colorCtx, 0, 0, frame.width, frame.height)
              refRgba = colorCtx.getImageData(0, 0, frame.width, frame.height).data
              colorCanvas.width = colorCanvas.height = 0

              const aw = window.analysisSize.width
              const ah = window.analysisSize.height
              const lumaCanvas = new OffscreenCanvas(aw, ah)
              const lumaCtx = lumaCanvas.getContext('2d', { willReadFrequently: true })!
              sample.draw(lumaCtx, 0, 0, aw, ah)
              const img = lumaCtx.getImageData(0, 0, aw, ah).data
              refLuma = new Uint8Array(aw * ah)
              for (let p = 0; p < refLuma.length; p++) {
                refLuma[p] = Math.round(0.2126 * img[p * 4] + 0.7152 * img[p * 4 + 1] + 0.0722 * img[p * 4 + 2])
              }
              lumaCanvas.width = lumaCanvas.height = 0
              break
            } finally { sample.close() }
          }
          let maxRgbDiff = 0
          let sumRgbDiff = 0
          for (let i = 0; i < frame.rgba.length; i++) {
            const diff = Math.abs(frame.rgba[i] - refRgba[i])
            if (diff > maxRgbDiff) maxRgbDiff = diff
            sumRgbDiff += diff
          }
          const gotLuma = window.frames[0].luma
          let sumLumaDiff = 0
          for (let i = 0; i < gotLuma.length; i++) sumLumaDiff += Math.abs(gotLuma[i] - refLuma[i])
          return {
            size: [frame.width, frame.height],
            analysisSize: [window.analysisSize.width, window.analysisSize.height],
            maxRgbDiff,
            meanRgbDiff: sumRgbDiff / frame.rgba.length,
            meanLumaDiff: sumLumaDiff / gotLuma.length
          }
        } finally { input.dispose() }
      } finally { source.dispose() }
    }
    return {
      rotated: await measure('/test/fixtures/verification/av-rotated.mp4', false),
      vfr1080p: await measure('/test/fixtures/media/long-vfr-1080p.webm', true)
    }
  })
  expect(parity.rotated.size).toEqual([90, 160])
  expect(parity.rotated.maxRgbDiff).toBeLessThanOrEqual(2)
  expect(parity.rotated.meanRgbDiff).toBeLessThan(0.5)
  expect(parity.rotated.meanLumaDiff).toBeLessThan(0.5)
  expect(parity.vfr1080p.size).toEqual([1920, 1080])
  expect(parity.vfr1080p.analysisSize).toEqual([480, 270])
  expect(parity.vfr1080p.maxRgbDiff).toBeLessThanOrEqual(2)
  expect(parity.vfr1080p.meanRgbDiff).toBeLessThan(0.5)
  expect(parity.vfr1080p.meanLumaDiff).toBeLessThan(1.5)
})
