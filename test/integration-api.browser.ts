import { expect, test } from '@playwright/test'
import type * as Engine from '../src'

test('headless inspection supplies exact frames, measured plots, bounded waveform and durable operation state', async ({ page }, info) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const path = '/src/index.ts'
    const { SonophaseEngine }: typeof Engine = await import(/* @vite-ignore */ path)
    const engine = new SonophaseEngine()
    const operations: { id: number; kind: Engine.EngineOperationKind | null }[] = []
    const progress: { id: number; hasActiveSnapshot: boolean }[] = []
    engine.subscribe(event => {
      if (event.type === 'operation') operations.push({ id: event.operationId, kind: event.operation?.kind ?? null })
      if (event.type === 'progress') progress.push({
        id: event.operationId, hasActiveSnapshot: engine.getSnapshot().activeOperation?.id === event.operationId &&
          engine.getSnapshot().activeOperation?.stage === event.stage
      })
    })
    const video = await (await fetch('/test/fixtures/engine/before.webm')).blob()
    const videoWithAudio = await (await fetch('/test/fixtures/media/moving-vp9-opus.webm')).blob()
    try {
      await engine.load('before', video)
      await engine.load('after', videoWithAudio)
      const metadata = engine.mediaInfo('before')
      const timeline = engine.getTimelinePage('before', 7, 3)
      const absent = await engine.waveform('before', { startUs: 0, endUs: 90_000, channel: 0, bins: 12 })
      const waveform = await engine.waveform('after', { startUs: 0, endUs: 300_000, channel: 0, bins: 12 })
      const when = timeline[1].ptsUs
      const original = await engine.frameAt('before', when)
      const missing = await engine.frameAt('before', when + 1)
      const nearest = await engine.frameAt('before', when + 1, 'nearest')
      const analysis = await engine.analyze('before', { window: { startIndex: 0, endIndex: 119 },
        regions: [{ id: 'probe', role: 'probe', rect: { x: 0.16, y: 0.12, width: 0.44, height: 0.29 } }] })
      const frame = await engine.processedFrameAt('before', when, 1)
      const plots = engine.getRegionPlots('before', analysis.revision, 'probe')
      const discovery = engine.getCandidateCatalog('before', analysis.revision).find(entry => entry.status === 'DISCOVERY_ONLY')
      const unsupportedModel = discovery ? engine.getRegionPlots('before', analysis.revision, 'probe', discovery.id)?.model : null
      const direction = engine.getFieldTile('before', analysis.revision, 'directionX', { x: 0, y: 0, width: 64, height: 48 })
      const contours = engine.getFieldContours('before', analysis.revision)
      let badCalibration = false
      try {
        const malformed = { mode: 'RS_SUPPLIED_PARAMETER', readoutMs: 10 } as Engine.Calibration
        await engine.analyze('before', { ...analysis.settings, calibration: malformed })
      } catch (error) { badCalibration = error instanceof Error && error.message === 'INVALID_READOUT_AXIS' }
      return { metadata: { count: metadata.frameCount, origin: metadata.timingOrigin, noFullTimeline: !('timeline' in metadata) },
        timeline, operations, progress, finalOperation: engine.getSnapshot().activeOperation,
        playbackIndex: engine.getSnapshot().before?.playback.index, when, originalPts: original?.ptsUs, nearestPts: nearest?.ptsUs,
        missing, processedPts: frame?.ptsUs,
        identity: frame?.rgba.every((pixel, i) => pixel === original?.rgba[i]),
        waveform, absent, assistant: engine.getAssistantAvailability(), contourCount: contours?.length,
        badCalibration, direction: { unit: direction?.unit, count: direction?.values.length },
        plot: { revision: plots?.revision, count: plots?.timestampsUs.length, valid: plots?.valid.reduce((sum, valid) => sum + valid, 0),
          pairedFit: plots?.model?.fittedPx.length, hz: plots?.model?.frequencyHz, scale: plots?.spectrum.scale, unsupportedModel }
      }
    } finally { engine.dispose() }
  })
  await info.attach('integration-api', { body: JSON.stringify(result), contentType: 'application/json' })
  expect(result.metadata).toEqual({ count: 120, origin: 'decoded-pts', noFullTimeline: true })
  expect(result.timeline.map(frame => frame.index)).toEqual([7, 8, 9])
  expect(result.originalPts).toBe(result.when)
  expect(result.nearestPts).toBe(result.when)
  expect(result.processedPts).toBe(result.when)
  expect(result.missing).toBeNull()
  expect(result.identity).toBe(true)
  expect(result.playbackIndex).toBe(0)
  expect(result.operations.map(item => item.kind)).toEqual(['IMPORT', null, 'IMPORT', null, 'ANALYZE', null])
  expect(result.operations.map(item => item.id)).toEqual([1, 1, 2, 2, 3, 3])
  expect(result.progress.length).toBeGreaterThan(0)
  expect(result.progress.every(item => item.hasActiveSnapshot)).toBe(true)
  expect(result.finalOperation).toBeNull()
  expect(result.waveform.status).toBe('AVAILABLE')
  if (result.waveform.status === 'AVAILABLE') {
    expect(result.waveform.bins).toHaveLength(12)
    expect(result.waveform.bins.some(bin => bin.count > 0 && (bin.rms ?? 0) > 0)).toBe(true)
  }
  expect(result.absent).toEqual({ status: 'SOURCE_AUDIO_ABSENT' })
  expect(result.assistant).toEqual({ deterministic: 'AVAILABLE', local: 'UNCONFIGURED', cloud: 'UNCONFIGURED' })
  expect(result.direction).toEqual({ unit: 'unit-vector', count: 64 * 48 })
  expect(result.contourCount).toBeGreaterThanOrEqual(0)
  expect(result.plot).toMatchObject({ revision: 1, count: 120, pairedFit: 120, scale: 'FRACTION_OF_DETRENDED_VARIANCE', unsupportedModel: null })
  expect(result.plot.valid).toBeGreaterThan(100)
  expect(result.plot.hz).toBeCloseTo(8.27, 1)
  expect(result.badCalibration).toBe(true)
})
