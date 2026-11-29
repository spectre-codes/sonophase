import { expect, test } from '@playwright/test'
import type * as Engine from '../src'

test('runs the two-take browser journey with real decoded and processed video', async ({ page }, info) => {
  await page.goto('/harness/')
  const { videoBytes, ...result } = await page.evaluate(async () => {
    const path = '/src/index.ts'
    const core: typeof Engine = await import(/* @vite-ignore */ path)
    const before = await (await fetch('/test/fixtures/engine/before.webm')).blob()
    const after = await (await fetch('/test/fixtures/engine/after.webm')).blob()
    const hash = await crypto.subtle.digest('SHA-256', await before.arrayBuffer())
    const engine = new core.SonophaseEngine()
    const settings: Engine.AnalysisSettings = {
      window: { startIndex: 0, endIndex: 119 },
      regions: [
        { id: 'A', role: 'probe', rect: { x: 0.16, y: 0.12, width: 0.44, height: 0.29 } },
        { id: 'B', role: 'probe', rect: { x: 0.16, y: 0.59, width: 0.44, height: 0.27 } }
      ]
    }
    try {
      await engine.load('before', before, { label: '../Private fixture name' })
      await engine.load('after', after)
      const first = await engine.seekIndex('before', 0)
      const second = await engine.step('before', 1)
      engine.setPlayback('before', true, 0.5)
      engine.tick('before', 100)
      const playback = engine.tick('before', 200)
      engine.setPlayback('before', false)
      const a = await engine.analyze('before', settings)
      const b = await engine.analyze('after', settings)
      const solution = engine.getAnalysis('before')
      const original = await engine.frame('before', 5)
      const identity = await engine.processedFrame('before', 5, 1)
      const revealed = await engine.processedFrame('before', 5, 8, 'A')
      const compare = engine.compare('A')
      const linked = engine.linkedTime(100_000, 50_000)
      const out = await engine.exportVideo('before', 8, { startIndex: 3, endIndex: 12, container: 'webm',
        codec: 'vp9', audio: 'silent', regionId: 'A' })
      const explanation = await engine.assist('deterministic')
      const preview = await engine.previewCloud()
      const denied = await engine.assist('cloud')
      const json = engine.exportEvidence('json')
      const csv = engine.exportEvidence('csv')
      const markdown = engine.exportEvidence('markdown')
      const evidence = JSON.parse(json)
      const jsonMatches = core.isExportEvidence(evidence) && evidence.analyses[0].summary.metrics[0].value === a.metrics[0].value
      const saved = await engine.saveHistory('before')
      const countSaved = (await engine.listHistory()).length
      engine.unload('before')
      const restored = await engine.restore('before', saved.id, before)
      await engine.deleteHistory(saved.id)
      const stillOriginal = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await before.arrayBuffer())))
        .every((value, i) => value === new Uint8Array(hash)[i])
      await engine.load('after', out.blob)
      const decodedOutput = engine.metadata('after').timeline.frames
      return {
        first: first.ptsUs, second: second.ptsUs, playback, a, b, compare, linked, explanation, denied,
        jsonMatches, hasCsv: csv.includes('spectrum'), hasMarkdown: markdown.includes('Nominal') || markdown.includes('nominal'),
        previewBytes: preview.bytes, privateExcluded: !preview.json.includes('Private') && !json.includes('Private'),
        history: { countSaved, sameSettings: JSON.stringify(restored.settings) === JSON.stringify(a.settings), stillOriginal },
        fieldCoverage: solution?.field?.supportedCoverage ?? 0,
        identity: identity.rgba.every((value, index) => original.rgba[index] === value),
        unchangedMasked: revealed.rgba.every((value, index) => revealed.supportedMask[index >> 2] || original.rgba[index] === value),
        changed: revealed.rgba.some((value, index) => original.rgba[index] !== value),
        video: { sidecar: out.sidecar, actualTiming: decodedOutput.map(frame => frame.ptsUs) },
        videoBytes: Array.from(new Uint8Array(await out.blob.arrayBuffer()))
      }
    } finally { engine.dispose() }
  })
  await info.attach('processed-video', { body: Buffer.from(videoBytes), contentType: 'video/webm' })
  await info.attach('workflow', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
  expect(result.second).toBeGreaterThan(result.first)
  expect(result.playback.rate).toBe(0.5)
  expect(result.playback.index).toBeGreaterThan(1)
  expect(result.a.metrics[0].value).toBeCloseTo(8.27, 1)
  expect(result.b.metrics[0].value).toBeCloseTo(11.43, 1)
  expect(result.a.metrics.find(metric => metric.kind === 'relative-phase')?.value).toBeCloseTo(41.25, -1)
  expect(result.compare.outcome).toBe('SHIFT_DETECTED')
  expect(result.compare.differenceHz).toBeCloseTo(11.43 - 8.27, 1)
  expect(result.linked.after?.ptsUs).toBeGreaterThan(result.linked.before?.ptsUs ?? Number.NaN)
  expect(result.explanation.status).toBe('DETERMINISTIC')
  expect(result.denied.status).toBe('DECLINED')
  expect(result.previewBytes).toBeLessThanOrEqual(1536)
  expect(result.jsonMatches && result.hasCsv && result.hasMarkdown && result.privateExcluded).toBe(true)
  expect(result.history).toEqual({ countSaved: 1, sameSettings: true, stillOriginal: true })
  expect(result.fieldCoverage).toBeGreaterThan(0.05)
  expect(result.identity && result.unchangedMasked && result.changed).toBe(true)
  expect(result.video.actualTiming).toHaveLength(10)
  expect(result.video.sidecar.effectiveGains.some(gain => gain > 1)).toBe(true)
  result.video.actualTiming.forEach((pts, i) => expect(Math.abs(pts - result.video.sidecar.timestampsUs[i])).toBeLessThanOrEqual(1000))
})

test('terminates an active worker, restarts it, and disposes repeated sources', async ({ page }) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const path = '/src/index.ts'
    const core: typeof Engine = await import(/* @vite-ignore */ path)
    const fixture = await (await fetch('/test/fixtures/engine/before.webm')).blob()
    const engine = new core.SonophaseEngine()
    const settings: Engine.AnalysisSettings = { window: { startIndex: 0, endIndex: 119 },
      regions: [{ id: 'A', role: 'probe', rect: { x: 0.15, y: 0.12, width: 0.5, height: 0.28 } }] }
    const revisions: number[] = []
    try {
      await engine.load('before', fixture)
      const aborted = new Promise<boolean>((resolve, reject) => {
        const off = engine.subscribe(event => {
          if (event.type === 'progress' && event.stage === 'tracking') {
            off()
            engine.cancelActiveJob()
          }
        })
        engine.analyze('before', settings).then(() => resolve(false), error => {
          off()
          if (error.name === 'AbortError') resolve(true)
          else reject(error)
        })
      })
      const didAbort = await aborted
      for (let i = 0; i < 5; i++) {
        await engine.load('before', fixture)
        revisions.push((await engine.analyze('before', settings)).revision)
        engine.unload('before')
      }
      return { didAbort, revisions, before: engine.getSnapshot().before, after: engine.getSnapshot().after }
    } finally { engine.dispose() }
  })
  expect(result.didAbort).toBe(true)
  expect(result.revisions).toEqual([2, 3, 4, 5, 6])
  expect(result.before).toBeNull()
  expect(result.after).toBeNull()
})
