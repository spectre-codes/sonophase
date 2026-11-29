import { expect, test } from '@playwright/test'
import type * as Engine from '../src'

test('runs the two-take browser journey with real decoded and processed video', async ({ page }, info) => {
  await page.goto('/harness/')
  const { videoBytes, evidenceJson, ...result } = await page.evaluate(async () => {
    const path = '/src/index.ts'
    const core: typeof Engine = await import(/* @vite-ignore */ path)
    const before = await (await fetch('/test/fixtures/engine/before.webm')).blob()
    const after = await (await fetch('/test/fixtures/engine/after.webm')).blob()
    const hash = await crypto.subtle.digest('SHA-256', await before.arrayBuffer())
    const engine = new core.SonophaseEngine()
    const settings: Engine.AnalysisSettings = {
      window: { startIndex: 0, endIndex: 119 },
      spatialRegionId: 'left-probe',
      spatialCandidateId: 'left-probe.frequency',
      phasePair: { referenceRegionId: 'left-probe', targetRegionId: 'right-probe' },
      regions: [
        { id: 'left-probe', role: 'probe', rect: { x: 0.16, y: 0.12, width: 0.44, height: 0.29 } },
        { id: 'right-probe', role: 'probe', rect: { x: 0.16, y: 0.59, width: 0.44, height: 0.27 } }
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
      let backwardsRejected = false
      try { engine.tick('before', 150) }
      catch (error) { backwardsRejected = error instanceof Error && error.message === 'NON_MONOTONIC_PLAYBACK_CLOCK' }
      engine.setPlayback('before', false)
      const a = await engine.analyze('before', settings)
      const b = await engine.analyze('after', settings)
      const field = engine.getFieldInfo('before', a.revision)
      const candidateCatalog = engine.getCandidateCatalog('before', a.revision)
      const region = engine.getRegionAnalysis('before', a.revision, 'left-probe')
      const requestedBounds = { x: 0, y: 0, width: 64, height: 48 }
      const mask = engine.getFieldTile('before', a.revision, 'renderMask', requestedBounds)
      const checkedSample = mask?.values[0]
      if (mask) mask.values[0] = 1 - mask.values[0]
      const rereadSample = engine.getFieldTile('before', a.revision, 'renderMask', requestedBounds)?.values[0]
      const capabilities = await engine.exportCapabilities('before')
      const original = await engine.frame('before', 5)
      const identity = await engine.processedFrame('before', 5, 1)
      const revealed = await engine.processedFrame('before', 5, 8, 'left-probe')
      const descriptive = engine.compare('left-probe')
      const compare = engine.compare('left-probe', { acquisition: 'independent', phaseReference: 'common-oriented-axes' })
      const linked = engine.linkedTime(100_000, 50_000)
      const out = await engine.exportVideo('before', 8, { startIndex: 3, endIndex: 12, container: 'webm',
        codec: 'vp9', audio: 'silent', regionId: 'left-probe' })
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
      let stale = false
      try { engine.getFieldInfo('before', a.revision) } catch (error) {
        stale = error instanceof Error && error.message === 'STALE_ANALYSIS_REVISION'
      }
      await engine.deleteHistory(saved.id)
      const stillOriginal = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await before.arrayBuffer())))
        .every((value, i) => value === new Uint8Array(hash)[i])
      await engine.load('after', out.blob)
      const decodedOutput = engine.metadata('after').timeline.frames
      return {
        first: first.ptsUs, second: second.ptsUs, playback, backwardsRejected, a, b, compare, descriptive, linked, explanation, denied,
        jsonMatches, hasCsv: csv.includes('spectrum'), hasMarkdown: markdown.includes('Nominal') || markdown.includes('nominal'),
        previewBytes: preview.bytes, privateExcluded: !preview.json.includes('Private') && !json.includes('Private'),
        history: { countSaved, sameSettings: JSON.stringify(restored.settings) === JSON.stringify(a.settings), stillOriginal },
        fieldCoverage: field.status === 'AVAILABLE' ? field.supportedCoverage : 0,
        candidateCatalog, field, stale, capabilities,
        regionFrames: region?.corrected.timestampsUs.length, tileLength: mask?.values.length, tileIsolated: checkedSample === rereadSample,
        identity: identity.rgba.every((value, index) => original.rgba[index] === value),
        unchangedMasked: revealed.rgba.every((value, index) => revealed.supportedMask[index >> 2] || original.rgba[index] === value),
        changed: revealed.rgba.some((value, index) => original.rgba[index] !== value),
        video: { sidecar: out.sidecar, actualTiming: decodedOutput.map(frame => frame.ptsUs) },
        evidenceJson: json,
        videoBytes: Array.from(new Uint8Array(await out.blob.arrayBuffer()))
      }
    } finally { engine.dispose() }
  })
  await info.attach('processed-video', { body: Buffer.from(videoBytes), contentType: 'video/webm' })
  await info.attach('evidence-export', { body: evidenceJson, contentType: 'application/json' })
  await info.attach('workflow', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
  expect(result.second).toBeGreaterThan(result.first)
  expect(result.playback.rate).toBe(0.5)
  expect(result.playback.index).toBeGreaterThan(1)
  expect(result.backwardsRejected).toBe(true)
  expect(result.a.metrics[0].value).toBeCloseTo(8.27, 1)
  expect(result.b.metrics[0].value).toBeCloseTo(11.43, 1)
  expect(result.a.metrics.find(metric => metric.kind === 'relative-phase')?.value).toBeCloseTo(41.25, -1)
  expect(result.a.phase?.pair).toEqual({ referenceRegionId: 'left-probe', targetRegionId: 'right-probe' })
  expect(result.a.phase?.status).toBe('AVAILABLE')
  expect(result.descriptive).toMatchObject({ outcome: 'DESCRIPTIVE_ONLY', interval95Hz: null })
  expect(result.compare).toMatchObject({ outcome: 'SHIFT_DETECTED', phaseStatus: 'SYSTEMATIC_BOUND_DOMINATES',
    phaseDifferenceDeg: null, phaseIntervalOffsets95Deg: null })
  expect(result.compare.phaseSystematicDeg).toBeGreaterThan(80)
  expect(result.stale && result.tileIsolated).toBe(true)
  expect(result.tileLength).toBe(64 * 48)
  expect(result.regionFrames).toBe(120)
  expect(result.candidateCatalog.some(candidate => candidate.id === 'left-probe.frequency' && candidate.status === 'MEASURED')).toBe(true)
  expect(result.capabilities.some(capability => capability.codec === 'vp9' && capability.silent.supported)).toBe(true)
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
  expect(result.video.sidecar.fieldCandidateId).toBe('left-probe.frequency')
  expect(result.video.sidecar.fieldReferenceTimeUs).toBe(result.a.intervalUs[0])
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
