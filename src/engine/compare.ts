import type { Comparison, ComparisonOptions, ComparisonPhaseStatus, ComparisonReason, PhasePair } from '../contracts.product'
import { compareBootstrap, wrapDegrees, type JointUncertainty } from '../dsp/statistics'
import type { SolvedAnalysis } from './analyze'

function relative(analysis: SolvedAnalysis): JointUncertainty | null {
  const metric = analysis.summary.metrics.find(item => item.kind === 'relative-phase')
  if (!analysis.phase || metric?.value == null) return null
  const { raw, rollingCorrectionDeg } = analysis.phase
  return { ...raw, phaseDegrees: metric.value, phaseSystematicBoundDegrees: metric.systematicDeg,
    phaseReplicatesDegrees: raw.phaseReplicatesDegrees.map(phase => wrapDegrees(phase - rollingCorrectionDeg)) }
}

function comparablePair(a: PhasePair, b: PhasePair, regionId: string) {
  return (regionId === a.referenceRegionId || regionId === a.targetRegionId) &&
    a.referenceRegionId === b.referenceRegionId && a.targetRegionId === b.targetRegionId
}

function phaseConventionsMatch(before: SolvedAnalysis, after: SolvedAnalysis): boolean {
  const a = before.summary.phase!
  const b = after.summary.phase!
  if (!a.sharedAxis || !b.sharedAxis || !a.readout || !b.readout) return false
  const dot = a.sharedAxis[0] * b.sharedAxis[0] + a.sharedAxis[1] * b.sharedAxis[1]
  return Math.abs(dot) >= Math.cos(10 * Math.PI / 180) && a.aperture === b.aperture && a.mode === b.mode &&
    a.referenceCandidateId === b.referenceCandidateId && a.targetCandidateId === b.targetCandidateId &&
    a.exposureMs === b.exposureMs && a.readout.mode === b.readout.mode &&
    a.readout.axis === b.readout.axis && a.readout.applied === b.readout.applied &&
    before.stabilization?.mode === after.stabilization?.mode
}

function comparePhase(before: SolvedAnalysis, after: SolvedAnalysis, base: Comparison): Comparison {
  const a = before.summary.phase
  const b = after.summary.phase
  const reject = (phaseStatus: ComparisonPhaseStatus): Comparison => ({ ...base, phaseStatus })
  if (!a || !b) return reject('PAIR_NOT_SELECTED')
  if (!comparablePair(a.pair, b.pair, base.regionId!)) return reject('PAIR_NOT_MATCHED')
  const paired = { ...base, phasePair: a.pair }
  if (base.acquisition !== 'independent') return { ...paired, phaseStatus: 'ACQUISITION_UNVERIFIED' }
  if (base.phaseReference !== 'common-oriented-axes') return { ...paired, phaseStatus: 'PHASE_REFERENCE_UNVERIFIED' }
  if (a.status !== 'AVAILABLE' || b.status !== 'AVAILABLE') return { ...paired, phaseStatus: 'PHASE_UNCERTAINTY_UNAVAILABLE' }
  if (!phaseConventionsMatch(before, after)) return { ...paired, phaseStatus: 'INCOMPATIBLE_PHASE_CONVENTIONS' }
  const first = relative(before)
  const second = relative(after)
  if (!first || !second) return { ...paired, phaseStatus: 'PHASE_UNCERTAINTY_UNAVAILABLE' }
  const phase = compareBootstrap(first, second)
  const half = phase.phaseShiftHalfWidth95Degrees
  const difference = phase.phaseShiftDegrees
  const systematic = phase.phaseSystematicBoundDegrees
  if (half == null || difference == null || systematic == null) return { ...paired, phaseStatus: 'PHASE_UNCERTAINTY_UNAVAILABLE' }
  if (systematic > Math.max(Math.abs(difference), half)) {
    return { ...paired, phaseStatus: 'SYSTEMATIC_BOUND_DOMINATES', phaseSystematicDeg: systematic }
  }
  return { ...paired, phaseStatus: 'AVAILABLE', phaseDifferenceDeg: difference,
    phaseIntervalOffsets95Deg: [-half, half], phaseSystematicDeg: systematic }
}

export function compareAnalyses(
  before: SolvedAnalysis, after: SolvedAnalysis, regionId: string, options: ComparisonOptions = {}
): Comparison {
  const a = before.regions.find(region => region.id === regionId)
  const b = after.regions.find(region => region.id === regionId)
  const s = before.summary
  const t = after.summary
  const acquisition = options.acquisition ?? 'unknown'
  const phaseReference = options.phaseReference ?? 'unverified'
  if (!['unknown', 'independent', 'shared'].includes(acquisition) ||
      !['unverified', 'common-oriented-axes'].includes(phaseReference)) throw new RangeError('INVALID_COMPARISON_OPTIONS')
  const base: Comparison = { outcome: 'INCOMPARABLE', beforeRevision: s.revision, afterRevision: t.revision,
    differenceHz: null, phaseDifferenceDeg: null, phaseIntervalOffsets95Deg: null,
    phaseSystematicDeg: null, interval95Hz: null, reasons: [], regionId, acquisition, phaseReference,
    frequencyStatus: 'UNAVAILABLE', phaseStatus: 'PHASE_UNCERTAINTY_UNAVAILABLE', phasePair: null, reasonCodes: [] }
  const reject = (code: ComparisonReason, explanation: string) => ({ ...base, reasonCodes: [code], reasons: [explanation] })
  if (s.mediaId === t.mediaId) return reject('SAME_SOURCE', 'Use distinct source recordings for an independent-take comparison.')
  if (!a?.uncertainty || !b?.uncertainty) return reject('REGION_UNAVAILABLE', 'Both matched regions require a supported tone and uncertainty.')
  if ((s.timing === 'assumed-period') !== (t.timing === 'assumed-period')) {
    return reject('TIMING_PROVENANCE_MISMATCH', 'Supplied uniform timing and observed timing have different provenance.')
  }
  const fsA = a.spectrum.sampleRateHz
  const fsB = b.spectrum.sampleRateHz
  if (fsA == null || fsB == null || Math.abs(fsA - fsB) > 0.02 * Math.min(fsA, fsB)) {
    return reject('SAMPLING_ENVELOPE_MISMATCH', 'The baseband sampling envelopes differ.')
  }
  if (a.uncertainty.frequencyHz == null || b.uncertainty.frequencyHz == null) {
    return reject('UNCERTAINTY_UNAVAILABLE', 'Both matched estimates require an identified frequency.')
  }
  if (a.uncertainty.frequencyInterpretation !== b.uncertainty.frequencyInterpretation) {
    return reject('INCOMPATIBLE_FREQUENCY_INTERPRETATION', 'The matched frequencies have different interpretations.')
  }
  if (acquisition !== 'independent') {
    return comparePhase(before, after, { ...base, outcome: 'DESCRIPTIVE_ONLY', frequencyStatus: 'DESCRIPTIVE_ONLY',
      differenceHz: b.uncertainty.frequencyHz - a.uncertainty.frequencyHz,
      reasonCodes: ['ACQUISITION_UNVERIFIED'], reasons: ['The point difference is descriptive. Inference requires independently acquired takes.'] })
  }
  const result = compareBootstrap(a.uncertainty, b.uncertainty)
  if (!result.shiftCi95Hz || (result.status !== 'SHIFT_DETECTED' && result.status !== 'NO_SIGNIFICANT_SHIFT')) {
    return reject('UNCERTAINTY_UNAVAILABLE', 'Both matched estimates require bootstrap uncertainty.')
  }
  return comparePhase(before, after, { ...base, outcome: result.status, frequencyStatus: 'INFERENTIAL',
    differenceHz: result.shiftHz, interval95Hz: result.shiftCi95Hz,
    reasons: ['Inference uses independent resampling under the supplied acquisition declaration.'] })
}
