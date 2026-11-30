import type {
  AnalysisSummary, FieldLayer, MediaInfo, Rect, Slot, SonophaseEngine, WaveformRequest, WaveformResult
} from '../src/index'
import { summarizeWaveform, validateWaveformRequest } from '../src/engine/waveform'
import { nativeSpectrogram } from './analysis-spectrogram'

const selectProbe = (summary: AnalysisSummary, regionId?: string) =>
  summary.settings.regions.find(region => region.role === 'probe' && (regionId === undefined || region.id === regionId))?.id ?? null

export function readOptical(engine: SonophaseEngine, slot: Slot, summary: AnalysisSummary, regionId?: string, candidateId?: string) {
  const probe = selectProbe(summary, regionId)
  const revision = summary.revision
  const region = probe ? engine.getRegionAnalysis(slot, revision, probe) : null
  const candidates = probe ? engine.getCandidateCatalog(slot, revision, probe) : []
  const candidate = candidates.find(item => item.id === candidateId)
  return {
    regionId: probe,
    candidates,
    candidate: candidate ?? null,
    plots: probe ? engine.getRegionPlots(slot, revision, probe, candidateId) : null,
    phase: summary.phase ?? null,
    phaseMetric: summary.metrics.find(metric => metric.kind === 'relative-phase') ?? null,
    field: engine.getFieldInfo(slot, revision),
    trackingMode: region?.corrected.trackingMode ?? null,
    trackingReasons: region?.corrected.reasons ?? [],
    usableFrames: region?.corrected.usableFrames ?? 0
  }
}

export function readField(engine: SonophaseEngine, slot: Slot, revision: number, layer: FieldLayer, bounds: Rect) {
  const tile = engine.getFieldTile(slot, revision, layer, bounds)
  if (!tile) return null
  const coherence = layer === 'coherenceMap' || layer === 'coherenceThresholds'
  const validity = tile.unit === 'mask' ? null :
    engine.getFieldTile(slot, revision, coherence ? 'coherenceValidMask' : 'validMask', bounds)
  return { ...tile, valid: validity?.values instanceof Uint8Array ? validity.values : null }
}

export function readAcoustic(engine: SonophaseEngine, slot: Slot, summary: AnalysisSummary, regionId?: string) {
  const probe = selectProbe(summary, regionId)
  const alias = probe ? engine.getRegionAnalysis(slot, summary.revision, probe)?.alias ?? null : null
  return {
    spectrum: engine.getAcousticSpectrum(slot, summary.revision),
    alias,
    association: alias?.association ?? null,
    conditionalMetric: probe ? summary.metrics.find(metric => metric.id === probe + '.conditional-frequency') ?? null : null
  }
}

function audioDisplayLimit(source: MediaInfo) {
  const bytesPerSecond = (source.audio.sampleRate ?? 48_000) * (source.audio.channels ?? 1) * 4
  return Math.min(12_000_000, Math.floor(16 * 1024 * 1024 / bytesPerSecond * 1_000_000))
}

export async function loadAudioDisplay(
  engine: SonophaseEngine, slot: Slot, requested: WaveformRequest, signal?: AbortSignal
) {
  if (!Number.isSafeInteger(requested.startUs) || !Number.isSafeInteger(requested.endUs)) {
    throw new RangeError('INVALID_WAVEFORM_REQUEST')
  }
  const source = engine.mediaInfo(slot)
  const request = { ...requested, endUs: Math.min(requested.endUs, requested.startUs + audioDisplayLimit(source)) }
  validateWaveformRequest(request)
  const intervalUs = [request.startUs, request.endUs] as const
  const requestedIntervalUs = [requested.startUs, requested.endUs] as const
  const unavailable = (status: Exclude<WaveformResult['status'], 'AVAILABLE'>) => ({
    waveform: { status } as WaveformResult, spectrogram: null, intervalUs, requestedIntervalUs
  })
  if (source.audio.state === 'absent') return unavailable('SOURCE_AUDIO_ABSENT')
  if (source.audio.state === 'unsupported') return unavailable('SOURCE_AUDIO_UNSUPPORTED')
  if (source.audio.channels !== undefined && request.channel >= source.audio.channels) throw new RangeError('INVALID_AUDIO_CHANNEL')
  const pcm = await engine.audio(slot, request, signal)
  signal?.throwIfAborted()
  if (engine.mediaInfo(slot).id !== source.id) throw new DOMException('Source was replaced', 'AbortError')
  if (!pcm) return unavailable('NO_AUDIO_IN_WINDOW')
  const waveform = summarizeWaveform(pcm, request, signal)
  const spectrogram = waveform.status === 'AVAILABLE' ? nativeSpectrogram(pcm, request, signal) : null
  return { waveform, spectrogram, intervalUs, requestedIntervalUs }
}
