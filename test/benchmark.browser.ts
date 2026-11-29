import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type * as Engine from '../src'

test('reports production-path timing and browser memory at baseline and detail resolutions', async ({ browser, page }, info) => {
  test.setTimeout(180_000)
  const session = await browser.newBrowserCDPSession()
  const heapSession = await page.context().newCDPSession(page)
  const samples: { elapsedMs: number; rssKiB: number; pssKiB: number | null; pssByTypeKiB: Record<string, number>;
    processes: number; heapBytes: number; backingBytes: number }[] = []
  const benchmarkStarted = Date.now()
  let sampling: Promise<void> | undefined
  async function sampleMemory() {
    try {
      const { processInfo } = await session.send('SystemInfo.getProcessInfo')
      const usage = await heapSession.send('Runtime.getHeapUsage')
      const memory = await Promise.all(processInfo.map(async process => {
        const [status, rollup] = await Promise.all([
          readFile('/proc/' + process.id + '/status', 'utf8').catch(() => ''),
          readFile('/proc/' + process.id + '/smaps_rollup', 'utf8').catch(() => '')
        ])
        return {
          type: process.type, rss: Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0),
          pss: Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0)
        }
      }))
      const pssByTypeKiB: Record<string, number> = {}
      for (const item of memory) {
        if (item.pss) pssByTypeKiB[item.type] = (pssByTypeKiB[item.type] ?? 0) + item.pss
      }
      samples.push({ elapsedMs: Date.now() - benchmarkStarted, rssKiB: memory.reduce((sum, item) => sum + item.rss, 0), pssByTypeKiB,
        pssKiB: memory.every(item => item.pss > 0) ? memory.reduce((sum, item) => sum + item.pss, 0) : null,
        processes: memory.filter(item => item.rss > 0).length, heapBytes: usage.usedSize,
        backingBytes: usage.backingStorageSize ?? 0 })
    } catch { /* memory may be unavailable in a different runtime */ }
  }
  await sampleMemory()
  const timer = setInterval(() => {
    if (!sampling) sampling = sampleMemory().finally(() => { sampling = undefined })
  }, 70)
  try {
    await page.goto('/harness/')
    const result = await page.evaluate(async (originMs) => {
      const url = '/src/index.ts'
      const core: typeof Engine = await import(/* @vite-ignore */ url)
      const warm = new core.SonophaseEngine()
      const after = await (await fetch('/test/fixtures/engine/after.webm')).blob()
      const stageSpans: { stage: string; detail: boolean; trial: number; fromMs: number; toMs: number }[] = []
      const relativeNow = () => performance.timeOrigin + performance.now() - originMs
      let trial = 0
      const measuring = async (engine: Engine.SonophaseEngine, source: Blob, detail: boolean, label: string) => {
        const timing: Record<string, number> = {}
        const observe = async <T>(stage: string, work: () => Promise<T> | T): Promise<T> => {
          const t0 = performance.now()
          const fromMs = relativeNow()
          try { return await work() } finally {
            timing[stage] = performance.now() - t0
            stageSpans.push({ stage, detail, trial, fromMs, toMs: relativeNow() })
          }
        }
        const start = performance.now()
        try {
          const metadata = await observe('admission and presentation index', () => engine.load('before', source))
          await observe('second-take admission', () => engine.load('after', after))
          const regions: Engine.AnalysisSettings['regions'] = [
            { id: 'A', role: 'probe', rect: { x: 0.13, y: 0.14, width: 0.28, height: 0.24 } },
            { id: 'B', role: 'probe', rect: { x: 0.16, y: 0.59, width: 0.28, height: 0.24 } }
          ]
          const analysis = await observe('analyze wall time', () => engine.analyze('before',
            { window: { startIndex: 0, endIndex: 239, detail }, regions }))
          await observe('second-take analysis', () => engine.analyze('after',
            { window: { startIndex: 0, endIndex: 119 }, regions }))
          const comparison = await observe('compare', () => engine.compare('A', { acquisition: 'independent' }))
          const revealed = await observe('seek and color warp', () => engine.processedFrame('before', 11, 8))
          const output = await observe('decode, warp, encode and mux', () => engine.exportVideo('before', 5, {
            startIndex: 0, endIndex: 11, codec: 'vp9', container: 'webm', audio: 'silent'
          }))
          await observe('history save/list/delete', async () => {
            const entry = await engine.saveHistory('before')
            await engine.listHistory()
            await engine.deleteHistory(entry.id)
          })
          const evidence = await observe('evidence JSON', () => engine.exportEvidence('json'))
          const field = engine.getAnalysis('before')?.field
          return {
            label, detail, timing, computeStagesMs: analysis.stageMs, totalMs: performance.now() - start,
            frameCount: analysis.frameCount, audio: metadata.audio.state, size: analysis.size,
            comparison: comparison.outcome, metric: analysis.metrics[0]?.value,
            coverage: field?.supportedCoverage ?? 0, coherenceRegime: field?.coherenceRegime,
            coherencePixels: field?.coherenceValidMask?.reduce((a, b) => a + b, 0) ?? 0,
            renderedCoverage: revealed.supportedCoverage, encodedBytes: output.blob.size,
            checksum: revealed.rgba.reduce((hash, v, i) => (Math.imul(hash, 31) + v + (i & 255)) >>> 0, 0),
            evidenceBytes: new Blob([evidence]).size, analysisWorkersPerJob: 1
          }
        } finally {
          await observe('both takes unload', async () => { engine.unload('before'); engine.unload('after') })
          trial++
        }
      }
      const trials = []
      try {
        for (const detail of [false, true]) {
          const fixture = detail ? 'detail' : 'baseline'
          const source = await (await fetch('/test/fixtures/engine/' + fixture + '.webm')).blob()
          const cold = new core.SonophaseEngine()
          try { trials.push(await measuring(cold, source, detail, 'first-run')) } finally { cold.dispose() }
          for (let i = 0; i < 3; i++) trials.push(await measuring(warm, source, detail, 'repeat'))
        }
      } finally { warm.dispose() }
      return { runtime: navigator.userAgent, trials, stageSpans }
    }, benchmarkStarted)
    clearInterval(timer)
    await sampling
    const atDisposalSampleCount = samples.length
    await sampleMemory()
    const afterDispose = samples.length > atDisposalSampleCount ? samples.at(-1) : null
    const durations = Object.fromEntries([false, true].map(detail => {
      const times = result.trials.filter(trial => trial.detail === detail && trial.label === 'repeat')
        .map(trial => trial.totalMs).sort((a, b) => a - b)
      return [detail ? 'detail' : 'baseline', { sampleCount: times.length, medianMs: times[1], p95NearestRankMs: times.at(-1) }]
    }))
    const peakRssKiB = samples.length ? Math.max(...samples.map(item => item.rssKiB)) : null
    const pss = samples.flatMap(item => item.pssKiB == null ? [] : [item.pssKiB])
    const processPeakKiB: Record<string, number> = {}
    for (const sample of samples) {
      for (const [role, kib] of Object.entries(sample.pssByTypeKiB)) {
        processPeakKiB[role] = Math.max(processPeakKiB[role] ?? 0, kib)
      }
    }
    // A sample coincident with a stage includes memory retained by earlier stages.
    const stagePeaks = result.stageSpans.map(span => {
      const within = samples.filter(sample => sample.elapsedMs >= span.fromMs && sample.elapsedMs <= span.toMs && sample.pssKiB !== null)
      const peakPssKiB = within.length ? Math.max(...within.map(sample => sample.pssKiB!)) : null
      const peakRendererKiB = within.length ? Math.max(...within.map(sample => sample.pssByTypeKiB.renderer ?? 0)) : null
      return { ...span, sampleCount: within.length, peakPssKiB, peakRendererKiB }
    })
    const memory = samples.length ? {
      scope: 'Sampled browser-process PSS apportions shared pages. RSS can double-count them. Page heap and backing are separate CDP estimates.',
      samples: samples.length, peakRssKiB, baselineRssKiB: samples[0].rssKiB,
      peakPssKiB: pss.length ? Math.max(...pss) : null, baselinePssKiB: samples[0].pssKiB,
      pssSampleCount: pss.length, afterDispose, processPeakKiB, series: samples,
      peakPageHeapBytes: Math.max(...samples.map(item => item.heapBytes)),
      peakPageBackingBytes: Math.max(...samples.map(item => item.backingBytes)),
      maxBrowserProcesses: Math.max(...samples.map(item => item.processes))
    } : null
    await info.attach('production-benchmark', { body: JSON.stringify({ ...result, durations, memory, stagePeaks }, null, 2), contentType: 'application/json' })
    for (const trial of result.trials) {
      expect(trial.frameCount).toBe(240)
      expect(trial.size).toEqual(trial.detail ? { width: 480, height: 270 } : { width: 320, height: 180 })
      expect(trial.metric).toBeCloseTo(8.27, 1)
      expect(trial.checksum).not.toBe(0)
      expect(trial.coverage).toBeGreaterThan(0)
      expect(trial.encodedBytes).toBeGreaterThan(0)
      expect(trial.audio).toBe('available')
      expect(trial.coherenceRegime).toBe('MODULATED_WELCH_MSC')
      expect(trial.coherencePixels).toBeGreaterThan(0)
    }
  } finally {
    clearInterval(timer)
    await Promise.all([session.detach(), heapSession.detach()])
  }
})
