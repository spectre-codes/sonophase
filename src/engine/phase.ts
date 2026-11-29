import type { AnalysisSettings, Metric, PhaseMeasurement, PhaseMode, PhaseReason } from '../contracts.product'
import { estimateField, rollingShutterForPoints, type RollingShutterOptions, type SpatialField } from '../dsp/field'
import { resolveRollingShutter } from '../dsp/field/calibration'
import type { StabilizationResult } from '../dsp/stabilization'
import type { OpticalBatch, PixelBounds, TrackTrace } from '../dsp/tracking'
import { jointBootstrap, wrapDegrees, type JointUncertainty } from '../dsp/statistics'
import type { SignalTrace } from '../dsp/spectral'
import type { RegionAnalysis } from './analyze'

type SelectedPhase = Pick<PhaseMeasurement, 'pair' | 'mode' | 'selection'>

export function selectedPhase(settings: AnalysisSettings): SelectedPhase | null {
  if (settings.phasePair === null) return null
  if (settings.phasePair) return { pair: settings.phasePair, mode: settings.phasePair.mode ?? 'optical-baseband', selection: 'explicit' }
  const probes = new Set(settings.regions.filter(region => region.role === 'probe').map(region => region.id))
  return probes.has('A') && probes.has('B') ? {
    pair: { referenceRegionId: 'A', targetRegionId: 'B' }, mode: 'optical-baseband', selection: 'legacy-ab'
  } : null
}

export function emptyPhase(selection: SelectedPhase, settings: AnalysisSettings, reason: PhaseReason): PhaseMeasurement {
  return { ...selection, status: 'WITHHELD', reason, referenceCandidateId: null, targetCandidateId: null,
    fittedFrequencyHz: null, sharedAxis: null, aperture: null, exposureMs: settings.exposureMs ?? null, readout: null }
}

export function projectTrace(trace: TrackTrace, axis: readonly [number, number] | null): SignalTrace {
  return {
    timestampsUs: trace.timestampsUs,
    valid: trace.valid,
    values: axis ? trace.dxPx.map((x, i) => axis[0] * x + axis[1] * trace.dyPx[i]) : new Float64Array(trace.valid.length).fill(NaN)
  }
}

function sharedAxis(first: RegionAnalysis, second: RegionAnalysis): readonly [number, number] | null {
  const a = first.projection
  const b = second.projection
  if (!a || !b) return null
  const aAperture = first.corrected.trackingMode === '1D_APERTURE_NORMAL'
  const bAperture = second.corrected.trackingMode === '1D_APERTURE_NORMAL'
  const dot = a[0] * b[0] + a[1] * b[1]
  if (Math.abs(dot) < Math.cos((aAperture || bAperture ? 5 : 30) * Math.PI / 180)) return null
  if (aAperture !== bAperture) return aAperture ? a : b
  const x = a[0] + Math.sign(dot) * b[0]
  const y = a[1] + Math.sign(dot) * b[1]
  const length = Math.hypot(x, y)
  return [x / length, y / length]
}

function phaseFrequency(region: RegionAnalysis, mode: PhaseMode): number | null {
  if (!region.uncertainty?.frequencyCi95Hz) return null
  return mode === 'conditional-audio' ? region.alias.conditionalFrequencyHz : region.spectrum.frequencyHz
}

function center(bounds: PixelBounds) {
  return { x: bounds.x + (bounds.width - 1) / 2, y: bounds.y + (bounds.height - 1) / 2 }
}

export interface PairResult {
  summary: PhaseMeasurement
  metric: Metric
  raw: JointUncertainty | null
}

export function measurePhasePair(
  selection: SelectedPhase,
  settings: AnalysisSettings,
  regions: readonly RegionAnalysis[],
  batch: OpticalBatch,
  calibration: RollingShutterOptions,
  stabilization: StabilizationResult,
  field: SpatialField | null,
  signal?: AbortSignal
): PairResult {
  let summary = emptyPhase(selection, settings, 'MISSING_PHASE_PROBE')
  const metric: Metric = { id: 'relative-phase', kind: 'relative-phase', region: null, unit: 'deg', value: null,
    interpretation: selection.mode === 'optical-baseband' ? 'observed' : 'conditional-audio',
    interval95: null, systematicDeg: null, reason: summary.reason }
  function withheld(reason: PhaseReason): PairResult {
    return { summary: { ...summary, reason }, metric: { ...metric, reason }, raw: null }
  }

  const { referenceRegionId, targetRegionId } = selection.pair
  const reference = regions.find(region => region.id === referenceRegionId)
  const target = regions.find(region => region.id === targetRegionId)
  if (!reference || !target || reference === target) return withheld('MISSING_PHASE_PROBE')
  const referenceHz = phaseFrequency(reference, selection.mode)
  const targetHz = phaseFrequency(target, selection.mode)
  const suffix = selection.mode === 'conditional-audio' ? '.conditional-frequency' : '.frequency'
  summary = { ...summary, referenceCandidateId: referenceHz == null ? null : reference.id + suffix,
    targetCandidateId: targetHz == null ? null : target.id + suffix }
  if (referenceHz == null || targetHz == null) return withheld('PHASE_CANDIDATE_UNAVAILABLE')
  const durationUs = batch.timestampsUs.at(-1)! - batch.timestampsUs[0]
  const basebandDifference = Math.abs(reference.spectrum.frequencyHz! - target.spectrum.frequencyHz!)
  if (Math.max(Math.abs(referenceHz - targetHz), basebandDifference) > 0.25e6 / durationUs) return withheld('INCOMPATIBLE_PROBE_FREQUENCIES')

  const axis = sharedAxis(reference, target)
  const aperture = reference.corrected.trackingMode === '1D_APERTURE_NORMAL' || target.corrected.trackingMode === '1D_APERTURE_NORMAL'
  summary = { ...summary, sharedAxis: axis, aperture }
  if (!axis) return withheld('INCOMPATIBLE_PROBE_AXES')
  const raw = jointBootstrap(projectTrace(reference.corrected, axis), projectTrace(target.corrected, axis),
    (referenceHz + targetHz) / 2, { signal })
  if (raw.frequencyHz === null || raw.phaseDegrees === null || raw.phaseHalfWidth95Degrees === null) {
    return withheld('PHASE_UNCERTAINTY_UNAVAILABLE')
  }
  const frequency = raw.frequencyHz
  summary = { ...summary, fittedFrequencyHz: frequency }
  const strip = calibration.stripPatchBounds
  const readout = calibration.rollingShutterMode === 'RS_CALIBRATED_SINGLE_PHASE_STRIP' && strip
    ? (field && Math.abs(field.frequencyHz - frequency) <= 1e-6 ? field.rollingShutter :
      estimateField(batch, { frequencyHz: frequency, support: [strip], stabilization, calibration, signal }).rollingShutter)
    : resolveRollingShutter(null, frequency, calibration)
  if (readout.reason) return withheld('PHASE_CALIBRATION_UNAVAILABLE')
  const correction = rollingShutterForPoints(readout, center(reference.bounds), center(target.bounds), frequency, batch.width, batch.height)
  const value = wrapDegrees(raw.phaseDegrees - correction.correctionDeg)
  const half = raw.phaseHalfWidth95Degrees
  return {
    summary: { ...summary, status: 'AVAILABLE', reason: null, readout: { mode: readout.mode, axis: readout.axis,
      applied: readout.applied, correctionDeg: correction.correctionDeg, systematicDeg: correction.systematicBoundDeg } },
    metric: { ...metric, value, reason: null, interval95: [value - half, value + half],
      systematicDeg: correction.systematicBoundDeg, ...(raw.method ? { uncertaintyMethod: raw.method } : {}) },
    raw
  }
}
