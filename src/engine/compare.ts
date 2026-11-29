import type { Comparison } from '../contracts.product'
import { compareBootstrap, wrapDegrees, type JointUncertainty } from '../dsp/statistics'
import type { SolvedAnalysis } from './analyze'

export function compareAnalyses(before: SolvedAnalysis, after: SolvedAnalysis, regionId: string): Comparison {
  const a = before.regions.find(region => region.id === regionId)
  const b = after.regions.find(region => region.id === regionId)
  const s = before.summary
  const t = after.summary
  const base: Comparison = { outcome: 'INCOMPARABLE', beforeRevision: s.revision, afterRevision: t.revision,
    differenceHz: null, phaseDifferenceDeg: null, phaseIntervalOffsets95Deg: null,
    phaseSystematicDeg: null, interval95Hz: null, reasons: [] }
  if (s.mediaId === t.mediaId) return { ...base, reasons: ['Independent-recording uncertainty requires distinct source recordings.'] }
  if (!a?.uncertainty || !b?.uncertainty) return { ...base, reasons: ['Both matched regions require a supported tone and uncertainty.'] }
  if ((s.timing === 'assumed-period') !== (t.timing === 'assumed-period')) {
    return { ...base, reasons: ['Supplied uniform timing and observed timing have different provenance.'] }
  }
  const fsA = a.spectrum.sampleRateHz
  const fsB = b.spectrum.sampleRateHz
  if (fsA == null || fsB == null || Math.abs(fsA - fsB) > 0.02 * Math.min(fsA, fsB)) {
    return { ...base, reasons: ['The baseband sampling envelopes differ.'] }
  }
  const result = compareBootstrap(a.uncertainty, b.uncertainty)
  if (!result.shiftCi95Hz || (result.status !== 'SHIFT_DETECTED' && result.status !== 'NO_SIGNIFICANT_SHIFT')) {
    return { ...base, reasons: [result.status] }
  }
  const relative = (analysis: SolvedAnalysis): JointUncertainty | null => {
    const metric = analysis.summary.metrics.find(item => item.kind === 'relative-phase')
    if (!analysis.phase || metric?.value == null) return null
    const { raw, rollingCorrectionDeg } = analysis.phase
    return { ...raw, phaseDegrees: metric.value, phaseSystematicBoundDegrees: metric.systematicDeg,
      phaseReplicatesDegrees: raw.phaseReplicatesDegrees.map(phase => wrapDegrees(phase - rollingCorrectionDeg)) }
  }
  const phaseA = relative(before), phaseB = relative(after)
  const phase = phaseA && phaseB && (s.settings.calibration?.mode ?? 'RS_NONE_BOUND_ONLY') ===
    (t.settings.calibration?.mode ?? 'RS_NONE_BOUND_ONLY') ? compareBootstrap(phaseA, phaseB) : null
  const half = phase?.phaseShiftHalfWidth95Degrees
  return { ...base, outcome: result.status, differenceHz: result.shiftHz, interval95Hz: result.shiftCi95Hz,
    phaseDifferenceDeg: phase?.phaseShiftDegrees ?? null,
    phaseIntervalOffsets95Deg: half != null ? [-half, half] : null,
    phaseSystematicDeg: phase?.phaseSystematicBoundDegrees ?? null,
    reasons: ['Uncertainty uses independent take resampling.'] }
}
