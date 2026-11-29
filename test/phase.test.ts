import { describe, expect, it } from 'vitest'
import type { AnalysisSettings, AnalysisSummary, PhasePair } from '../src/contracts.product'
import { ENGINE_VERSION, PRODUCT_CONTRACT } from '../src/contracts.product'
import { analyzeSpectrum } from '../src/dsp/spectral'
import { resolveAlias } from '../src/dsp/acoustic'
import { jointBootstrap, wrapDegrees } from '../src/dsp/statistics'
import { seededRandom } from '../src/dsp/statistics/random'
import type { OpticalBatch, TrackTrace } from '../src/dsp/tracking'
import type { StabilizationResult } from '../src/dsp/stabilization'
import type { RegionAnalysis, SolvedAnalysis } from '../src/engine/analyze'
import { compareAnalyses } from '../src/engine/compare'
import { measurePhasePair, selectedPhase } from '../src/engine/phase'

const n = 140
const batch: OpticalBatch = { width: 120, height: 100, lumaPixels: new Uint8Array(120 * 100 * n),
  timestampsUs: Float64Array.from({ length: n }, (_, i) => 35_000 + Math.round(i * 1e6 / 60)) }
const stabilization: StabilizationResult = {
  mode: 'OFF', dxPx: null, dyPx: null, usableFrames: n, maxHalfDisagreementPx: null,
  rmsHalfDisagreementPx: null, rejectionReason: null
}
const names = ['stationary-reference', 'moving-tip'] as const
const pair: PhasePair = { referenceRegionId: names[0], targetRegionId: names[1] }
const settings: AnalysisSettings = { window: { startIndex: 0, endIndex: n - 1 }, regions: names.map((id, i) =>
  ({ id, role: 'probe', rect: { x: 0.1, y: 0.1 + 0.5 * i, width: 0.2, height: 0.2 } })), phasePair: pair }
const knownReadout = { rollingShutterMode: 'RS_NONE_BOUND_ONLY', maxAssumedReadoutMs: 0 } as const

function region(id: string, frequency: number, phaseDeg: number, axis: [number, number], seed: number): RegionAnalysis {
  const random = seededRandom(seed)
  const values = batch.timestampsUs.map(us => 0.6 * Math.cos(2 * Math.PI * frequency * (us - batch.timestampsUs[0]) / 1e6 +
    phaseDeg * Math.PI / 180) + 0.035 * random.gaussian())
  const track: TrackTrace = { timestampsUs: batch.timestampsUs, dxPx: values.map(value => axis[0] * value),
    dyPx: values.map(value => axis[1] * value), valid: new Uint8Array(n).fill(1), reasons: Array(n).fill(null),
    trackingMode: '2D_FULL', principalAxisUnit: axis, conditionRatio: 0.4, meanImageResidualLuma: 0.5, usableFrames: n }
  const trace = { timestampsUs: batch.timestampsUs, values, valid: track.valid }
  const spectrum = analyzeSpectrum(trace)
  return { id, bounds: { x: 12, y: id === names[0] ? 10 : 60, width: 24, height: 20 }, raw: track,
    corrected: track, projection: axis, spectrum, alias: resolveAlias(trace, spectrum, null),
    uncertainty: spectrum.frequencyHz === null ? null : jointBootstrap(trace, null, spectrum.frequencyHz) }
}

const reference = region(names[0], 9.3, 10, [1, 0], 111)
const target = region(names[1], 9.3, 48, [1, 0], 222)

describe('ordered phase pair', () => {
  it('honors stable legacy A/B when omitted and supports explicit null and unrelated IDs', () => {
    const legacy = { ...settings, phasePair: undefined, regions: settings.regions.map((region, i) => ({ ...region, id: i ? 'B' : 'A' })) }
    expect(selectedPhase(legacy)).toMatchObject({ selection: 'legacy-ab', pair: { referenceRegionId: 'A', targetRegionId: 'B' } })
    expect(selectedPhase({ ...legacy, phasePair: null })).toBeNull()
    expect(selectedPhase({ ...settings, phasePair: undefined })).toBeNull()
  })

  it('estimates an arbitrary named pair independently of a field and reverses its circular sign', () => {
    const one = measurePhasePair(selectedPhase(settings)!, settings, [reference, target], batch, knownReadout, stabilization, null)
    const reversed = { ...settings, phasePair: { referenceRegionId: names[1], targetRegionId: names[0] } }
    const two = measurePhasePair(selectedPhase(reversed)!, reversed, [reference, target], batch, knownReadout, stabilization, null)
    expect(one.summary.status).toBe('AVAILABLE')
    expect(one.metric.value).toBeCloseTo(38, 0)
    expect(two.metric.value).toBeCloseTo(-38, 0)
    expect(Math.abs(wrapDegrees(one.metric.value! + two.metric.value!))).toBeLessThan(0.1)
    expect(one.summary.readout?.systematicDeg).toBe(0)
  })

  it('withholds typed reasons for missing probe, incompatible frequency or axis, and unavailable conditional mode', () => {
    const wrongMode = { ...settings, phasePair: { ...pair, mode: 'conditional-audio' as const } }
    const why = (second?: RegionAnalysis, selection = settings) => measurePhasePair(selectedPhase(selection)!,
      selection, second ? [reference, second] : [reference], batch, knownReadout, stabilization, null).summary.reason
    expect(why()).toBe('MISSING_PHASE_PROBE')
    expect(why(region(names[1], 12.2, 48, [1, 0], 222))).toBe('INCOMPATIBLE_PROBE_FREQUENCIES')
    expect(why(region(names[1], 9.3, 48, [0, 1], 222))).toBe('INCOMPATIBLE_PROBE_AXES')
    expect(why(target, wrongMode)).toBe('PHASE_CANDIDATE_UNAVAILABLE')
  })

  it('keeps frequency inference separate from matched phase provenance and its systematic bound', () => {
    const solved = (revision: number, frequency: number, phase: number, bound: number, phasePair = pair): SolvedAnalysis => {
      const regions = [region(names[0], frequency, 10, [1, 0], 100 + revision),
        region(names[1], frequency, phase, [1, 0], 200 + revision)]
      const takeSettings = { ...settings, phasePair }
      const result = measurePhasePair(selectedPhase(takeSettings)!, takeSettings, regions, batch,
        { ...knownReadout, maxAssumedReadoutMs: bound }, stabilization, null)
      const summary: AnalysisSummary = { contract: PRODUCT_CONTRACT, version: ENGINE_VERSION,
        mediaId: 'fixture-' + revision, revision, status: 'ANALYZED', settings: takeSettings, size: batch, timing: 'decoded-pts',
        frameCount: n, intervalUs: [batch.timestampsUs[0], batch.timestampsUs.at(-1)!], metrics: [result.metric],
        limitations: [], stageMs: {}, phase: result.summary }
      return { summary, regions, stabilization, field: null, audioSpectrum: null, phase: result.raw && result.summary.readout
        ? { raw: result.raw, rollingCorrectionDeg: result.summary.readout.correctionDeg } : null }
    }
    const first = solved(1, 9.3, 48, 25)
    const next = solved(2, 11.3, 51, 25)
    const options = { acquisition: 'independent', phaseReference: 'common-oriented-axes' } as const
    expect(compareAnalyses(first, next, names[0])).toMatchObject({ outcome: 'DESCRIPTIVE_ONLY', interval95Hz: null })
    expect(compareAnalyses(first, next, names[0], options)).toMatchObject({
      outcome: 'SHIFT_DETECTED', phaseStatus: 'SYSTEMATIC_BOUND_DOMINATES', phaseDifferenceDeg: null
    })
    const flipped = solved(3, 11.3, 51, 0, { referenceRegionId: names[1], targetRegionId: names[0] })
    expect(compareAnalyses(first, flipped, names[0], options).phaseStatus).toBe('PAIR_NOT_MATCHED')
    const exact = compareAnalyses(solved(4, 9.3, 48, 0), solved(5, 11.3, 51, 0), names[1], options)
    expect(exact.phaseStatus).toBe('AVAILABLE')
    expect(exact.phaseDifferenceDeg).toBeCloseTo(3, 0)
  })
})
