import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type * as Engine from '../src'

test('runs a 300-frame, eight-probe detail window and round-trips the nonzero 1080p VFR range with audio', async ({ page }, info) => {
  test.setTimeout(150_000)
  const reference = readFileSync(new URL('./fixtures/media/long-vfr-1080p.decode.csv', import.meta.url), 'utf8')
    .trim().split('\n').map(line => Math.round(Number(line) * 1e6))
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const path = '/src/index.ts'
    const core: typeof Engine = await import(/* @vite-ignore */ path)
    const blob = await (await fetch('/test/fixtures/media/long-vfr-1080p.webm')).blob()
    const engine = new core.SonophaseEngine()
    const working: Record<string, number> = {}
    const observe = async <T>(key: string, fn: () => Promise<T>) => {
      const start = performance.now()
      try { return await fn() } finally { working[key] = performance.now() - start }
    }
    try {
      const metadata = await observe('admission', () => engine.load('before', blob))
      const { frames } = metadata.timeline
      const selections = await Promise.allSettled([engine.seekIndex('before', 25), engine.seekIndex('before', 2), engine.seekIndex('before', 8)])
      const startIndex = 8
      const endIndex = startIndex + 299
      const tooLong = await engine.analyze('before', { window: { startIndex, endIndex: endIndex + 1, detail: true }, regions: [] })
        .then(() => 'NO_ERROR', error => error instanceof RangeError ? error.message : String(error))
      const analysis = await observe('analyze', () => engine.analyze('before', {
        window: { startIndex, endIndex, detail: true },
        regions: Array.from({ length: 8 }, (_, i) => ({
          id: 'channel_' + i,
          role: 'probe',
          rect: { x: .06 + i % 4 * .23, y: .16 + Math.floor(i / 4) * .43, width: .18, height: .23 }
        }))
      }))
      const abort = new AbortController()
      let cancelledAt = 0
      let cancelledAs = ''
      try {
        await observe('cancelled export', () => engine.exportVideo('before', 1, {
          startIndex, endIndex, container: 'webm', codec: 'vp9', audio: 'preserve', signal: abort.signal,
          onProgress(completed) { cancelledAt = completed; if (completed === 4) abort.abort() }
        }))
      } catch (error) { cancelledAs = (error as Error).name }
      const output = await observe('export', () => engine.exportVideo('before', 1, {
        startIndex, endIndex, container: 'webm', codec: 'vp9', audio: 'preserve'
      }))
      const inputTimeline = frames.slice(startIndex, endIndex + 1).map(frame => frame.ptsUs)
      const startUs = inputTimeline[0]
      const endUs = frames[endIndex].ptsUs + frames[endIndex].durationUs
      const inputPcm = await engine.audio('before', { startUs, endUs })
      const reopened = await observe('reopen', () => engine.load('after', output.blob))
      const outputPcm = await engine.audio('after')
      const outTimes = reopened.timeline.frames.map(x => x.ptsUs)
      const compareTiming = () => {
        if (!inputPcm || !outputPcm || inputPcm.sampleRate !== 48_000 || outputPcm.sampleRate !== 48_000) return null
        const length = Math.ceil((endUs - startUs) * .048) + 2_400
        const relativePcm = (audio: NonNullable<typeof inputPcm>, origin: number) => {
          const values = new Float32Array(length).fill(NaN)
          for (const block of audio.blocks) {
            const from = Math.round((block.ptsUs - origin) * .048)
            const data = block.channels[0]
            for (let i = 0; i < data.length; i++) if (from + i >= 0 && from + i < length) values[from + i] = data[i]
          }
          return values
        }
        const original = relativePcm(inputPcm, startUs)
        const encoded = relativePcm(outputPcm, 0)
        return [36_000, Math.round((endUs - startUs) * .048) - 30_000].map(anchor => {
          let best = { correlation: -1, lagUs: 0 }
          for (let lag = -1_200; lag <= 1_200; lag += 2) {
            let cross = 0, energyA = 0, energyB = 0, count = 0
            for (let i = anchor; i < anchor + 9_600; i += 8) {
              const a = original[i]
              const b = encoded[i + lag]
              if (!Number.isFinite(a) || !Number.isFinite(b)) continue
              cross += a * b; energyA += a * a; energyB += b * b; count++
            }
            if (count < 1_150) continue
            const correlation = cross / Math.sqrt(energyA * energyB)
            if (correlation > best.correlation) best = { correlation, lagUs: lag / .048 }
          }
          return best
        })
      }
      return {
        working, inputTimeline, outTimes, sourceFrames: frames.length, startIndex, endIndex,
        selectionStatus: selections.map(x => x.status === 'rejected' ? x.reason?.name : x.value.index),
        tooLong, analysisFrames: analysis.frameCount, probeCount: analysis.settings.regions.length, analysisSize: analysis.size,
        cancelledAt, cancelledAs, sidecar: output.sidecar, outputBytes: output.blob.size,
        outputGeometry: reopened.sourceSize, outputAudio: reopened.audio.state, audioAlignment: compareTiming()
      }
    } finally { engine.dispose() }
  })
  await info.attach('hardening-media-long-vfr', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
  expect(result.sourceFrames).toBe(reference.length)
  expect(result.inputTimeline).toEqual(reference.slice(result.startIndex, result.endIndex + 1))
  expect(result.selectionStatus).toEqual(['AbortError', 'AbortError', 8])
  expect(result.tooLong).toBe('INVALID_ANALYSIS_WINDOW')
  expect(result.analysisFrames).toBe(300)
  expect(result.probeCount).toBe(8)
  expect(result.analysisSize).toEqual({ width: 480, height: 270 })
  expect(result.cancelledAt).toBe(4)
  expect(result.cancelledAs).toBe('AbortError')
  expect(result.outputGeometry).toEqual({ width: 1920, height: 1080 })
  expect(result.outTimes).toHaveLength(300)
  expect(result.sidecar.sourceStartPtsUs).toBe(result.inputTimeline[0])
  expect(result.sidecar.sourceStartPtsUs).toBeGreaterThan(0)
  expect(result.sidecar.effectiveGains).toHaveLength(300)
  expect(result.sidecar.effectiveGains.every(gain => gain === 1)).toBe(true)
  const relative = result.inputTimeline.map(t => t - result.inputTimeline[0])
  expect(result.sidecar.timestampsUs).toEqual(relative)
  expect(new Set(relative.slice(1).map((t, index) => t - relative[index])).size).toBeGreaterThan(1)
  expect(Math.max(...result.outTimes.map((stamp, index) => Math.abs(stamp - relative[index])))).toBeLessThanOrEqual(1_000)
  expect(result.outputAudio).toBe('available')
  expect(result.audioAlignment).toHaveLength(2)
  for (const point of result.audioAlignment ?? []) {
    expect(point.correlation).toBeGreaterThan(.8)
    expect(Math.abs(point.lagUs)).toBeLessThanOrEqual(20_000)
  }
  const [early, late] = result.audioAlignment ?? []
  expect(Math.abs(early.lagUs - late.lagUs)).toBeLessThanOrEqual(2_000)
})
