import { ENGINE_VERSION, PRODUCT_CONTRACT, type AnalysisSettings, type AnalysisSummary, type Metric } from '../contracts.product'
import type { MediaMetadata, NativeAudio } from '../types'
import { analyzeSpectrum, type SignalTrace, type SpectrumAnalysis } from '../dsp/spectral'
import { audioSpectrum, prepareWelchAudio, resolveAlias, sinc, type AliasResolution, type AudioSpectrum } from '../dsp/acoustic'
import { jointBootstrap, type JointUncertainty } from '../dsp/statistics'
import { estimateField, rollingShutterForPoints, type RollingShutterOptions, type SpatialField } from '../dsp/field'
import { correctTrace, stabilizeAnchor, type StabilizationResult } from '../dsp/stabilization'
import { trackRegion, type OpticalBatch, type PixelBounds, type TrackTrace } from '../dsp/tracking'
import { normalizedRegionToPixels } from './geometry'

export interface SolveInput {
  readonly media: Pick<MediaMetadata, 'id' | 'kind' | 'audio' | 'sourceSize'>
  readonly revision: number
  readonly timing: AnalysisSummary['timing']
  readonly settings: AnalysisSettings
  readonly batch: OpticalBatch
  readonly audio: NativeAudio | null
  readonly audioError: string | null
}

export interface RegionAnalysis {
  readonly id: string
  readonly bounds: PixelBounds
  readonly raw: TrackTrace
  readonly corrected: TrackTrace
  readonly projection: [number, number] | null
  readonly spectrum: SpectrumAnalysis
  readonly alias: AliasResolution
  readonly uncertainty: JointUncertainty | null
}
export interface SolvedAnalysis {
  readonly summary: AnalysisSummary
  readonly regions: readonly RegionAnalysis[]
  readonly field: SpatialField | null
  readonly stabilization: StabilizationResult | null
  readonly audioSpectrum: AudioSpectrum | null
  readonly phase: { readonly raw: JointUncertainty; readonly rollingCorrectionDeg: number } | null
}

type Progress = (stage: string, fraction: number) => void
const radians = Math.PI / 180
const wrap = (degrees: number) => ((degrees + 180) % 360 + 360) % 360 - 180

function axisOf(trace: TrackTrace): [number, number] | null {
  if (trace.trackingMode === 'INVALID') return null
  if (trace.trackingMode === '1D_APERTURE_NORMAL') return trace.principalAxisUnit
  let x = 0, y = 0, xx = 0, xy = 0, yy = 0, n = 0
  for (let i = 0; i < trace.valid.length; i++) {
    if (!trace.valid[i]) continue
    const a = trace.dxPx[i], b = trace.dyPx[i]
    x += a; y += b; xx += a * a; xy += a * b; yy += b * b; n++
  }
  if (!n) return null
  const angle = 0.5 * Math.atan2(2 * (xy - x * y / n), xx - x * x / n - yy + y * y / n)
  return [Math.cos(angle), Math.sin(angle)]
}

function projectionOf(trace: TrackTrace, axis: [number, number] | null): SignalTrace {
  return {
    timestampsUs: trace.timestampsUs,
    valid: trace.valid,
    values: axis ? trace.dxPx.map((x, i) => axis[0] * x + axis[1] * trace.dyPx[i]) : new Float64Array(trace.valid.length).fill(NaN)
  }
}

function rollingOptions(settings: AnalysisSettings, batch: OpticalBatch): RollingShutterOptions {
  const calibration = settings.calibration
  if (calibration?.mode === 'RS_SUPPLIED_PARAMETER') return {
    rollingShutterMode: calibration.mode, readoutDurationMs: calibration.readoutMs,
    readoutAxis: calibration.axis, readoutStdMs: calibration.readoutStdMs,
    sensorCropSpanFraction: calibration.cropSpanFraction
  }
  if (calibration?.mode === 'RS_CALIBRATED_SINGLE_PHASE_STRIP') {
    const strip = settings.regions.find(region => region.id === calibration.regionId)
    return {
      rollingShutterMode: calibration.mode, readoutAxis: calibration.axis,
      stripPatchBounds: strip && calibration.assumedConstantPhase === true ? normalizedRegionToPixels(strip.rect, batch) : null
    }
  }
  return { rollingShutterMode: 'RS_NONE_BOUND_ONLY', readoutAxis: calibration?.axis,
    maxAssumedReadoutMs: calibration?.maxReadoutMs ?? 25 }
}

function makeMetric(region: string | null, kind: Metric['kind'], unit: Metric['unit'], value: number | null,
  reason: string | null, interpretation: Metric['interpretation'], interval95: Metric['interval95'] = null,
  systematicDeg: number | null = null): Metric {
  return { id: region ? region + '.' + kind : kind, region, kind, unit, value, reason, interpretation, interval95, systematicDeg }
}

export function solveAnalysis(input: SolveInput, progress: Progress = () => {}, signal?: AbortSignal): SolvedAnalysis {
  const { batch, settings, media, revision, timing, audio, audioError } = input
  const stamps = batch.timestampsUs
  const base = {
    contract: PRODUCT_CONTRACT, version: ENGINE_VERSION, mediaId: media.id, settings, revision, timing,
    size: { width: batch.width, height: batch.height }, sourceSize: media.sourceSize,
    timestampsUs: Array.from(stamps), frameCount: stamps.length,
    intervalUs: [stamps[0], stamps[stamps.length - 1]] as const
  }
  if (media.kind === 'image' || stamps.length < 24) {
    const status = media.kind === 'image' ? 'STATIC_ONLY' : 'INSUFFICIENT_FRAMES'
    return { summary: { ...base, status, metrics: [], limitations: [status], stageMs: {} },
      regions: [], field: null, stabilization: null, audioSpectrum: null, phase: null }
  }

  const stages: Record<string, number> = {}
  const measured = <T>(stage: string, fraction: number, work: () => T): T => {
    signal?.throwIfAborted()
    progress(stage, fraction)
    const start = performance.now()
    try { return work() }
    finally { stages[stage] = (stages[stage] ?? 0) + (performance.now() - start) }
  }
  const limitations = new Set<string>([
    'Displacement is projected in the oriented image plane, in analysis pixels.',
    'Cross-modal association may reflect shared excitation.',
    'Intervals are nominal and depend on the noise model and recording.'
  ])
  if (timing === 'assumed-period') limitations.add('Image-sequence timing was supplied as a uniform period.')
  if (media.audio.state !== 'available') limitations.add('AUDIO_' + media.audio.state.toUpperCase())
  if (audioError) limitations.add(audioError)

  const probes = settings.regions.filter(region => region.role === 'probe')
    .map(region => ({ id: region.id, bounds: normalizedRegionToPixels(region.rect, batch) }))
  const anchor = settings.regions.find(region => region.role === 'anchor')
  const stabilization = measured('anchor', 0.16, () => stabilizeAnchor(batch,
    anchor ? normalizedRegionToPixels(anchor.rect, batch) : null, probes.map(probe => probe.bounds), signal))
  if (stabilization.rejectionReason) limitations.add(stabilization.rejectionReason)
  if (stabilization.mode !== 'CORRECTED') limitations.add('Image-plane motion may contain camera motion.')

  const interval = { startUs: stamps[0], endUs: stamps[stamps.length - 1] }
  const channel = settings.audioChannel ?? 0
  const acoustic = measured('native audio spectrum', 0.20, () => audioSpectrum(audio, channel, interval))
  const metrics: Metric[] = []
  let repeatedTransitions = 0
  for (let i = 1, n = batch.width * batch.height; i < stamps.length && repeatedTransitions < 3; i++) {
    let same = true
    for (let j = 0; j < n; j++) {
      if (batch.lumaPixels[(i - 1) * n + j] !== batch.lumaPixels[i * n + j]) { same = false; break }
    }
    if (same) repeatedTransitions++
  }
  const blocked = repeatedTransitions >= 3 ? 'REPEATED_FRAMES_DETECTED' : null
  if (blocked) limitations.add(blocked)
  const regions = probes.map((probe, index): RegionAnalysis => {
    const fraction = 0.25 + 0.40 * index / probes.length
    const raw = measured('tracking', fraction, () => trackRegion(batch, probe.bounds, signal))
    const corrected = correctTrace(raw, stabilization)
    const projection = axisOf(corrected)
    const trace = projectionOf(corrected, projection)
    const spectrum = measured('tone discovery and significance', fraction, () => analyzeSpectrum(trace, { signal }))
    const alias = measured('acoustic association', fraction, () => resolveAlias(trace, spectrum, audio, settings.exposureMs, channel, acoustic))
    const frequency = blocked ? null : spectrum.frequencyHz
    const uncertainty = frequency == null ? null : measured('joint bootstrap', fraction,
      () => jointBootstrap(trace, null, frequency, { signal }))
    metrics.push(makeMetric(probe.id, 'frequency', 'Hz', frequency,
      frequency === null ? blocked ?? (corrected.trackingMode === 'INVALID' ? corrected.reasons[0] : spectrum.reason) : null,
      'optical-baseband', uncertainty?.frequencyCi95Hz ?? null))
    metrics.push(makeMetric(probe.id, 'peak-component', 'analysis-px', frequency == null ? null : spectrum.selected?.amplitude ?? null,
      frequency === null ? 'OPTICAL_TONE_UNAVAILABLE' : null, 'observed', uncertainty?.amplitudeCi95 ?? null))
    if (alias.conditionalFrequencyHz !== null && !blocked) {
      const conditional = makeMetric(probe.id, 'frequency', 'Hz', alias.conditionalFrequencyHz, null, 'conditional-audio')
      metrics.push({ ...conditional, id: probe.id + '.conditional-frequency' })
      limitations.add('The acoustic frequency is a conditional interpretation of the sampled optical motion.')
    }
    if (frequency !== null && settings.exposureMs !== undefined) {
      const correctionFrequency = alias.conditionalFrequencyHz ?? frequency
      const observedAmplitude = alias.conditionalFrequencyHz != null ? alias.fit?.amplitude : spectrum.selected?.amplitude
      const transferAmplitude = Math.abs(sinc(correctionFrequency * settings.exposureMs / 1e3))
      if (observedAmplitude != null && transferAmplitude >= 0.15) {
        const correctedAmplitude = makeMetric(probe.id, 'peak-component', 'analysis-px',
          observedAmplitude / transferAmplitude, null, alias.conditionalFrequencyHz != null ? 'conditional-audio' : 'observed')
        metrics.push({ ...correctedAmplitude, id: probe.id + '.exposure-corrected-component' })
      } else limitations.add('Exposure correction withheld near a transfer-function null.')
    }
    if (!blocked && alias.association?.gammaSquared != null) {
      metrics.push(makeMetric(probe.id, 'association', 'ratio', alias.association.gammaSquared, null, 'observed'))
    }
    return { ...probe, raw, corrected, projection, spectrum, alias, uncertainty }
  })

  const probe = settings.spatialRegionId ? regions.find(region => region.id === settings.spatialRegionId) :
    regions.find(region => region.uncertainty !== null)
  let field: SpatialField | null = null
  let phase: SolvedAnalysis['phase'] = null
  if (probe?.uncertainty && probe.spectrum.frequencyHz !== null) {
    const requested = settings.candidateFrequencyHz
    const audioHz = probe.alias.conditionalFrequencyHz
    const opticalHz = probe.spectrum.frequencyHz
    const observed = requested == null || Math.abs(requested - opticalHz) <= 1e-6
    const conditional = requested != null && audioHz != null && Math.abs(requested - audioHz) <= 1e-6
    const frequencyHz = conditional ? audioHz : opticalHz
    if (!observed && !conditional) limitations.add('REQUESTED_CANDIDATE_NOT_IDENTIFIED')
    else {
      const resolutionHz = 1e6 / (interval.endUs - interval.startUs)
      const cleanRegions = regions.filter(region => region.uncertainty &&
        Math.abs((region.spectrum.frequencyHz ?? Infinity) - opticalHz) <= 0.25 * resolutionHz &&
        (!conditional || region.alias.conditionalFrequencyHz != null &&
          Math.abs(region.alias.conditionalFrequencyHz - frequencyHz) <= 0.25 * resolutionHz))
      const fieldSupport = settings.spatialRegionId ? [probe.bounds] : cleanRegions.map(region => region.bounds)
      const matchedAudio = probe.alias.selected
      const welch = matchedAudio && (conditional || Math.abs(matchedAudio.frequencyHz - opticalHz) <= 1.5e6 / (interval.endUs - interval.startUs))
        ? measured('prepare spatial audio association', 0.67, () => prepareWelchAudio(
          stamps, audio, matchedAudio.frequencyHz, matchedAudio.basebandHz, channel)) : undefined
      field = measured('spatial lock-in', 0.69, () => estimateField(batch, {
        frequencyHz, candidateId: probe.id + (conditional ? '.conditional-frequency' : '.frequency'),
        support: fieldSupport, stabilization, welch, calibration: rollingOptions(settings, batch), signal,
        frequencyInterpretation: conditional ? 'conditional-audio-model' : 'observed-baseband'
      }))
      if (field.reason) limitations.add(field.reason)
      if (field.rollingShutter.reason) limitations.add(field.rollingShutter.reason)
      const first = cleanRegions.find(region => region.id === 'A')
      const second = cleanRegions.find(region => region.id === 'B')
      if (first?.projection && second?.projection) {
        // Use a shared signed measurement axis. Independent probe-axis signs would make phase arbitrary.
        const firstAxis = first.projection
        const alignment = Math.abs(firstAxis[0] * second.projection[0] + firstAxis[1] * second.projection[1])
        const aperture = first.corrected.trackingMode !== '2D_FULL' || second.corrected.trackingMode !== '2D_FULL'
        if (alignment >= Math.cos((aperture ? 5 : 30) * radians)) {
          const phaseResult = measured('paired phase bootstrap', 0.90, () => jointBootstrap(
            projectionOf(first.corrected, firstAxis), projectionOf(second.corrected, firstAxis), frequencyHz, { signal }))
          const center = (bounds: PixelBounds) => ({ x: bounds.x + (bounds.width - 1) / 2, y: bounds.y + (bounds.height - 1) / 2 })
          const rolling = rollingShutterForPoints(field.rollingShutter, center(first.bounds), center(second.bounds),
            frequencyHz, batch.width, batch.height)
          const degrees = phaseResult.phaseDegrees === null ? null : wrap(phaseResult.phaseDegrees - rolling.correctionDeg)
          const half = phaseResult.phaseHalfWidth95Degrees
          const point = makeMetric(null, 'relative-phase', 'deg', degrees, degrees === null ? phaseResult.phaseStatus : null,
            conditional ? 'conditional-audio' : 'observed',
            degrees === null || half === null ? null : [degrees - half, degrees + half], rolling.systematicBoundDeg)
          metrics.push(point)
          if (aperture) limitations.add('A/B phase is measured along the shared aperture-normal component.')
          if (field.rollingShutter.applied) limitations.add('Sparse probe phase uses the patch center for readout correction.')
          phase = { raw: phaseResult, rollingCorrectionDeg: rolling.correctionDeg }
        } else {
          limitations.add('A/B phase withheld because the projected motion axes differ.')
          metrics.push(makeMetric(null, 'relative-phase', 'deg', null, 'INCOMPATIBLE_PROBE_AXES', 'observed'))
        }
      } else if (regions.some(region => region.id === 'A') && regions.some(region => region.id === 'B')) {
        metrics.push(makeMetric(null, 'relative-phase', 'deg', null, 'INCOMPATIBLE_PROBE_FREQUENCIES', 'observed'))
      }
    }
  }
  progress('complete', 1)
  return { summary: { ...base, status: 'ANALYZED', metrics, limitations: [...limitations], stageMs: stages },
    regions, field, audioSpectrum: acoustic, stabilization, phase }
}
