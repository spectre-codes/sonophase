import { expect, test } from '@playwright/test'
import type * as Frontend from '../frontend'

test('frontend adapters inspect, measure, compare and export decoded fixture observations', async ({ page }, info) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const frontendPath = '/frontend/index.ts'
    const frontend: typeof Frontend = await import(/* @vite-ignore */ frontendPath)
    const { FrontendSession, viewportRegion } = frontend
    const session = new FrontendSession()
    try {
      const before = await (await fetch('/test/fixtures/engine/before.webm')).blob()
      const after = await (await fetch('/test/fixtures/engine/after.webm')).blob()
      const audio = await (await fetch('/test/fixtures/media/moving-vp9-opus.webm')).blob()
      const source = await session.importFile('before', before)
      await session.importFile('after', after)
      const thumb = await session.thumbnail('before', 0)
      const frame = await session.seek('before', 10)
      const next = await session.step('before', 1)
      session.startPlayback('before', 0.5)
      await session.tick('before', 100)
      const played = await session.tick('before', 300)
      session.pause('before')
      const linked = await session.linkedFrames(100_000, 50_000)
      const selection = viewportRegion({ viewport: { width: 400, height: 300 }, source: { width: 200, height: 100 },
        analysis: { width: 200, height: 100 }, zoom: 1, pan: { x: 0, y: 0 } }, { x: 100, y: 100 }, { x: 300, y: 200 })
      const region = { id: 'probe', role: 'probe' as const, rect: { x: 0.16, y: 0.12, width: 0.44, height: 0.29 } }
      session.setProbe('before', region)
      session.setProbe('after', region)
      const settings = { window: { startIndex: 0, endIndex: 119 }, spatialRegionId: 'probe', spatialCandidateId: 'probe.frequency' }
      const a = await session.analyze('before', settings)
      const b = await session.analyze('after', settings)
      const optical = frontend.readOptical(session.engine, 'before', a, 'probe')
      const tile = frontend.readField(session.engine, 'before', a.revision, 'directionX', { x: 0, y: 0, width: 64, height: 48 })
      const reveal = await session.reveal('before', frame.index, 1, 'probe', undefined, frame)
      const amplified = await session.reveal('before', frame.index, 8, 'probe', undefined, frame)
      const comparison = session.compare('probe', { acquisition: 'independent' })
      const assist = await frontend.requestAssistance(session.engine, 'deterministic')
      const view = frontend.evidenceView(session.engine)
      const download = frontend.evidenceDownload(session.engine, 'json')
      const exported = JSON.parse(await download.blob.text())
      const video = await frontend.videoDownloads(session.engine, 'before', 1, { startIndex: 3, endIndex: 5,
        container: 'webm', codec: 'vp9', audio: 'silent' })
      const sidecar = JSON.parse(await video[1].blob.text())
      await session.importFile('after', audio)
      const audioDisplay = await frontend.loadAudioDisplay(session.engine, 'after', { startUs: 0, endUs: 300_000, channel: 0, bins: 24 })
      const silent = await frontend.loadAudioDisplay(session.engine, 'before', { startUs: 0, endUs: 300_000, channel: 0, bins: 24 })
      return {
        source: { count: source.media.frameCount, first: source.firstPtsUs, last: source.lastPtsUs, fps: source.averageFps },
        thumbnail: { type: thumb.type, bytes: thumb.size }, frame: frame.index, next: next.index,
        played: played.playback.index, linked: [linked.before?.ptsUs, linked.after?.ptsUs], selection,
        frequencies: [a.metrics[0].value, b.metrics[0].value], optical: { regionId: optical.regionId,
          points: optical.plots?.timestampsUs.length, candidates: optical.candidates.length, validFrames: optical.usableFrames },
        tile: { values: tile?.values.length, valid: tile?.valid?.length },
        identity: reveal.original.rgba.every((value, index) => reveal.amplified.rgba[index] === value),
        amplified: amplified.amplified.rgba.some((value, index) => amplified.original.rgba[index] !== value),
        comparison: { outcome: comparison.outcome, differenceHz: comparison.differenceHz },
        assistant: assist.status, citationCount: view.claims.flatMap(claim => claim.evidence.flatMap(item => item.references)).length,
        evidence: { filename: download.filename, count: exported.analyses.length },
        video: { bytes: video[0].blob.size, timestamps: sidecar.timestampsUs.length },
        audio: { status: audioDisplay.waveform.status, columns: audioDisplay.spectrogram?.valid.reduce((sum, value) => sum + value, 0),
          sampleRateHz: audioDisplay.spectrogram?.sampleRateHz, silent: silent.waveform.status }
      }
    } finally { session.dispose() }
  })
  await info.attach('frontend-integration', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
  expect(result.source.count).toBe(120)
  expect(result.source.last).toBeGreaterThan(result.source.first)
  expect(result.source.fps).toBeGreaterThan(0)
  expect(result.thumbnail.type).toBe('image/jpeg')
  expect(result.thumbnail.bytes).toBeGreaterThan(0)
  expect(result.frame).toBe(10)
  expect(result.next).toBe(11)
  expect(result.played).toBeGreaterThan(11)
  expect(result.linked[1]).toBeGreaterThan(result.linked[0]!)
  expect(result.selection).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 })
  expect(result.frequencies[0]).toBeCloseTo(8.27, 1)
  expect(result.frequencies[1]).toBeCloseTo(11.43, 1)
  expect(result.optical).toMatchObject({ regionId: 'probe', points: 120 })
  expect(result.optical.validFrames).toBeGreaterThan(100)
  expect(result.tile).toEqual({ values: 3072, valid: 3072 })
  expect(result.identity).toBe(true)
  expect(result.amplified).toBe(true)
  expect(result.comparison.outcome).toBe('SHIFT_DETECTED')
  expect(result.comparison.differenceHz).toBeCloseTo(11.43 - 8.27, 1)
  expect(result.assistant).toBe('DETERMINISTIC')
  expect(result.citationCount).toBeGreaterThan(0)
  expect(result.evidence).toEqual({ filename: 'sonophase-evidence.json', count: 2 })
  expect(result.video.bytes).toBeGreaterThan(0)
  expect(result.video.timestamps).toBe(3)
  expect(result.audio.status).toBe('AVAILABLE')
  expect(result.audio.columns).toBeGreaterThan(0)
  expect(result.audio.sampleRateHz).toBeGreaterThan(0)
  expect(result.audio.silent).toBe('SOURCE_AUDIO_ABSENT')
})

test('frontend session retains a timed image sequence after a rejected import', async ({ page }, info) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const frontendPath = '/frontend/index.ts'
    const { FrontendSession }: typeof Frontend = await import(/* @vite-ignore */ frontendPath)
    const session = new FrontendSession()
    try {
      const canvas = new OffscreenCanvas(40, 24)
      const context = canvas.getContext('2d')!
      context.fillStyle = '#fa0000'
      context.fillRect(0, 0, 40, 24)
      const first = await canvas.convertToBlob({ type: 'image/png' })
      context.fillStyle = '#0000fa'
      context.fillRect(0, 0, 40, 24)
      const second = await canvas.convertToBlob({ type: 'image/png' })
      const still = await session.importFile('after', new File([first], 'still.png', { type: 'image/png' }))
      const loaded = await session.importSequence('before', [first, second], { timestampsUs: [100_000, 140_000] },
        { label: 'specimen sequence' })
      const timing = session.timelinePage('before', 0, 2)
      const frame = await session.seek('before', 1)
      let errorCode = ''
      try {
        await session.importFile('before', new Blob(['invalid media']))
      } catch (error) {
        errorCode = error instanceof Error && 'code' in error ? String(error.code) : ''
      }
      const retained = session.media('before')
      const availability = session.engine.getAssistantAvailability()
      return { still: { label: still.media.label, kind: still.media.kind, timing: still.media.timingOrigin },
        loaded: { label: loaded.media.label, kind: loaded.media.kind, timing: loaded.media.timingOrigin },
        timing: timing.map(item => item.ptsUs), pixel: Array.from(frame.rgba.slice(0, 4)), errorCode,
        retained: { id: retained?.media.id, count: retained?.media.frameCount }, originalId: loaded.media.id, availability }
    } finally { session.dispose() }
  })
  await info.attach('frontend-image-sequence', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
  expect(result.still).toEqual({ label: 'still.png', kind: 'image', timing: 'static' })
  expect(result.loaded).toEqual({ label: 'specimen sequence', kind: 'image-sequence', timing: 'explicit' })
  expect(result.timing).toEqual([100_000, 140_000])
  expect(result.pixel[0]).toBeLessThan(5)
  expect(result.pixel[1]).toBeLessThan(5)
  expect(result.pixel[2]).toBeGreaterThan(245)
  expect(result.pixel[3]).toBe(255)
  expect(result.errorCode).toBe('UNSUPPORTED_MEDIA')
  expect(result.retained).toEqual({ id: result.originalId, count: 2 })
  expect(result.availability).toEqual({ deterministic: 'AVAILABLE', local: 'RUNTIME_CHECK_REQUIRED', cloud: 'UNCONFIGURED' })
})
