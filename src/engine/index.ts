import { UI_UX_STATUS } from '../contracts.v3'
import { PRODUCT_CONTRACT, type AnalysisSettings, type AnalysisSummary, type Comparison, type ComparisonOptions, type Slot } from '../contracts.product'
import { EvidenceAssistant, type AiConsent, type AiResult } from '../ai/assistant'
import { encodeMask, evidenceCsv, evidenceJson, evidenceMarkdown, makeEvidence, type TraceEvidence } from '../evidence'
import { IndexedDbHistory, MemoryHistory, type HistoryStore } from '../history'
import { openImageSequence, openMedia, MediaError, type MediaOptions, type SequenceTiming } from '../media'
import { exportProcessedVideo, probeVideoExportCapabilities, type VideoExportOptions } from '../export/video'
import { ExportWarpWorkspace, warpFrame, type WarpedFrame } from '../render/warp'
import { AnalysisWorker } from '../workers/transport'
import type { ColorFrame, FrameTiming, MediaMetadata, MediaSource, NativeAudio, Rect } from '../types'
import { solveAnalysis, type SolvedAnalysis } from './analyze'
import { compareAnalyses } from './compare'
import { normalizedRegionToPixels } from './geometry'
import { buildCandidateCatalog, copyFieldTile, copyRegionPlots, type FieldLayer } from './inspection'
import { findFrame, linkedTime, queryFrame, type FrameQueryPolicy, type PlaybackState, type SeekPolicy } from './timeline'
import { summarizeWaveform, validateWaveformRequest, type WaveformRequest, type WaveformResult } from './waveform'

export interface ProcessedFrame extends Omit<WarpedFrame, 'timestampUs'> {
  readonly index: number
  readonly ptsUs: number
  readonly durationUs: number
  readonly colorSpace: ColorFrame['colorSpace']
  readonly revision: number | null
  readonly candidateId: string | null
}

export interface EngineSnapshot {
  readonly contract: typeof PRODUCT_CONTRACT
  readonly uiStatus: typeof UI_UX_STATUS
  readonly before: TakeSnapshot | null
  readonly after: TakeSnapshot | null
  readonly comparison: Comparison | null
  readonly ai: AiResult | null
  readonly activeOperation: EngineOperation | null
}
export type EngineOperationKind = 'IMPORT' | 'ANALYZE' | 'EXPORT_VIDEO'
export interface EngineOperation {
  readonly id: number
  readonly slot: Slot
  readonly kind: EngineOperationKind
  readonly stage: string | null
  readonly fraction: number
}

export interface MediaInfo extends Omit<MediaMetadata, 'timeline'> {
  readonly frameCount: number
  readonly timingOrigin: MediaMetadata['timeline']['origin']
}

interface TakeSnapshot {
  readonly mediaId: string
  readonly kind: MediaMetadata['kind']
  readonly frameCount: number
  readonly playback: PlaybackState
  readonly analysis: AnalysisSummary | null
}
export type EngineEvent =
  | { readonly type: 'state'; readonly snapshot: EngineSnapshot }
  | { readonly type: 'progress'; readonly slot: Slot; readonly stage: string; readonly fraction: number; readonly operationId: number }
  | { readonly type: 'operation'; readonly operation: EngineOperation | null; readonly operationId: number }
  | { readonly type: 'seeking'; readonly slot: Slot; readonly index: number }
  | { readonly type: 'frame'; readonly slot: Slot; readonly timing: FrameTiming }
  | { readonly type: 'cancelled'; readonly slot: Slot; readonly operationId: number }
  | { readonly type: 'error'; readonly slot: Slot; readonly code: string; readonly operationId: number }

interface Take {
  source: MediaSource
  playback: PlaybackState
  result: SolvedAnalysis | null
  playbackClock: { startMs: number; startPtsUs: number; lastMs: number } | null
}
type Job = { operation: EngineOperation; controller: AbortController }
const slots = ['before', 'after'] as const
const cancelled = () => new DOMException('Operation cancelled', 'AbortError')

function defaultHistory(): HistoryStore {
  return typeof indexedDB === 'undefined' ? new MemoryHistory() : new IndexedDbHistory()
}

function validateSettings(source: MediaSource, settings: AnalysisSettings): void {
  const { regions, window } = settings
  if (!Number.isSafeInteger(window.startIndex) || !Number.isSafeInteger(window.endIndex) ||
      window.startIndex < 0 || window.endIndex < window.startIndex ||
      window.endIndex >= source.metadata.timeline.frames.length ||
      window.endIndex - window.startIndex + 1 > 300) throw new RangeError('INVALID_ANALYSIS_WINDOW')
  if (regions.filter(region => region.role === 'probe').length > 8 ||
      regions.filter(region => region.role === 'anchor').length > 1 ||
      new Set(regions.map(region => region.id)).size !== regions.length) throw new RangeError('INVALID_REGION_LIMIT_OR_ID')
  for (const region of regions) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(region.id) || !['probe', 'anchor'].includes(region.role)) {
      throw new RangeError('INVALID_REGION')
    }
    normalizedRegionToPixels(region.rect, source.metadata.sourceSize)
  }
  if (settings.secondaryOpticalRegionId !== undefined &&
      !regions.some(region => region.id === settings.secondaryOpticalRegionId && region.role === 'probe')) {
    throw new RangeError('UNKNOWN_SECONDARY_OPTICAL_REGION')
  }
  if (settings.spatialRegionId && !regions.some(region => region.id === settings.spatialRegionId && region.role === 'probe')) {
    throw new RangeError('UNKNOWN_SPATIAL_REGION')
  }
  if (settings.candidateFrequencyHz !== undefined && !(Number.isFinite(settings.candidateFrequencyHz) && settings.candidateFrequencyHz > 0) ||
      settings.exposureMs !== undefined && !(Number.isFinite(settings.exposureMs) && settings.exposureMs > 0) ||
      settings.audioChannel !== undefined && !(Number.isSafeInteger(settings.audioChannel) && settings.audioChannel >= 0)) {
    throw new RangeError('INVALID_ANALYSIS_PARAMETER')
  }
}

function canonicalSettings(settings: AnalysisSettings): AnalysisSettings {
  const { window, regions, spatialRegionId, spatialCandidateId, secondaryOpticalRegionId, candidateFrequencyHz, exposureMs, audioChannel, calibration, phasePair } = settings
  if (phasePair != null && (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(phasePair.referenceRegionId) ||
      !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(phasePair.targetRegionId) ||
      phasePair.referenceRegionId === phasePair.targetRegionId ||
      phasePair.mode !== undefined && !['optical-baseband', 'conditional-audio'].includes(phasePair.mode))) {
    throw new RangeError('INVALID_PHASE_PAIR')
  }
  if (spatialCandidateId !== undefined && (!/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(spatialCandidateId) ||
      candidateFrequencyHz !== undefined)) throw new RangeError('INVALID_SPATIAL_CANDIDATE')
  const result = {
    window: { startIndex: window.startIndex, endIndex: window.endIndex, ...(window.detail ? { detail: true } : {}) },
    regions: regions.map(({ id, role, rect: { x, y, width, height } }) => ({ id, role, rect: { x, y, width, height } })),
    spatialRegionId, spatialCandidateId, candidateFrequencyHz, exposureMs, audioChannel,
    ...(secondaryOpticalRegionId === undefined ? {} : { secondaryOpticalRegionId }),
    phasePair: phasePair == null ? phasePair : { referenceRegionId: phasePair.referenceRegionId,
      targetRegionId: phasePair.targetRegionId, mode: phasePair.mode }
  }
  if (!calibration) return result
  const { mode, axis } = calibration
  if (axis === undefined ? mode !== 'RS_NONE_BOUND_ONLY' : !['+x', '-x', '+y', '-y'].includes(axis)) {
    throw new RangeError('INVALID_READOUT_AXIS')
  }
  if (mode === 'RS_NONE_BOUND_ONLY') {
    const { maxReadoutMs } = calibration
    if (maxReadoutMs !== undefined && !(Number.isFinite(maxReadoutMs) && maxReadoutMs >= 0 && maxReadoutMs <= 100)) {
      throw new RangeError('INVALID_READOUT_BOUND')
    }
    return { ...result, calibration: { mode, axis, maxReadoutMs } }
  }
  if (mode === 'RS_SUPPLIED_PARAMETER') {
    const { readoutMs, readoutStdMs, cropSpanFraction } = calibration
    if (cropSpanFraction !== undefined && !(Number.isFinite(cropSpanFraction) && cropSpanFraction > 0 && cropSpanFraction <= 1) ||
        readoutStdMs !== undefined && !(Number.isFinite(readoutStdMs) && readoutStdMs >= 0) ||
        !(Number.isFinite(readoutMs) && Math.abs(readoutMs) <= 45)) throw new RangeError('INVALID_READOUT_PARAMETER')
    return { ...result, calibration: { mode, axis, readoutMs, readoutStdMs, cropSpanFraction } }
  }
  if (mode === 'RS_CALIBRATED_SINGLE_PHASE_STRIP' && calibration.assumedConstantPhase === true &&
      result.regions.some(region => region.id === calibration.regionId)) {
    return { ...result, calibration: { mode, axis, regionId: calibration.regionId, assumedConstantPhase: true } }
  }
  throw new RangeError('INVALID_READOUT_CALIBRATION')
}

function assertHistoryMatch(source: MediaSource, analysis: AnalysisSummary): void {
  if (source.metadata.id !== analysis.mediaId) throw new Error('HISTORY_MEDIA_HASH_MISMATCH')
  const sourceTiming = source.metadata.timeline
  const stamps = analysis.timestampsUs
  if (sourceTiming.origin !== analysis.timing || (stamps && stamps.some((pts, index) =>
    sourceTiming.frames[analysis.settings.window.startIndex + index]?.ptsUs !== pts))) {
    throw new Error('HISTORY_TIMING_MISMATCH')
  }
}

export interface SonophaseOptions {
  readonly history?: HistoryStore
  readonly assistant?: EvidenceAssistant
}

export class SonophaseEngine {
  #takes: Record<Slot, Take | null> = { before: null, after: null }
  #job: Job | null = null
  #operationId = 0
  #analysisWorker = new AnalysisWorker()
  #revision = 0
  #disposed = false
  #decodeTail: Promise<void> = Promise.resolve()
  #comparison: Comparison | null = null
  #ai: AiResult | null = null
  #events = new Set<(event: EngineEvent) => void>()
  #frameRequests: Partial<Record<Slot, AbortController>> = {}
  #history: HistoryStore
  #assistant: EvidenceAssistant

  constructor(options: SonophaseOptions = {}) {
    this.#history = options.history ?? defaultHistory()
    this.#assistant = options.assistant ?? new EvidenceAssistant()
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.#assertActive()
    this.#events.add(listener)
    return () => this.#events.delete(listener)
  }

  #emit(event: EngineEvent): void {
    for (const listener of this.#events) {
      try { listener(event) } catch (error) { globalThis.reportError?.(error) }
    }
  }

  #publish(): void {
    if (this.#events.size) this.#emit({ type: 'state', snapshot: this.getSnapshot() })
  }

  #assertActive(): void { if (this.#disposed) throw new Error('ENGINE_DISPOSED') }
  #require(slot: Slot): Take {
    this.#assertActive()
    const take = this.#takes[slot]
    if (!take) throw new Error('TAKE_NOT_LOADED')
    return take
  }

  #invalidate(): void {
    this.#ai = null
    this.#comparison = null
    this.#assistant.invalidate()
  }

  getSnapshot(): EngineSnapshot {
    const takeSnapshot = (slot: Slot): TakeSnapshot | null => {
      const take = this.#takes[slot]
      if (!take) return null
      const { id, kind, timeline } = take.source.metadata
      return { mediaId: id, kind, frameCount: timeline.frames.length,
        playback: take.playback, analysis: take.result?.summary ?? null }
    }
    return structuredClone({ contract: PRODUCT_CONTRACT, uiStatus: UI_UX_STATUS,
      before: takeSnapshot('before'), after: takeSnapshot('after'), comparison: this.#comparison, ai: this.#ai,
      activeOperation: this.#job?.operation ?? null })
  }

  async #run<T>(slot: Slot, kind: EngineOperationKind, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.#assertActive()
    const previous = this.#job
    const operation: EngineOperation = { id: ++this.#operationId, slot, kind, stage: null, fraction: 0 }
    const job: Job = { operation, controller: new AbortController() }
    this.#job = job
    if (previous) this.#cancel(previous)
    const signal = job.controller.signal
    try {
      signal.throwIfAborted()
      this.#emit({ type: 'operation', operation: { ...operation }, operationId: operation.id })
      signal.throwIfAborted()
      const result = await fn(signal)
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (!signal.aborted) this.#emit({ type: 'error', slot, operationId: operation.id,
        code: error instanceof MediaError ? error.code : error instanceof Error ? error.message : 'OPERATION_FAILED' })
      throw error
    } finally {
      if (this.#job === job) {
        this.#job = null
        this.#emit({ type: 'operation', operation: null, operationId: operation.id })
      }
    }
  }

  // Serializing decoder-facing operations bounds simultaneously requested decode streams.
  async #decode<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
    const queued = this.#decodeTail.then(() => {
      this.#assertActive()
      signal?.throwIfAborted()
      return operation()
    })
    this.#decodeTail = queued.then(() => {}, () => {})
    return queued
  }

  #progress(slot: Slot, signal: AbortSignal, stage: string, fraction: number): void {
    const job = this.#job
    if (!signal.aborted && job?.operation.slot === slot) {
      job.operation = { ...job.operation, stage, fraction }
      this.#emit({ type: 'progress', slot, stage, fraction, operationId: job.operation.id })
    }
  }

  #cancel(job: Job): void {
    if (this.#job === job) this.#job = null
    job.controller.abort(cancelled())
    this.#emit({ type: 'cancelled', slot: job.operation.slot, operationId: job.operation.id })
  }

  cancelActiveJob(): void {
    if (this.#job) this.#cancel(this.#job)
  }

  async #load(slot: Slot, load: (signal: AbortSignal) => Promise<MediaSource>, expected?: AnalysisSummary): Promise<MediaMetadata> {
    return this.#run(slot, 'IMPORT', async signal => {
      this.#progress(slot, signal, 'media admission and presentation index', 0)
      const source = await this.#decode(signal, () => load(signal))
      try {
        signal.throwIfAborted()
        if (expected) assertHistoryMatch(source, expected)
      } catch (error) {
        source.dispose()
        throw error
      }
      this.#frameRequests[slot]?.abort(cancelled())
      this.#takes[slot]?.source.dispose()
      this.#takes[slot] = { source, playback: { index: 0, ptsUs: source.metadata.timeline.frames[0].ptsUs,
        rate: 1, playing: false }, result: null, playbackClock: null }
      this.#invalidate()
      this.#progress(slot, signal, 'media admitted', 1)
      this.#publish()
      return structuredClone(source.metadata)
    })
  }

  load(slot: Slot, blob: Blob, options?: MediaOptions): Promise<MediaMetadata> {
    return this.#load(slot, signal => openMedia(blob, options, signal))
  }

  loadSequence(slot: Slot, blobs: readonly Blob[], timing: SequenceTiming, options?: MediaOptions): Promise<MediaMetadata> {
    return this.#load(slot, signal => openImageSequence(blobs, timing, options, signal))
  }

  metadata(slot: Slot): MediaMetadata { return structuredClone(this.#require(slot).source.metadata) }

  mediaInfo(slot: Slot): MediaInfo {
    const { timeline, ...details } = this.#require(slot).source.metadata
    return structuredClone({ ...details, frameCount: timeline.frames.length, timingOrigin: timeline.origin })
  }

  getTimelinePage(slot: Slot, startIndex: number, count: number): readonly FrameTiming[] {
    const frames = this.#require(slot).source.metadata.timeline.frames
    if (!Number.isSafeInteger(startIndex) || startIndex < 0 || startIndex > frames.length ||
        !Number.isSafeInteger(count) || count < 1 || count > 512) throw new RangeError('INVALID_TIMELINE_PAGE')
    return frames.slice(startIndex, startIndex + count).map(frame => ({ ...frame }))
  }

  unload(slot: Slot): void {
    this.#assertActive()
    const take = this.#takes[slot]
    this.#takes[slot] = null
    this.#frameRequests[slot]?.abort(cancelled())
    if (this.#job?.operation.slot === slot) this.cancelActiveJob()
    take?.source.dispose()
    this.#invalidate()
    this.#publish()
  }

  async analyze(slot: Slot, requestedSettings: AnalysisSettings): Promise<AnalysisSummary> {
    const take = this.#require(slot)
    const settings = canonicalSettings(requestedSettings)
    validateSettings(take.source, settings)
    return this.#run(slot, 'ANALYZE', async signal => {
      const revision = ++this.#revision
      take.result = null
      this.#invalidate()
      this.#publish()
      this.#progress(slot, signal, 'decode and luma conversion', 0.02)
      const decodeStart = performance.now()
      const window = await this.#decode(signal, () => take.source.analysisWindow(settings.window, signal))
      const decodeMs = performance.now() - decodeStart
      const size = window.analysisSize
      const lumaPixels = window.lumaPixels ?? new Uint8Array(size.width * size.height * window.frames.length)
      if (!window.lumaPixels) window.frames.forEach((frame, i) => lumaPixels.set(frame.luma, i * size.width * size.height))
      const timestampsUs = Float64Array.from(window.frames, frame => frame.ptsUs)
      let audio: NativeAudio | null = null
      let audioError: string | null = null
      const audioStart = performance.now()
      if (take.source.metadata.audio.state === 'available' && timestampsUs.length > 1) {
        this.#progress(slot, signal, 'native audio decode', 0.08)
        const end = window.frames.at(-1)!
        try { audio = await this.#decode(signal, () => take.source.audio(signal,
          { startUs: timestampsUs[0], endUs: end.ptsUs + Math.max(1, end.durationUs) })) }
        catch { signal.throwIfAborted(); audioError = 'AUDIO_WINDOW_UNAVAILABLE' }
      }
      const audioMs = performance.now() - audioStart
      signal.throwIfAborted()
      const { id, kind, sourceSize, audio: audioMetadata } = take.source.metadata
      const input = { media: { id, kind, sourceSize, audio: audioMetadata }, revision, timing: window.timing, settings, audio, audioError,
        batch: { ...size, lumaPixels, timestampsUs } }
      const progress = (stage: string, fraction: number) => this.#progress(slot, signal, stage, fraction)
      const computeStart = performance.now()
      const computed = typeof Worker === 'undefined' ? solveAnalysis(input, progress, signal) : await this.#analysisWorker.compute(input, progress, signal)
      signal.throwIfAborted()
      take.result = { ...computed, summary: { ...computed.summary, stageMs: {
        'decode and luma conversion': decodeMs, 'native audio decode': audioMs,
        'analysis wall time': performance.now() - computeStart, ...computed.summary.stageMs } } }
      this.#publish()
      return structuredClone(take.result.summary)
    })
  }

  getAnalysis(slot: Slot): SolvedAnalysis | null { return structuredClone(this.#require(slot).result) }

  getAnalysisSummary(slot: Slot): AnalysisSummary | null {
    return structuredClone(this.#require(slot).result?.summary ?? null)
  }

  #analysisRevision(slot: Slot, revision: number): SolvedAnalysis {
    const result = this.#require(slot).result
    if (!result || result.summary.revision !== revision) throw new Error('STALE_ANALYSIS_REVISION')
    return result
  }

  getRegionAnalysis(slot: Slot, revision: number, regionId: string) {
    return structuredClone(this.#analysisRevision(slot, revision).regions.find(region => region.id === regionId) ?? null)
  }

  getRegionPlots(slot: Slot, revision: number, regionId: string, candidateId?: string) {
    return copyRegionPlots(this.#analysisRevision(slot, revision), regionId, candidateId)
  }

  getCandidateCatalog(slot: Slot, revision: number, regionId?: string) {
    return buildCandidateCatalog(this.#analysisRevision(slot, revision), regionId)
  }

  getAcousticSpectrum(slot: Slot, revision: number) {
    return structuredClone(this.#analysisRevision(slot, revision).audioSpectrum)
  }

  getFieldInfo(slot: Slot, revision: number) {
    const result = this.#analysisRevision(slot, revision)
    const { field } = result
    if (!field) return { status: 'UNAVAILABLE' as const, revision,
      reason: result.summary.settings.spatialCandidateId || result.summary.settings.candidateFrequencyHz != null
        ? 'REQUESTED_CANDIDATE_UNAVAILABLE' as const : 'NO_MEASURED_FIELD' as const }
    return { status: 'AVAILABLE' as const, revision, candidateId: field.candidateId, frequencyHz: field.frequencyHz,
      size: { width: field.width, height: field.height }, referenceTimeUs: field.referenceTimeUs,
      interpretation: field.frequencyInterpretation, supportedCoverage: field.supportedCoverage,
      maxSafeMagnificationGain: field.maxSafeMagnificationGain, coherenceRegime: field.coherenceRegime,
      reason: field.reason, rollingShutter: structuredClone(field.rollingShutter) }
  }

  getFieldTile(slot: Slot, revision: number, layer: FieldLayer, bounds: Rect) {
    const { field } = this.#analysisRevision(slot, revision)
    return field ? copyFieldTile(field, revision, layer, bounds) : null
  }

  getFieldContours(slot: Slot, revision: number) {
    const { field } = this.#analysisRevision(slot, revision)
    return field ? structuredClone(field.nodalContours) : null
  }

  getFrameTiming(slot: Slot, index: number): FrameTiming {
    const timing = this.#require(slot).source.metadata.timeline.frames[index]
    if (!Number.isSafeInteger(index) || !timing) throw new RangeError('FRAME_INDEX_OUT_OF_RANGE')
    return { ...timing }
  }

  async audio(slot: Slot, interval?: { readonly startUs: number; readonly endUs: number }, signal?: AbortSignal): Promise<NativeAudio | null> {
    const source = this.#require(slot).source
    return this.#decode(signal, () => source.audio(signal, interval))
  }

  async waveform(slot: Slot, request: WaveformRequest, signal?: AbortSignal): Promise<WaveformResult> {
    validateWaveformRequest(request)
    const take = this.#require(slot)
    const { audio } = take.source.metadata
    if (audio.state === 'absent') return { status: 'SOURCE_AUDIO_ABSENT' }
    if (audio.state === 'unsupported') return { status: 'SOURCE_AUDIO_UNSUPPORTED' }
    if (audio.channels !== undefined && request.channel >= audio.channels) throw new RangeError('INVALID_AUDIO_CHANNEL')
    const pcm = await this.#decode(signal, () => take.source.audio(signal, request))
    signal?.throwIfAborted()
    if (this.#takes[slot] !== take) throw cancelled()
    return pcm ? summarizeWaveform(pcm, request, signal) : { status: 'NO_AUDIO_IN_WINDOW' }
  }

  async frame(slot: Slot, index: number, signal?: AbortSignal): Promise<ColorFrame> {
    const source = this.#require(slot).source
    return this.#decode(signal, () => source.frame(index, signal))
  }

  #render(take: Take, original: ColorFrame, gain: number, regionId?: string, signal?: AbortSignal,
    workspace?: ExportWarpWorkspace): ProcessedFrame {
    const field = take.result?.field ?? null
    const region = regionId ? take.result?.regions.find(item => item.id === regionId) : undefined
    if (regionId && !region) throw new RangeError('UNKNOWN_RENDER_REGION')
    const sx = field ? field.width / original.width : 1
    const sy = field ? field.height / original.height : 1
    const { timestampUs, ...warped } = warpFrame({ ...original, timestampUs: original.ptsUs }, field,
      gain, { scaleX: sx, scaleY: sy, offsetX: (sx - 1) / 2, offsetY: (sy - 1) / 2 }, region?.bounds, signal, workspace)
    return { ...warped, ptsUs: timestampUs, index: original.index, durationUs: original.durationUs,
      colorSpace: original.colorSpace, revision: take.result?.summary.revision ?? null, candidateId: field?.candidateId ?? null }
  }

  async processedFrame(slot: Slot, index: number, gain: number, regionId?: string, signal?: AbortSignal): Promise<ProcessedFrame> {
    const take = this.#require(slot)
    const revision = take.result
    const original = await this.#decode(signal, () => take.source.frame(index, signal))
    signal?.throwIfAborted()
    if (this.#takes[slot] !== take || take.result !== revision) throw cancelled()
    return this.#render(take, original, gain, regionId, signal)
  }

  async frameAt(slot: Slot, ptsUs: number, policy: FrameQueryPolicy = 'exact', signal?: AbortSignal): Promise<ColorFrame | null> {
    const timing = queryFrame(this.#require(slot).source.metadata.timeline, ptsUs, policy)
    return timing ? this.frame(slot, timing.index, signal) : null
  }

  async processedFrameAt(slot: Slot, ptsUs: number, gain: number,
    options: { readonly policy?: FrameQueryPolicy; readonly regionId?: string; readonly signal?: AbortSignal } = {}
  ): Promise<ProcessedFrame | null> {
    const timing = queryFrame(this.#require(slot).source.metadata.timeline, ptsUs, options.policy)
    return timing ? this.processedFrame(slot, timing.index, gain, options.regionId, options.signal) : null
  }

  async seekIndex(slot: Slot, index: number): Promise<ColorFrame> {
    const take = this.#require(slot)
    this.#frameRequests[slot]?.abort(cancelled())
    const controller = new AbortController()
    this.#frameRequests[slot] = controller
    this.#emit({ type: 'seeking', slot, index })
    try {
      const frame = await this.#decode(controller.signal, () => take.source.frame(index, controller.signal))
      controller.signal.throwIfAborted()
      take.playback = { ...take.playback, index, ptsUs: frame.ptsUs }
      take.playbackClock = null
      this.#emit({ type: 'frame', slot, timing: { index, ptsUs: frame.ptsUs, durationUs: frame.durationUs } })
      this.#publish()
      return frame
    } finally {
      if (this.#frameRequests[slot] === controller) delete this.#frameRequests[slot]
    }
  }

  seekTime(slot: Slot, ptsUs: number, policy?: SeekPolicy): Promise<ColorFrame> {
    return this.seekIndex(slot, findFrame(this.#require(slot).source.metadata.timeline, ptsUs, policy).index)
  }

  step(slot: Slot, by: number): Promise<ColorFrame> {
    const take = this.#require(slot)
    if (!Number.isSafeInteger(by)) throw new RangeError('INVALID_FRAME_STEP')
    const last = take.source.metadata.timeline.frames.length - 1
    return this.seekIndex(slot, Math.min(last, Math.max(0, take.playback.index + by)))
  }

  setPlayback(slot: Slot, playing: boolean, rate = this.#require(slot).playback.rate): PlaybackState {
    const take = this.#require(slot)
    if (!Number.isFinite(rate) || rate < 0.125 || rate > 8) throw new RangeError('INVALID_PLAYBACK_RATE')
    take.playback = { ...take.playback, playing, rate }
    take.playbackClock = null
    this.#publish()
    return { ...take.playback }
  }

  /** Caller supplies a monotonically increasing clock in milliseconds while playing. */
  tick(slot: Slot, wallTimeMs: number): PlaybackState {
    const take = this.#require(slot)
    if (!take.playback.playing) return { ...take.playback }
    if (!Number.isFinite(wallTimeMs)) throw new RangeError('INVALID_PLAYBACK_CLOCK')
    take.playbackClock ??= { startMs: wallTimeMs, startPtsUs: take.playback.ptsUs, lastMs: wallTimeMs }
    const clock = take.playbackClock
    if (wallTimeMs < clock.lastMs) throw new RangeError('NON_MONOTONIC_PLAYBACK_CLOCK')
    clock.lastMs = wallTimeMs
    const ptsUs = clock.startPtsUs + Math.max(0, wallTimeMs - clock.startMs) * 1000 * take.playback.rate
    const timeline = take.source.metadata.timeline
    const next = findFrame(timeline, ptsUs, 'before')
    const playing = ptsUs < timeline.frames.at(-1)!.ptsUs + Math.max(1, timeline.frames.at(-1)!.durationUs)
    const changed = next.index !== take.playback.index || playing !== take.playback.playing
    take.playback = { ...take.playback, index: next.index, ptsUs: next.ptsUs, playing }
    if (changed) this.#publish()
    return { ...take.playback }
  }

  linkedTime(relativeUs: number, afterOffsetUs = 0) {
    return linkedTime(this.#require('before').source.metadata.timeline, this.#require('after').source.metadata.timeline,
      relativeUs, afterOffsetUs)
  }

  compare(regionId: string, options?: ComparisonOptions): Comparison {
    const a = this.#require('before').result
    const b = this.#require('after').result
    if (!a || !b) throw new Error('BOTH_TAKES_REQUIRE_ANALYSIS')
    this.#comparison = compareAnalyses(a, b, regionId, options)
    this.#assistant.invalidate()
    this.#ai = null
    this.#publish()
    return structuredClone(this.#comparison)
  }

  #summaries(): AnalysisSummary[] {
    return slots.flatMap(slot => {
      const summary = this.#takes[slot]?.result?.summary
      return summary ? [summary] : []
    })
  }

  getAssistantAvailability() { this.#assertActive(); return this.#assistant.availability() }

  previewCloud() { return this.#assistant.preview(this.#summaries(), this.#comparison) }

  async assist(route: 'deterministic' | 'local' | 'cloud', options?: { consent?: AiConsent; frame?: Blob }): Promise<AiResult> {
    this.#assertActive()
    const analyses = this.#summaries()
    const response = route === 'deterministic' ? this.#assistant.deterministic(analyses, this.#comparison) :
      await this.#assistant.request(route, analyses, this.#comparison, options)
    if (!this.#disposed && response.status !== 'STALE') {
      this.#ai = response
      this.#publish()
    }
    return structuredClone(response)
  }

  async saveHistory(slot: Slot) {
    const summary = this.#require(slot).result?.summary
    if (!summary) throw new Error('NO_ANALYSIS')
    return this.#history.save(summary)
  }
  listHistory() { this.#assertActive(); return this.#history.list() }
  deleteHistory(id: string) { this.#assertActive(); return this.#history.delete(id) }

  async restore(slot: Slot, id: string, original?: Blob | { blobs: readonly Blob[]; timing: SequenceTiming }): Promise<AnalysisSummary> {
    const entry = (await this.listHistory()).find(item => item.id === id)
    if (!entry) throw new Error('UNKNOWN_HISTORY_ENTRY')
    const { width, height } = entry.analysis.size
    const options = { analysisMaxWidth: width, analysisMaxHeight: height }
    if (original instanceof Blob) {
      await this.#load(slot, signal => openMedia(original, options, signal), entry.analysis)
    } else if (original) {
      await this.#load(slot, signal => openImageSequence(original.blobs, original.timing, options, signal), entry.analysis)
    }
    assertHistoryMatch(this.#require(slot).source, entry.analysis)
    return this.analyze(slot, entry.analysis.settings)
  }

  exportEvidence(format: 'json' | 'csv' | 'markdown'): string {
    const array = (values: Float64Array) => Array.from(values, value => Number.isFinite(value) ? value : null)
    const analyses = slots.flatMap(slot => {
      const solved = this.#takes[slot]?.result
      if (!solved) return []
      const traces: TraceEvidence[] = solved.regions.map(({ id, raw, corrected, spectrum, projection, alias }) => ({
        regionId: id, timestampsUs: Array.from(raw.timestampsUs), rawDxPx: array(raw.dxPx), rawDyPx: array(raw.dyPx),
        dxPx: array(corrected.dxPx), dyPx: array(corrected.dyPx), valid: Array.from(corrected.valid),
        reasons: [...corrected.reasons], frequenciesHz: Array.from(spectrum.spectrum.frequenciesHz),
        spectralPowerFraction: Array.from(spectrum.spectrum.power), trackingMode: corrected.trackingMode,
        projectionAxis: projection, falseAlarmP: spectrum.falseAlarmP,
        candidates: spectrum.candidates.map(candidate => ({
          frequencyHz: candidate.frequencyHz, power: candidate.power, detected: candidate.detected
        })), acousticStatus: alias.status
      }))
      const field = solved.field
      const fieldEvidence = field ? {
        width: field.width, height: field.height, frequencyHz: field.frequencyHz, interpretation: field.frequencyInterpretation,
        candidateId: field.candidateId ?? undefined, referenceTimeUs: field.referenceTimeUs,
        supportedCoverage: field.supportedCoverage, rollingShutterMode: field.rollingShutter.mode,
        rollingShutterDeskewApplied: field.rollingShutter.applied,
        validMaskRunLengths: encodeMask(field.validMask), renderMaskRunLengths: encodeMask(field.renderMask)
      } : null
      return [{ summary: solved.summary, traces, field: fieldEvidence }]
    })
    const evidence = makeEvidence(analyses, this.#comparison, this.#ai)
    if (format === 'json') return evidenceJson(evidence)
    if (format === 'csv') return evidenceCsv(evidence)
    return evidenceMarkdown(evidence)
  }

  async exportCapabilities(slot: Slot) {
    const take = this.#require(slot)
    const capabilities = await probeVideoExportCapabilities(take.source.metadata)
    if (this.#takes[slot] !== take) throw cancelled()
    return capabilities
  }

  exportVideo(slot: Slot, gain: number, options: VideoExportOptions & { readonly regionId?: string }) {
    const take = this.#require(slot)
    return this.#run(slot, 'EXPORT_VIDEO', async jobSignal => {
      const signal = options.signal ? AbortSignal.any([jobSignal, options.signal]) : jobSignal
      const result = take.result
      const gains: number[] = []
      const coverage: number[] = []
      const { width, height } = take.source.metadata.sourceSize
      const workspace = new ExportWarpWorkspace(width, height)
      const output = await this.#decode(signal, () => exportProcessedVideo(take.source, original => {
        signal.throwIfAborted()
        const processed = this.#render(take, original, gain, options.regionId, signal, workspace)
        gains.push(processed.effectiveGain)
        coverage.push(processed.supportedCoverage)
        return processed
      }, { ...options, signal, onProgress: (completed, total) => {
        this.#progress(slot, signal, 'encode and mux', completed / total)
        options.onProgress?.(completed, total)
      } }))
      signal.throwIfAborted()
      return { blob: output.blob, sidecar: { ...output.sidecar, engineContract: PRODUCT_CONTRACT,
        revision: result?.summary.revision ?? null, requestedGain: gain, effectiveGains: gains,
        supportedCoverage: coverage, frequencyInterpretation: result?.field?.frequencyInterpretation ?? null,
        fieldCandidateId: result?.field?.candidateId ?? null, fieldFrequencyHz: result?.field?.frequencyHz ?? null,
        fieldReferenceTimeUs: result?.field?.referenceTimeUs ?? null,
        settings: result ? structuredClone(result.summary.settings) : null } }
    })
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.cancelActiveJob()
    this.#analysisWorker.dispose()
    for (const slot of slots) {
      this.#frameRequests[slot]?.abort(cancelled())
      this.#takes[slot]?.source.dispose()
      this.#takes[slot] = null
    }
    this.#events.clear()
    this.#invalidate()
  }
}

export type HeadlessFrontendSeam = Pick<SonophaseEngine, keyof SonophaseEngine>
