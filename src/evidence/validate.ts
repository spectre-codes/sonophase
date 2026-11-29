import { ENGINE_VERSION, PRODUCT_CONTRACT, type AnalysisSummary, type AnalysisSettings,
  type Comparison, type Metric, type PhaseMeasurement, type PhasePair } from '../contracts.product'
import type { FieldEvidence, TraceEvidence } from './index'
import { validAuditClaims } from '../ai/assistant'
import type { AiResult } from '../ai/assistant'
import {
  analysisStatuses, finite, integer, interpretations, isoDate, items, keys, member, metricKinds, metricReasons,
  metricSemantics, metricUnits, metricValue, outcomes, pair, plainRecord, readoutModes, regionId,
  safeCheck, secondaryReasons, text, timingOrigins, trackingFailures
} from './shape'

const readoutAxes = ['+x', '-x', '+y', '-y'] as const
const phaseModes = ['optical-baseband', 'conditional-audio'] as const
const phaseReasons = [
  'MISSING_PHASE_PROBE', 'PHASE_CANDIDATE_UNAVAILABLE', 'INCOMPATIBLE_PROBE_FREQUENCIES',
  'INCOMPATIBLE_PROBE_AXES', 'PHASE_UNCERTAINTY_UNAVAILABLE', 'PHASE_CALIBRATION_UNAVAILABLE',
  'INSUFFICIENT_PHASE_FRAMES'
] as const
const comparisonCodes = [
  'SAME_SOURCE', 'REGION_UNAVAILABLE', 'TIMING_PROVENANCE_MISMATCH', 'SAMPLING_ENVELOPE_MISMATCH',
  'ACQUISITION_UNVERIFIED', 'UNCERTAINTY_UNAVAILABLE', 'INCOMPATIBLE_FREQUENCY_INTERPRETATION'
] as const

const metricId = (x: unknown): x is string => typeof x === 'string' &&
  /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(x)
const positiveFrequency = (x: unknown): x is number => finite(x, Number.MIN_VALUE, 1e6)
const fraction = (x: unknown): x is number => finite(x, 0, 1)
const validVector = (x: unknown): x is [number, number] => items(x, 2, (v): v is number => finite(v, -1.000001, 1.000001)) &&
  x.length === 2 && Math.abs(Math.hypot(...x) - 1) < 1e-5
const note = (x: unknown): x is string => text(x, 280) && !/[<>]/.test(x)
const stamps = (x: unknown): x is number[] => items(x, 300, (v): v is number => integer(v)) &&
  x.every((stamp, index) => !index || x[index - 1] < stamp)

function calibration(value: unknown): boolean {
  if (!plainRecord(value)) return false
  switch (value.mode) {
    case 'RS_NONE_BOUND_ONLY':
      return keys(value, ['mode'], ['maxReadoutMs', 'axis']) &&
        (value.axis === undefined || member(value.axis, readoutAxes)) &&
        (value.maxReadoutMs === undefined || finite(value.maxReadoutMs, 0, 100))
    case 'RS_SUPPLIED_PARAMETER':
      return keys(value, ['mode', 'readoutMs', 'axis'], ['cropSpanFraction', 'readoutStdMs']) &&
        member(value.axis, readoutAxes) && finite(value.readoutMs, -45, 45) &&
        (value.cropSpanFraction === undefined || finite(value.cropSpanFraction, Number.MIN_VALUE, 1)) &&
        (value.readoutStdMs === undefined || finite(value.readoutStdMs, 0))
    case 'RS_CALIBRATED_SINGLE_PHASE_STRIP':
      return keys(value, ['mode', 'regionId', 'axis', 'assumedConstantPhase']) &&
        member(value.axis, readoutAxes) && regionId(value.regionId) && value.assumedConstantPhase === true
    default: return false
  }
}

function isPair(value: unknown): value is PhasePair {
  return keys(value, ['referenceRegionId', 'targetRegionId'], ['mode']) &&
    regionId(value.referenceRegionId) && regionId(value.targetRegionId) &&
    value.referenceRegionId !== value.targetRegionId && (value.mode === undefined || member(value.mode, phaseModes))
}

function isRect(value: unknown): boolean {
  return keys(value, ['x', 'y', 'width', 'height']) && fraction(value.x) && fraction(value.y) &&
    finite(value.width, Number.MIN_VALUE, 1) && finite(value.height, Number.MIN_VALUE, 1) &&
    value.x + value.width <= 1 + Number.EPSILON && value.y + value.height <= 1 + Number.EPSILON
}

function isRegion(value: unknown): value is AnalysisSettings['regions'][number] {
  return keys(value, ['id', 'rect', 'role']) && regionId(value.id) && isRect(value.rect) && member(value.role, ['probe', 'anchor'])
}

function isSettings(value: unknown, count: number, legacy: boolean, advanced: boolean): value is AnalysisSettings {
  if (!keys(value, ['window', 'regions'], ['spatialRegionId', 'candidateFrequencyHz', 'exposureMs', 'audioChannel', 'calibration',
    ...(legacy ? [] : ['spatialCandidateId', 'phasePair']), ...(advanced ? ['secondaryOpticalRegionId'] : [])]) ||
      !keys(value.window, ['startIndex', 'endIndex'], ['detail']) ||
      !integer(value.window.startIndex) || !integer(value.window.endIndex, value.window.startIndex) ||
      value.window.endIndex - value.window.startIndex + 1 !== count ||
      !(value.window.detail === undefined || typeof value.window.detail === 'boolean') ||
      !items(value.regions, 9, isRegion)) return false
  const probes = value.regions.filter(region => region.role === 'probe')
  if (probes.length > 8 || value.regions.length - probes.length > 1 ||
      new Set(value.regions.map(region => region.id)).size !== value.regions.length) return false
  const hasProbe = (id: unknown) => probes.some(probe => probe.id === id)
  return (value.spatialRegionId === undefined || hasProbe(value.spatialRegionId)) &&
    (value.spatialCandidateId === undefined || metricId(value.spatialCandidateId)) &&
    (value.secondaryOpticalRegionId === undefined || hasProbe(value.secondaryOpticalRegionId)) &&
    (value.phasePair === undefined || value.phasePair === null || isPair(value.phasePair)) &&
    (value.candidateFrequencyHz === undefined || positiveFrequency(value.candidateFrequencyHz)) &&
    (value.audioChannel === undefined || integer(value.audioChannel)) &&
    (value.exposureMs === undefined || finite(value.exposureMs, Number.MIN_VALUE)) &&
    (value.calibration === undefined || (calibration(value.calibration) && plainRecord(value.calibration) &&
      (value.calibration.mode !== 'RS_CALIBRATED_SINGLE_PHASE_STRIP' ||
        value.regions.some(region => region.id === (value.calibration as Record<string, unknown>).regionId))))
}

function isNestedSecondaryMetric(metric: Pick<Metric, 'id' | 'region'>): boolean {
  return typeof metric.region === 'string' &&
    (metric.id === metric.region + '.nested-primary' || metric.id === metric.region + '.nested-secondary')
}

function isMetric(value: unknown, advanced: boolean): value is Metric {
  if (!keys(value, ['id', 'kind', 'region', 'value', 'unit', 'interpretation', 'interval95', 'systematicDeg', 'reason'], advanced ? ['uncertaintyMethod'] : []) ||
      !metricId(value.id) || !member(value.kind, metricKinds) || !member(value.unit, metricUnits) ||
      !member(value.interpretation, interpretations) || !metricSemantics(value.kind, value.unit, value.interpretation) ||
      !(value.kind === 'relative-phase' || value.kind === 'frequency-shift' ? value.region === null : regionId(value.region)) ||
      !(value.systematicDeg === null || value.unit === 'deg' && finite(value.systematicDeg, 0))) return false
  if (Object.hasOwn(value, 'uncertaintyMethod') &&
      (!member(value.uncertaintyMethod, ['CIRCULAR_BLOCK', 'EXACT_TIME_OU', 'NESTED_JOINT']) || value.interval95 === null)) return false
  const nested = isNestedSecondaryMetric({ id: value.id, region: value.region as string | null })
  if (Object.hasOwn(value, 'uncertaintyMethod') && value.uncertaintyMethod === 'NESTED_JOINT' &&
      (!nested || value.kind !== 'frequency' || value.interpretation !== 'optical-baseband')) return false
  if (nested && (!advanced || value.kind !== 'frequency' || value.interpretation !== 'optical-baseband' ||
      value.value === null || value.interval95 === null || value.uncertaintyMethod !== 'NESTED_JOINT')) return false
  if (value.value === null) return value.interval95 === null && member(value.reason, [...metricReasons, ...phaseReasons])
  if (value.reason !== null || !metricValue(value.kind, value.value)) return false
  if (value.interval95 === null) return true
  // Percentile bootstrap endpoints need not bracket the point estimate.
  if (value.unit === 'deg') return pair(value.interval95, -360, 360) && value.interval95[1] - value.interval95[0] <= 360
  if (value.unit === 'ratio') return pair(value.interval95, 0, 1)
  if (value.kind === 'frequency') return pair(value.interval95, 0, 1e6)
  // Bootstrap of a nonnegative amplitude can extend slightly below zero.
  return pair(value.interval95)
}

function isSecondaryOptical(
  value: unknown,
  analysis: Pick<AnalysisSummary, 'status' | 'frameCount' | 'intervalUs' | 'settings' | 'metrics'>,
  advanced: boolean
): boolean {
  const nestedMetrics = analysis.metrics.filter(isNestedSecondaryMetric)
  if (value === undefined) return analysis.settings.secondaryOpticalRegionId === undefined && nestedMetrics.length === 0
  if (!advanced || analysis.settings.secondaryOpticalRegionId === undefined) return false
  if (!keys(value, ['regionId', 'status', 'reason', 'originPtsUs', 'observedCount', 'discoveredHz',
    'noToneP', 'primaryOnlyP', 'jointBootstrapRetained', 'metricIds']) ||
      value.regionId !== analysis.settings.secondaryOpticalRegionId ||
      !member(value.status, ['SUPPORTED', 'DISCOVERY_ONLY']) ||
      !(value.originPtsUs === null || integer(value.originPtsUs) && value.originPtsUs === analysis.intervalUs[0]) ||
      !integer(value.observedCount, 0, analysis.frameCount) ||
      !(value.discoveredHz === null || items(value.discoveredHz, 2, positiveFrequency) && value.discoveredHz.length === 2) ||
      !(value.noToneP === null || fraction(value.noToneP)) ||
      !(value.primaryOnlyP === null || fraction(value.primaryOnlyP)) ||
      !integer(value.jointBootstrapRetained, 0, 199)) return false
  if (value.status === 'DISCOVERY_ONLY') {
    return member(value.reason, secondaryReasons) && value.metricIds === null && nestedMetrics.length === 0
  }
  const primaryId = value.regionId + '.nested-primary'
  const secondaryId = value.regionId + '.nested-secondary'
  return analysis.status === 'ANALYZED' && value.reason === null && value.observedCount >= 120 &&
    value.discoveredHz !== null && value.noToneP !== null && value.noToneP <= 0.05 &&
    value.primaryOnlyP !== null && value.primaryOnlyP <= 0.05 && value.jointBootstrapRetained >= 190 &&
    items(value.metricIds, 2, (id): id is string => typeof id === 'string') &&
    value.metricIds.length === 2 && value.metricIds[0] === primaryId && value.metricIds[1] === secondaryId &&
    nestedMetrics.length === 2 &&
    [primaryId, secondaryId].every(id => nestedMetrics.some(metric =>
      metric.id === id && metric.region === value.regionId && metric.kind === 'frequency' &&
      metric.interpretation === 'optical-baseband' && metric.value !== null && metric.interval95 !== null &&
      metric.uncertaintyMethod === 'NESTED_JOINT'))
}

function phase(value: unknown, summary: Pick<AnalysisSummary, 'settings' | 'metrics'>, required: boolean): boolean {
  if (value === undefined) return !required
  const point = summary.metrics.find(metric => metric.kind === 'relative-phase')
  if (value === null) return point === undefined && summary.settings.phasePair == null
  if (!keys(value, ['pair', 'mode', 'selection', 'status', 'reason', 'referenceCandidateId', 'targetCandidateId',
    'fittedFrequencyHz', 'sharedAxis', 'aperture', 'exposureMs', 'readout']) ||
      !isPair(value.pair) || !member(value.mode, phaseModes) || !member(value.selection, ['explicit', 'legacy-ab']) ||
      !member(value.status, ['AVAILABLE', 'WITHHELD']) ||
      !(value.referenceCandidateId === null || metricId(value.referenceCandidateId)) ||
      !(value.targetCandidateId === null || metricId(value.targetCandidateId)) ||
      !(value.fittedFrequencyHz === null || positiveFrequency(value.fittedFrequencyHz)) ||
      !(value.sharedAxis === null || validVector(value.sharedAxis)) ||
      !(value.aperture === null || typeof value.aperture === 'boolean') ||
      !(value.exposureMs === null || finite(value.exposureMs, Number.MIN_VALUE)) ||
      value.exposureMs !== (summary.settings.exposureMs ?? null)) return false
  if (value.readout !== null && (!keys(value.readout, ['mode', 'axis', 'applied', 'correctionDeg', 'systematicDeg']) ||
      !member(value.readout.mode, readoutModes) || !member(value.readout.axis, ['x', 'y']) ||
      typeof value.readout.applied !== 'boolean' || !finite(value.readout.correctionDeg) ||
      !(value.readout.systematicDeg === null || finite(value.readout.systematicDeg, 0)) ||
      (!value.readout.applied && value.readout.correctionDeg !== 0))) return false
  const chosen = summary.settings.phasePair
  if (value.selection === 'explicit' ? !chosen || chosen.referenceRegionId !== value.pair.referenceRegionId ||
      chosen.targetRegionId !== value.pair.targetRegionId || (chosen.mode ?? 'optical-baseband') !== value.mode :
      chosen !== undefined || value.pair.referenceRegionId !== 'A' || value.pair.targetRegionId !== 'B') return false
  const supports = (id: unknown, region: string) => summary.metrics.some(metric =>
    metric.id === id && metric.region === region && metric.kind === 'frequency' && metric.value !== null && metric.interpretation === value.mode)
  if (value.referenceCandidateId !== null && !supports(value.referenceCandidateId, value.pair.referenceRegionId) ||
      value.targetCandidateId !== null && !supports(value.targetCandidateId, value.pair.targetRegionId)) return false
  const interpretation = value.mode === 'optical-baseband' ? 'observed' : 'conditional-audio'
  if (value.status === 'WITHHELD') {
    return member(value.reason, phaseReasons) && (point === undefined ||
      point.value === null && point.reason === value.reason && point.interpretation === interpretation)
  }
  return value.reason === null && value.fittedFrequencyHz !== null && value.sharedAxis !== null &&
    typeof value.aperture === 'boolean' && value.readout !== null && value.referenceCandidateId !== null &&
    value.targetCandidateId !== null && !!point && point.value !== null && point.interval95 !== null &&
    point.interpretation === interpretation &&
    (value.readout as {systematicDeg: number | null}).systematicDeg === point.systematicDeg
}

function summary(value: unknown): value is AnalysisSummary {
  const advanced = plainRecord(value) && value.version === ENGINE_VERSION
  if (!keys(value, ['contract', 'version', 'mediaId', 'revision', 'status', 'settings', 'size', 'timing', 'frameCount',
    'intervalUs', 'metrics', 'limitations', 'stageMs'], ['sourceSize', 'timestampsUs', 'phase', ...(advanced ? ['secondaryOptical'] : [])]) ||
      value.contract !== PRODUCT_CONTRACT || !member(value.version, ['0.1.0', '0.2.0', ENGINE_VERSION]) ||
      typeof value.mediaId !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.mediaId) ||
      !integer(value.revision, 1) || !integer(value.frameCount, 1, 300) ||
      !member(value.status, analysisStatuses) || !member(value.timing, timingOrigins) ||
      !pair(value.intervalUs, 0) || !value.intervalUs.every(value => integer(value)) ||
      (value.frameCount === 1 ? value.intervalUs[0] !== value.intervalUs[1] : value.intervalUs[0] >= value.intervalUs[1]) ||
      !isSettings(value.settings, value.frameCount, value.version === '0.1.0', advanced) ||
      !keys(value.size, ['width', 'height']) ||
      !integer(value.size.width, 1, value.settings.window.detail ? 480 : 320) ||
      !integer(value.size.height, 1, value.settings.window.detail ? 270 : 180)) return false
  if (value.sourceSize !== undefined && (!keys(value.sourceSize, ['width', 'height']) ||
      !integer(value.sourceSize.width, value.size.width, 1920) || !integer(value.sourceSize.height, value.size.height, 1920) ||
      Math.min(value.sourceSize.width, value.sourceSize.height) > 1080)) return false
  if (value.timestampsUs !== undefined && (!stamps(value.timestampsUs) || value.timestampsUs.length !== value.frameCount ||
      value.timestampsUs[0] !== value.intervalUs[0] || value.timestampsUs.at(-1) !== value.intervalUs[1])) return false
  if (value.status === 'STATIC_ONLY' ? value.timing !== 'static' || value.frameCount !== 1 :
      value.timing === 'static' || (value.status === 'ANALYZED' ? value.frameCount < 24 : value.frameCount >= 24)) return false
  if (!items(value.metrics, 64, (metric): metric is Metric => isMetric(metric, advanced)) || !items(value.limitations, 32, note) || !plainRecord(value.stageMs)) return false
  if (value.status !== 'ANALYZED' && value.metrics.some(metric => metric.value !== null)) return false
  const probeIDs = new Set(value.settings.regions.filter(region => region.role === 'probe').map(region => region.id))
  if (new Set(value.metrics.map(metric => metric.id)).size !== value.metrics.length ||
      value.metrics.some(metric => metric.region !== null && !probeIDs.has(metric.region))) return false
  const names = Reflect.ownKeys(value.stageMs)
  if (names.length > 64 || !names.every(key => {
    if (typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9 ,/+-]{0,63}$/.test(key) ||
        ['__proto__', 'constructor', 'prototype'].includes(key)) return false
    const descriptor = Object.getOwnPropertyDescriptor(value.stageMs, key)!
    return 'value' in descriptor && finite(descriptor.value, 0)
  })) return false
  if (value.version === '0.1.0') return !Object.hasOwn(value, 'phase') && !Object.hasOwn(value, 'secondaryOptical')
  return value.sourceSize !== undefined && value.timestampsUs !== undefined &&
    phase(value.phase, { settings: value.settings, metrics: value.metrics }, true) &&
    isSecondaryOptical(value.secondaryOptical, {
      status: value.status, frameCount: value.frameCount, intervalUs: value.intervalUs,
      settings: value.settings, metrics: value.metrics
    }, advanced)
}

export function isAnalysisSummary(value: unknown): value is AnalysisSummary {
  return safeCheck(value, summary)
}

const acousticStatuses = [
  'OPTICAL_NOT_DETECTED', 'NO_AUDIO_OPTICAL_BASEBAND_MATCH', 'STROBOSCOPIC_DC_LOCK', 'EXPOSURE_NULL_PROXIMITY',
  'EXPOSURE_UNKNOWN', 'AMBIGUOUS_ALIAS_CANDIDATES', 'OPTICAL_AUDIO_MISMATCH', 'INSUFFICIENT_ASSOCIATION',
  'SUB_NYQUIST_RESOLVED', 'AUDIO_GUIDED_SUPER_NYQUIST_LOCKED', 'CONDITIONAL_STATIONARY_TONE_MATCH'
] as const

export function isTrace(value: unknown, analysis: AnalysisSummary): value is TraceEvidence {
  if (!keys(value, ['regionId', 'timestampsUs', 'rawDxPx', 'rawDyPx', 'dxPx', 'dyPx', 'valid', 'reasons', 'frequenciesHz',
    'spectralPowerFraction', 'trackingMode', 'projectionAxis', 'falseAlarmP', 'candidates', 'acousticStatus']) ||
      !regionId(value.regionId) || !stamps(value.timestampsUs) || value.timestampsUs.length !== analysis.frameCount ||
      value.timestampsUs[0] !== analysis.intervalUs[0] || value.timestampsUs.at(-1) !== analysis.intervalUs[1] ||
      analysis.timestampsUs !== undefined && analysis.timestampsUs.some((stamp, index) => (value.timestampsUs as number[])[index] !== stamp) ||
      !items(value.valid, 300, (item): item is number => item === 0 || item === 1) ||
      !items(value.reasons, 300, (item): item is string | null => item === null || member(item, trackingFailures)) ||
      value.reasons.length !== analysis.frameCount || value.valid.length !== analysis.frameCount ||
      !items(value.frequenciesHz, 4096, positiveFrequency) ||
      !value.frequenciesHz.every((freq, index, frequencies) => !index || frequencies[index - 1] < freq) ||
      !items(value.spectralPowerFraction, 4096, fraction) || value.frequenciesHz.length !== value.spectralPowerFraction.length ||
      !member(value.trackingMode, ['2D_FULL', '1D_APERTURE_NORMAL', 'INVALID']) ||
      !(value.trackingMode === 'INVALID' ? value.projectionAxis === null && value.valid.every(flag => flag === 0) :
        validVector(value.projectionAxis)) || !(value.falseAlarmP === null || fraction(value.falseAlarmP)) ||
      !member(value.acousticStatus, acousticStatuses)) return false
  for (const field of [value.rawDxPx, value.rawDyPx, value.dxPx, value.dyPx]) {
    if (!items(field, 300, (x): x is number | null => x === null || finite(x, -4096, 4096)) ||
        field.length !== analysis.frameCount ||
        field.some((x, index) => (x !== null) !== ((value.valid as number[])[index] === 1))) return false
  }
  if (value.reasons.some((reason, index) => (reason === null) !== ((value.valid as number[])[index] === 1))) return false
  return items(value.candidates, 6, (candidate): candidate is TraceEvidence['candidates'][number] =>
    keys(candidate, ['frequencyHz', 'power', 'detected']) && positiveFrequency(candidate.frequencyHz) &&
    fraction(candidate.power) && typeof candidate.detected === 'boolean') &&
    (analysis.version !== '0.1.0' || value.candidates.filter(candidate => candidate.detected).length <= 1) &&
    (value.candidates.every(candidate => !candidate.detected) || value.falseAlarmP !== null)
}

export function isField(value: unknown, analysis: AnalysisSummary): value is FieldEvidence | null {
  if (value === null) return true
  if (!keys(value, ['width', 'height', 'frequencyHz', 'interpretation', 'supportedCoverage', 'rollingShutterMode',
    'rollingShutterDeskewApplied', 'validMaskRunLengths', 'renderMaskRunLengths',
    ...(analysis.version === '0.1.0' ? [] : ['candidateId', 'referenceTimeUs'])]) ||
      value.width !== analysis.size.width || value.height !== analysis.size.height || !positiveFrequency(value.frequencyHz) ||
      !member(value.rollingShutterMode, readoutModes) || typeof value.rollingShutterDeskewApplied !== 'boolean' ||
      !fraction(value.supportedCoverage) || !member(value.interpretation, ['observed-baseband', 'conditional-audio-model'])) return false
  const area = analysis.size.width * analysis.size.height
  const runs = (x: unknown): x is number[] => items(x, area + 1, (n, index): n is number => integer(n, index ? 1 : 0, area)) &&
    x.length > 0 && x.reduce((sum, run) => sum + run, 0) === area
  if (!runs(value.validMaskRunLengths) || !runs(value.renderMaskRunLengths)) return false
  const render = value.renderMaskRunLengths, valid = value.validMaskRunLengths
  const coverage = render.reduce((sum, count, index) => index & 1 ? sum + count : sum, 0) / area
  if (Math.abs(coverage - value.supportedCoverage) > 1e-9) return false
  let r = 0, v = 0, rEnd = render[0], vEnd = valid[0]
  while (r < render.length && v < valid.length) {
    const end = Math.min(rEnd, vEnd)
    if (r & 1 && !(v & 1) && Math.max(rEnd - render[r], vEnd - valid[v]) < end) return false
    if (rEnd === end) { r++; rEnd += render[r] ?? 0 }
    if (vEnd === end) { v++; vEnd += valid[v] ?? 0 }
  }
  const interpretation = value.interpretation === 'observed-baseband' ? 'optical-baseband' : 'conditional-audio'
  if (analysis.version !== '0.1.0' && (!metricId(value.candidateId) || value.referenceTimeUs !== analysis.intervalUs[0])) return false
  return analysis.metrics.some(metric => metric.kind === 'frequency' && metric.interpretation === interpretation &&
    (analysis.version === '0.1.0' || metric.id === value.candidateId) &&
    metric.value !== null && Math.abs(metric.value - (value.frequencyHz as number)) <= 1e-6)
}

export function isComparison(value: unknown, analyses: readonly AnalysisSummary[], legacy: boolean): value is Comparison | null {
  if (value === null) return true
  if (analyses.length !== 2 || !keys(value, ['outcome', 'differenceHz', 'interval95Hz', 'phaseDifferenceDeg', 'phaseIntervalOffsets95Deg',
    'phaseSystematicDeg', 'beforeRevision', 'afterRevision', 'reasons'],
    legacy ? [] : ['regionId', 'frequencyStatus', 'phaseStatus', 'phasePair', 'reasonCodes', 'acquisition', 'phaseReference']) ||
      value.beforeRevision !== analyses[0].revision || value.afterRevision !== analyses[1].revision ||
      value.beforeRevision === value.afterRevision || !member(value.outcome, outcomes) ||
      (legacy && value.outcome === 'DESCRIPTIVE_ONLY') || !items(value.reasons, 12, note) ||
      !(value.phaseDifferenceDeg === null || finite(value.phaseDifferenceDeg, -180, 180)) ||
      !(value.phaseIntervalOffsets95Deg === null || pair(value.phaseIntervalOffsets95Deg, -180, 180)) ||
      !(value.phaseSystematicDeg === null || finite(value.phaseSystematicDeg, 0))) return false
  if (value.phaseDifferenceDeg === null ? value.phaseIntervalOffsets95Deg !== null :
    value.phaseIntervalOffsets95Deg === null) return false
  if (value.outcome === 'INCOMPARABLE') {
    if (value.differenceHz !== null || value.interval95Hz !== null) return false
  } else if (!metricValue('frequency-shift', value.differenceHz)) return false
  else if (value.outcome === 'DESCRIPTIVE_ONLY') {
    if (value.interval95Hz !== null) return false
  } else if (!pair(value.interval95Hz) ||
      (value.outcome === 'SHIFT_DETECTED') !== (value.interval95Hz[0] > 0 || value.interval95Hz[1] < 0)) return false
  if (legacy) return true
  if (!regionId(value.regionId) || !member(value.frequencyStatus, ['INFERENTIAL', 'DESCRIPTIVE_ONLY', 'UNAVAILABLE']) ||
      (value.outcome === 'INCOMPARABLE' ? value.frequencyStatus !== 'UNAVAILABLE' :
        value.outcome === 'DESCRIPTIVE_ONLY' ? value.frequencyStatus !== 'DESCRIPTIVE_ONLY' : value.frequencyStatus !== 'INFERENTIAL') ||
      !member(value.phaseStatus, ['AVAILABLE', 'PAIR_NOT_SELECTED', 'PAIR_NOT_MATCHED', 'PHASE_REFERENCE_UNVERIFIED',
        'ACQUISITION_UNVERIFIED', 'INCOMPATIBLE_PHASE_CONVENTIONS', 'PHASE_UNCERTAINTY_UNAVAILABLE', 'SYSTEMATIC_BOUND_DOMINATES']) ||
      !(value.phasePair === null || isPair(value.phasePair)) ||
      !items(value.reasonCodes, 12, (x): x is string => member(x, comparisonCodes)) ||
      !member(value.acquisition, ['independent', 'unknown', 'shared']) ||
      !member(value.phaseReference, ['common-oriented-axes', 'unverified'])) return false
  if (value.frequencyStatus === 'INFERENTIAL' && value.acquisition !== 'independent') return false
  if (value.frequencyStatus !== 'UNAVAILABLE' && !analyses.every(item => item.metrics.some(metric =>
    metric.kind === 'frequency' && metric.value !== null && metric.region === value.regionId))) return false
  const available = value.phaseStatus === 'AVAILABLE'
  const dominated = value.phaseStatus === 'SYSTEMATIC_BOUND_DOMINATES'
  if (!available && !dominated) return value.phaseDifferenceDeg === null && value.phaseSystematicDeg === null
  if (available ? value.phaseDifferenceDeg === null : value.phaseDifferenceDeg !== null) return false
  const compared = value.phasePair
  if (!finite(value.phaseSystematicDeg, 0) || value.acquisition !== 'independent' ||
      value.phaseReference !== 'common-oriented-axes' || !isPair(compared) ||
      (compared.referenceRegionId !== value.regionId && compared.targetRegionId !== value.regionId)) return false
  const mode = compared.mode ?? 'optical-baseband'
  const [before, after] = analyses.map(item => item.phase)
  if (!before || !after || ![before, after].every(phase => phase.status === 'AVAILABLE' &&
      phase.pair.referenceRegionId === compared.referenceRegionId && phase.pair.targetRegionId === compared.targetRegionId &&
      phase.mode === mode && phase.readout?.systematicDeg != null)) return false
  const expected = before.readout!.systematicDeg! + after.readout!.systematicDeg!
  return Math.abs(value.phaseSystematicDeg - expected) <= 1e-9
}

export function isAiResult(value: unknown, analyses: readonly AnalysisSummary[], comparison: Comparison | null, legacy: boolean): value is AiResult | null {
  if (value === null) return true
  if (!keys(value, ['status', 'requested', 'source', 'implementation', 'model', 'revisions', 'reason', 'claims'],
    legacy ? [] : ['guidance']) || !member(value.status, ['DETERMINISTIC', 'UNAVAILABLE', 'DECLINED', 'STALE', 'REJECTED', 'ERROR',
      'VALIDATED', 'CONTRACT_ONLY']) || !member(value.requested, ['deterministic', 'local', 'cloud']) ||
      !items(value.revisions, 2, (x): x is number => integer(x, 1)) || value.revisions.length !== analyses.length ||
      analyses.some((item, i) => item.revision !== (value.revisions as number[])[i])) return false
  if (value.status === 'VALIDATED') {
    if (!text(value.model, 100) || value.reason !== null ||
        !(value.requested === 'local' && value.source === 'on_device' && value.implementation === 'native-prompt' ||
          value.requested === 'cloud' && value.source === 'in_cloud' && value.implementation === 'firebase')) return false
  } else if (value.status === 'CONTRACT_ONLY') {
    if (!text(value.model, 100) || value.implementation !== 'test' || value.source !== null ||
        value.reason !== null || value.requested === 'deterministic') return false
  } else {
    const fallbackReasons = ['NO_ANALYSIS', 'MEDIA_IN_CLOUD_REQUEST', 'CONSENT_REQUIRED', 'PAYLOAD_CHANGED', 'REVISION_CHANGED',
      'CLOUD_UNCONFIGURED', 'ISOLATED_LOCAL_UNAVAILABLE', 'PROVIDER_BUSY', 'PROVIDER_UNAVAILABLE', 'UNEXPECTED_INFERENCE_SOURCE',
      'INVALID_PROVIDER_CLAIMS', 'PROVIDER_REQUEST_FAILED', 'UNVERIFIED_PROVIDER', 'INVALID_PROVIDER_EVIDENCE']
    if (value.implementation !== 'deterministic' || value.model !== null || value.source !== null ||
        (value.status === 'DETERMINISTIC' ? value.requested !== 'deterministic' || value.reason !== null :
          value.requested === 'deterministic' || !member(value.reason, fallbackReasons))) return false
  }
  return validAuditClaims(value, analyses, comparison, legacy)
}

export { isoDate }
