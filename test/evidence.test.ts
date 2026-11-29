import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { EvidenceAssistant } from '../src/ai/assistant'
import { ENGINE_VERSION, type AnalysisSummary } from '../src/contracts.product'
import { evidenceCsv, evidenceJson, evidenceMarkdown, isAnalysisSummary, isExportEvidence, makeEvidence, parseEvidence,
  type FieldEvidence, type TraceEvidence } from '../src/evidence'
import { MemoryHistory, readHistoryEntry } from '../src/history'

const old = JSON.parse(readFileSync(new URL('../evidence/browser-workflow.json', import.meta.url), 'utf8')).a as AnalysisSummary

const timestampsUs = Array.from({ length: 24 }, (_, index) => index * 50_000 + 200_000)
const measured: AnalysisSummary = {
  contract: 'sonophase.product.v1', version: ENGINE_VERSION, mediaId: 'sha256:' + 'a'.repeat(64), revision: 10,
  status: 'ANALYZED', timing: 'decoded-pts', frameCount: 24, timestampsUs,
  intervalUs: [timestampsUs[0], timestampsUs.at(-1)!], size: { width: 4, height: 2 },
  sourceSize: { width: 4, height: 2 },
  settings: { window: { startIndex: 7, endIndex: 30 }, regions: [
    { id: 'probeNorth', role: 'probe', rect: { x: 0, y: 0, width: 0.5, height: 1 } }
  ], phasePair: null },
  metrics: [{
    id: 'probeNorth.frequency', kind: 'frequency', unit: 'Hz', interpretation: 'optical-baseband',
    region: 'probeNorth', value: 3.125, interval95: [3, 3.25], systematicDeg: null, reason: null
  }],
  limitations: [], stageMs: { 'spatial lock-in': 2 }, phase: null
}

const trace: TraceEvidence = {
  regionId: 'probeNorth', timestampsUs: [...timestampsUs], rawDxPx: timestampsUs.map(() => 0), rawDyPx: timestampsUs.map(() => 0),
  dxPx: timestampsUs.map(() => 0), dyPx: timestampsUs.map(() => 0), valid: timestampsUs.map(() => 1),
  reasons: timestampsUs.map(() => null), frequenciesHz: [3, 3.125, 3.25], spectralPowerFraction: [0.16, 0.9, 0.18],
  trackingMode: '2D_FULL', projectionAxis: [1, 0],
  falseAlarmP: 0.02, candidates: [{ frequencyHz: 3.125, power: 0.9, detected: true }],
  acousticStatus: 'NO_AUDIO_OPTICAL_BASEBAND_MATCH'
}

const field: FieldEvidence = {
  width: 4, height: 2, frequencyHz: 3.125, candidateId: 'probeNorth.frequency', referenceTimeUs: timestampsUs[0], interpretation: 'observed-baseband', supportedCoverage: 3 / 8,
  rollingShutterMode: 'RS_NONE_BOUND_ONLY', rollingShutterDeskewApplied: false,
  validMaskRunLengths: [4, 4], renderMaskRunLengths: [5, 3]
}

function report() {
  return makeEvidence([{ summary: measured, traces: [trace], field }], null, new EvidenceAssistant().deterministic([measured], null))
}

it('round-trips a strict new archive and validates the preserved pre-hardening summary and archive version', () => {
  const modern = report()
  expect(modern.schema).toBe('sonophase.evidence.product.v2')
  expect(parseEvidence(evidenceJson(modern))).toEqual(modern)
  expect(evidenceCsv(modern)).toContain('"probeNorth"')
  expect(evidenceMarkdown(modern)).toContain('nominal 95% interval')
  expect(old.version).toBe('0.1.0')
  expect(isAnalysisSummary(old)).toBe(true)
  const archived = { schema: 'sonophase.evidence.product.v1', engine: '0.1.0', createdAt: '2026-11-29T13:00:00.000Z',
    analyses: [{ summary: old, traces: structuredClone(old.settings.regions.filter(region => region.role === 'probe').map(region => ({
      ...trace, regionId: region.id, timestampsUs: old.timestampsUs,
      rawDxPx: old.timestampsUs!.map(() => 0), rawDyPx: old.timestampsUs!.map(() => 0),
      dxPx: old.timestampsUs!.map(() => 0), dyPx: old.timestampsUs!.map(() => 0), valid: old.timestampsUs!.map(() => 1),
      reasons: old.timestampsUs!.map(() => null)
    }))), field: null }], ai: null, comparison: null }
  expect(parseEvidence(JSON.stringify(archived))).toEqual(archived)
  expect(isExportEvidence({ ...archived, schema: modern.schema })).toBe(false)
  const previousV2 = { ...modern, engine: '0.2.0',
    analyses: modern.analyses.map(entry => ({ ...entry, summary: { ...entry.summary, version: '0.2.0' } })) }
  expect(parseEvidence(JSON.stringify(previousV2))).toEqual(previousV2)
})

it.each([
  (x: any) => { x.settings.window = { startIndex: 1000, endIndex: -1 } },
  (x: any) => { x.settings.regions[0].rect.width = Number.POSITIVE_INFINITY },
  (x: any) => { x.settings.regions[0].rect.x = 1 },
  (x: any) => { x.settings.regions.push(x.settings.regions[0]) },
  (x: any) => { x.timing = 'bogus' },
  (x: any) => { x.timestampsUs[3] = x.timestampsUs[2] },
  (x: any) => { x.intervalUs[0]-- },
  (x: any) => { x.metrics[0].kind = 'forged'; x.metrics[0].reason = 'unsupported' },
  (x: any) => { x.metrics[0].reason = 'TIMESTAMP_GAPS' },
  (x: any) => { x.metrics[0].unit = 'ratio' },
  (x: any) => { x.metrics[0].value = Number.POSITIVE_INFINITY },
  (x: any) => { x.metrics[0].value = null },
  (x: any) => { x.metrics[0].region = 'unbound' },
  (x: any) => { x.metrics[0].interval95 = [3.25, 3] },
  (x: any) => { x.metrics[0].uncertaintyMethod = 'unverified' },
  (x: any) => { x.metrics[0].uncertaintyMethod = 'EXACT_TIME_OU'; x.metrics[0].interval95 = null },
  (x: any) => { x.metrics = [x.metrics[0], x.metrics[0]] },
  (x: any) => { x.stageMs.background = Number.NaN },
  (x: any) => { x.phase = { status: 'AVAILABLE' } }
])('rejects malformed summary state | case %#', mutate => {
  const forged = structuredClone(measured)
  mutate(forged)
  expect(isAnalysisSummary(forged)).toBe(false)
})

it.each([
  (x: any) => { x.analyses = []; x.comparison = { outcome: 'forged', differenceHz: 999 } },
  (x: any) => { x.analyses = []; x.ai = { status: 'VALIDATED', claims: [{ forged: true }] } },
  (x: any) => { x.ai.status = 'UNKNOWN' },
  (x: any) => { x.ai.status = 'VALIDATED'; x.ai.source = 'in_cloud' },
  (x: any) => { x.ai.revisions[0]++ },
  (x: any) => { x.ai.claims[0].evidence[0].value += 1 },
  (x: any) => { x.ai.claims[0].evidence[0].id = 't2m1' },
  (x: any) => { x.ai.guidance[0].code = 'UNKNOWN' },
  (x: any) => { x.analyses[0].field.renderMaskRunLengths = [3, 3, 2] },
  (x: any) => { x.analyses[0].field.renderMaskRunLengths = [0, 100] },
  (x: any) => { x.analyses[0].field.supportedCoverage = 1 },
  (x: any) => { x.analyses[0].field.frequencyHz = 900 },
  (x: any) => { x.analyses[0].field.candidateId = 'probeNorth.conditional-frequency' },
  (x: any) => { x.analyses[0].field.referenceTimeUs++ },
  (x: any) => { x.analyses[0].traces[0].timestampsUs[3]++ },
  (x: any) => { x.analyses[0].traces[0].dxPx[3] = null },
  (x: any) => { x.analyses[0].traces[0].frequenciesHz = Array(20_000).fill(1) },
  (x: any) => { x.analyses.push(x.analyses[0]) }
])('fails an adversarial report at import and export | case %#', mutate => {
  const forged = structuredClone(report())
  mutate(forged)
  expect(isExportEvidence(forged)).toBe(false)
  expect(() => parseEvidence(JSON.stringify(forged))).toThrow('INVALID_EVIDENCE_IMPORT')
  expect(() => evidenceJson(forged)).toThrow('INVALID_EVIDENCE_EXPORT')
})

it('bounds the incoming JSON and rejects own accessors without invoking them', () => {
  expect(() => parseEvidence(' '.repeat(4_500_001))).toThrow('INVALID_EVIDENCE_IMPORT')
  let accessed = false
  const trap = { ...measured }
  Object.defineProperty(trap, 'metrics', { get() { accessed = true; return measured.metrics } })
  expect(isAnalysisSummary(trap)).toBe(false)
  expect(accessed).toBe(false)
})

it('handles malformed history records and preserves the legacy engine version', async () => {
  const id = 'e0df2ee7-e72f-42db-8ca9-220ed52db9fb'
  const legacy = { id, savedAt: '2026-11-29T12:00:00.000Z', analysis: old }
  expect(readHistoryEntry(legacy)?.analysis.version).toBe('0.1.0')
  expect(readHistoryEntry({ ...legacy, analysis: measured })).toBeNull()
  expect(readHistoryEntry({ ...legacy, schema: 'sonophase.history.v2', analysis: measured })?.analysis.version).toBe(ENGINE_VERSION)
  for (const record of [null, { ...legacy, id: 1 }, { ...legacy, savedAt: 'tomorrow' },
    { ...legacy, mystery: true }, { ...legacy, schema: 'unknown' }]) expect(readHistoryEntry(record)).toBeNull()
  const history = new MemoryHistory()
  const entry = await history.save(measured)
  expect((await history.list())[0]).toEqual(entry)
  await expect(history.save({ ...measured, frameCount: 1000 })).rejects.toThrow('INVALID_HISTORY_ANALYSIS')
})

it('exposes a missing-probe phase abstention without inventing a metric or reference', () => {
  const selected = { referenceRegionId: 'probeNorth', targetRegionId: 'missing' }
  const short: AnalysisSummary = {
    ...measured, settings: { ...measured.settings, phasePair: selected },
    phase: { pair: selected, mode: 'optical-baseband', selection: 'explicit', status: 'WITHHELD', reason: 'MISSING_PHASE_PROBE',
      referenceCandidateId: null, targetCandidateId: null, fittedFrequencyHz: null, sharedAxis: null, aperture: null, exposureMs: null, readout: null }
  }
  expect(isAnalysisSummary(short)).toBe(true)
  expect(isAnalysisSummary({ ...short, phase: { ...short.phase!, targetCandidateId: 'probeNorth.frequency' } })).toBe(false)
})

it('validates secondary optical summaries and nested metrics and rejects forged secondary state', () => {
  const longStamps = Array.from({ length: 150 }, (_, index) => index * 20_000 + 200_000)
  const longMeasured: AnalysisSummary = {
    ...measured,
    frameCount: 150,
    timestampsUs: longStamps,
    intervalUs: [longStamps[0], longStamps.at(-1)!],
    settings: { ...measured.settings, window: { startIndex: 0, endIndex: 149 }, secondaryOpticalRegionId: 'probeNorth' }
  }
  const longTrace: TraceEvidence = {
    ...trace,
    timestampsUs: [...longStamps],
    rawDxPx: longStamps.map(() => 0),
    rawDyPx: longStamps.map(() => 0),
    dxPx: longStamps.map(() => 0),
    dyPx: longStamps.map(() => 0),
    valid: longStamps.map(() => 1),
    reasons: longStamps.map(() => null)
  }
  const withSecondary: AnalysisSummary = {
    ...longMeasured,
    metrics: [
      ...longMeasured.metrics,
      {
        id: 'probeNorth.nested-primary', kind: 'frequency', unit: 'Hz', interpretation: 'optical-baseband',
        region: 'probeNorth', value: 17.12, interval95: [17.09, 17.15], uncertaintyMethod: 'NESTED_JOINT',
        systematicDeg: null, reason: null
      },
      {
        id: 'probeNorth.nested-secondary', kind: 'frequency', unit: 'Hz', interpretation: 'optical-baseband',
        region: 'probeNorth', value: 7.86, interval95: [7.83, 7.89], uncertaintyMethod: 'NESTED_JOINT',
        systematicDeg: null, reason: null
      }
    ],
    secondaryOptical: {
      regionId: 'probeNorth', status: 'SUPPORTED', reason: null, originPtsUs: longStamps[0],
      observedCount: 150, discoveredHz: [17.12, 7.86], noToneP: 0.015, primaryOnlyP: 0.02,
      jointBootstrapRetained: 199, metricIds: ['probeNorth.nested-primary', 'probeNorth.nested-secondary']
    }
  }
  expect(isAnalysisSummary(withSecondary)).toBe(true)
  const reportWithSecondary = makeEvidence([{ summary: withSecondary, traces: [longTrace], field }], null, null)
  expect(parseEvidence(evidenceJson(reportWithSecondary))).toEqual(reportWithSecondary)
  expect(evidenceMarkdown(reportWithSecondary)).toContain('Secondary optical check on `probeNorth`')

  const discoveryOnly: AnalysisSummary = {
    ...longMeasured,
    secondaryOptical: {
      regionId: 'probeNorth', status: 'DISCOVERY_ONLY', reason: 'CARRIER_OR_SIDEBAND_AMBIGUITY',
      originPtsUs: longStamps[0], observedCount: 150, discoveredHz: [12.09, 24.18],
      noToneP: null, primaryOnlyP: null, jointBootstrapRetained: 0, metricIds: null
    }
  }
  expect(isAnalysisSummary(discoveryOnly)).toBe(true)

  for (const mutate of [
    (x: any) => { delete x.settings.secondaryOpticalRegionId },
    (x: any) => { x.secondaryOptical.observedCount = 151 },
    (x: any) => { x.secondaryOptical.noToneP = 0.2 },
    (x: any) => { x.secondaryOptical.primaryOnlyP = 0.2 },
    (x: any) => { x.secondaryOptical.metricIds = ['probeNorth.nested-primary', 'probeNorth.frequency'] },
    (x: any) => { x.metrics.pop() },
    (x: any) => { x.secondaryOptical.status = 'DISCOVERY_ONLY'; x.secondaryOptical.reason = 'NO_RESOLVABLE_PAIR'; x.secondaryOptical.metricIds = null },
    (x: any) => { x.version = '0.2.0' },
    (x: any) => { x.metrics[0].uncertaintyMethod = 'NESTED_JOINT' }
  ]) {
    const forged = structuredClone(withSecondary)
    mutate(forged)
    expect(isAnalysisSummary(forged)).toBe(false)
  }
})
