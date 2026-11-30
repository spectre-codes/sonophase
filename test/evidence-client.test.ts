import { expect, it, vi } from 'vitest'
import type { AnalysisSummary, EngineSnapshot, SonophaseEngine } from '../src/index'
import { assistantPreview, evidenceDownload, evidenceView, requestAssistance, videoDownloads } from '../frontend/evidence'

const summary: AnalysisSummary = {
  contract: 'sonophase.product.v1', version: '0.3.0', mediaId: 'source', revision: 7,
  status: 'ANALYZED', settings: { window: { startIndex: 4, endIndex: 64 }, regions: [
    { id: 'probeA', role: 'probe', rect: { x: 0, y: 0, width: 0.5, height: 0.5 } }
  ] }, size: { width: 320, height: 180 }, timing: 'decoded-pts', frameCount: 61,
  intervalUs: [400, 1_000_400], metrics: [{ id: 'probeA.frequency', region: 'probeA', kind: 'frequency',
    value: 8.4, unit: 'Hz', interpretation: 'optical-baseband', interval95: [8.3, 8.5],
    systematicDeg: null, reason: null }], limitations: [], stageMs: {}
}

function engineWithSnapshot(revision = 7): SonophaseEngine {
  const snapshot = {
    before: null, after: { analysis: summary }, comparison: null,
    ai: { status: 'VALIDATED', requested: 'local', source: 'on_device', implementation: 'native-prompt', model: 'model',
      revisions: [revision], reason: null, claims: [{ template: 'INTERPRETATION',
        evidence: [{ id: 't1m1', value: 8.4, unit: 'Hz' }] }],
      guidance: [{ origin: 'deterministic', revision: 7, regionId: 'probeA', code: 'REVIEW_REGION_SUPPORT', text: 'Review' }] }
  } as unknown as EngineSnapshot
  return { getSnapshot: () => snapshot } as SonophaseEngine
}

it('maps the semantic citation and guidance to the correct live take and probe', () => {
  const view = evidenceView(engineWithSnapshot())
  expect(view.claims[0].evidence[0].references).toEqual([expect.objectContaining({ slot: 'after', revision: 7,
    mediaId: 'source', intervalUs: [400, 1_000_400], regionId: 'probeA', metric: summary.metrics[0] })])
  expect(view.guidance[0].reference).toMatchObject({ slot: 'after', regionId: 'probeA' })
  expect(evidenceView(engineWithSnapshot(8)).result).toBeNull()
})

it('forwards the exact consent and makes evidence and video sidecar downloads', async () => {
  const preview = { json: '{"evidence":true}', sha256: 'abc' }
  const sidecar = { sourceStartPtsUs: 400, timestampsUs: [0, 100] }
  const engine = {
    previewCloud: vi.fn().mockResolvedValue(preview), assist: vi.fn().mockResolvedValue({ status: 'DECLINED' }),
    exportEvidence: vi.fn().mockReturnValue('measured\n'),
    exportVideo: vi.fn().mockResolvedValue({ blob: new Blob(['frames']), sidecar })
  } as unknown as SonophaseEngine
  expect(await assistantPreview(engine)).toEqual(preview)
  const consent = { sha256: 'abc', allow: true }
  await requestAssistance(engine, 'cloud', { consent })
  expect(engine.assist).toHaveBeenCalledWith('cloud', { consent })
  const evidence = evidenceDownload(engine, 'csv')
  expect(evidence.filename).toBe('sonophase-evidence.csv')
  expect(await evidence.blob.text()).toBe('measured\n')
  const options = { startIndex: 0, endIndex: 1, codec: 'vp8', container: 'webm', audio: 'silent' } as const
  const [video, metadata] = await videoDownloads(engine, 'after', 2, options)
  expect(engine.exportVideo).toHaveBeenCalledWith('after', 2, options)
  expect(await video.blob.text()).toBe('frames')
  expect(JSON.parse(await metadata.blob.text())).toEqual(sidecar)
})
