import {
  EvidenceAssistant, SonophaseEngine, createNativeLocalProvider, normalizedRegionToPixels, viewerTransform,
  type AnalysisSettings, type ColorFrame, type ComparisonOptions, type MediaInfo, type MediaOptions,
  type PlaybackState, type Point, type Rect, type Region, type SeekPolicy, type SequenceTiming,
  type Slot, type ViewerGeometry
} from '../src/index'

export interface RecordingView {
  readonly media: MediaInfo
  readonly firstPtsUs: number
  readonly lastPtsUs: number
  /** Mean observation rate between first and last PTS. See media.timingOrigin for its provenance. */
  readonly averageFps: number | null
}

export interface PlaybackPreview {
  readonly playback: PlaybackState
  readonly frame: ColorFrame | null
}

/** Intersect a drag with the visible part of the fitted source before mapping to normalized coordinates. */
export function viewportRegion(geometry: ViewerGeometry, from: Point, to: Point): Rect | null {
  if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) throw new RangeError('INVALID_VIEWPORT_SELECTION')
  const transform = viewerTransform(geometry)
  const crop = geometry.crop ?? { x: 0, y: 0, ...geometry.source }
  const start = transform.sourceToViewport(crop)
  const end = transform.sourceToViewport({ x: crop.x + crop.width, y: crop.y + crop.height })
  const left = Math.max(0, start.x, Math.min(from.x, to.x))
  const top = Math.max(0, start.y, Math.min(from.y, to.y))
  const right = Math.min(geometry.viewport.width, end.x, Math.max(from.x, to.x))
  const bottom = Math.min(geometry.viewport.height, end.y, Math.max(from.y, to.y))
  if (left >= right || top >= bottom) return null

  const beginX = (crop.x + crop.width * (left - start.x) / (end.x - start.x)) / geometry.source.width
  const beginY = (crop.y + crop.height * (top - start.y) / (end.y - start.y)) / geometry.source.height
  const endX = Math.min(1, (crop.x + crop.width * (right - start.x) / (end.x - start.x)) / geometry.source.width)
  const endY = Math.min(1, (crop.y + crop.height * (bottom - start.y) / (end.y - start.y)) / geometry.source.height)
  return { x: beginX, y: beginY, width: endX - beginX, height: endY - beginY }
}

type SourceTag = { readonly slot: Slot; readonly signal: AbortSignal }

export class FrontendSession {
  readonly #regions: Record<Slot, Map<string, Region>> = { before: new Map(), after: new Map() }
  readonly #sources = { before: new AbortController(), after: new AbortController() }
  readonly #frameSources = new WeakMap<ColorFrame, SourceTag>()
  readonly #playbackRequests = new Map<Slot, AbortController>()
  readonly #presentedIndex = new Map<Slot, number>()

  constructor(readonly engine = new SonophaseEngine({
    assistant: new EvidenceAssistant(undefined, createNativeLocalProvider())
  })) {}

  async importFile(slot: Slot, file: Blob, options?: MediaOptions): Promise<RecordingView> {
    const label = options?.label ?? (typeof File !== 'undefined' && file instanceof File ? file.name : undefined)
    await this.engine.load(slot, file, { ...options, label })
    this.#resetSource(slot)
    return this.#recording(slot)
  }

  async importSequence(slot: Slot, files: readonly Blob[], timing: SequenceTiming, options?: MediaOptions): Promise<RecordingView> {
    await this.engine.loadSequence(slot, files, timing, options)
    this.#resetSource(slot)
    return this.#recording(slot)
  }

  media(slot: Slot): RecordingView | null {
    try {
      return this.#recording(slot)
    } catch (error) {
      if (error instanceof Error && error.message === 'TAKE_NOT_LOADED') return null
      throw error
    }
  }

  #recording(slot: Slot): RecordingView {
    const media = this.engine.mediaInfo(slot)
    const firstPtsUs = this.engine.getFrameTiming(slot, 0).ptsUs
    const lastPtsUs = this.engine.getFrameTiming(slot, media.frameCount - 1).ptsUs
    const averageFps = lastPtsUs > firstPtsUs ? 1_000_000 * (media.frameCount - 1) / (lastPtsUs - firstPtsUs) : null
    return { media, firstPtsUs, lastPtsUs, averageFps }
  }

  timelinePage(slot: Slot, start: number, count: number) {
    return this.engine.getTimelinePage(slot, start, count)
  }

  #readSignal(slots: readonly Slot[], signal?: AbortSignal): AbortSignal {
    const signals = slots.map(slot => this.#sources[slot].signal)
    if (signal) signals.push(signal)
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals)
  }

  async thumbnail(slot: Slot, index: number, signal?: AbortSignal): Promise<Blob> {
    const request = this.#readSignal([slot], signal)
    const frame = await this.engine.frame(slot, index, request)
    request.throwIfAborted()
    const scale = Math.min(1, 256 / frame.width, 144 / frame.height)
    const width = Math.max(1, Math.round(frame.width * scale))
    const height = Math.max(1, Math.round(frame.height * scale))
    const image = new ImageData(frame.rgba as Uint8ClampedArray<ArrayBuffer>, frame.width, frame.height)
    const bitmap = await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' })
    try {
      request.throwIfAborted()
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d', { alpha: false })
      if (!context) throw new Error('THUMBNAIL_CANVAS_UNAVAILABLE')
      context.drawImage(bitmap, 0, 0)
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
      request.throwIfAborted()
      return blob
    } finally {
      bitmap.close()
    }
  }

  #remember(slot: Slot, frame: ColorFrame, source: AbortSignal): ColorFrame {
    source.throwIfAborted()
    this.#frameSources.set(frame, { slot, signal: source })
    this.#presentedIndex.set(slot, frame.index)
    return frame
  }

  async #seek(slot: Slot, read: () => Promise<ColorFrame>): Promise<ColorFrame> {
    const source = this.#sources[slot].signal
    this.pause(slot)
    return this.#remember(slot, await read(), source)
  }

  seek(slot: Slot, index: number): Promise<ColorFrame> {
    return this.#seek(slot, () => this.engine.seekIndex(slot, index))
  }

  seekTime(slot: Slot, ptsUs: number, policy?: SeekPolicy): Promise<ColorFrame> {
    return this.#seek(slot, () => this.engine.seekTime(slot, ptsUs, policy))
  }

  step(slot: Slot, by: number): Promise<ColorFrame> {
    return this.#seek(slot, () => this.engine.step(slot, by))
  }

  startPlayback(slot: Slot, rate?: number): PlaybackState {
    const playback = this.engine.setPlayback(slot, true, rate)
    this.#stopPlaybackFrame(slot)
    return playback
  }

  pause(slot: Slot): PlaybackState {
    const playback = this.engine.setPlayback(slot, false)
    this.#stopPlaybackFrame(slot)
    return playback
  }

  #stopPlaybackFrame(slot: Slot): void {
    this.#playbackRequests.get(slot)?.abort()
    this.#playbackRequests.delete(slot)
  }

  /** Advance the observed frame clock. At most one preview decode per take is in flight. */
  async tick(slot: Slot, nowMs: number): Promise<PlaybackPreview> {
    const playback = this.engine.tick(slot, nowMs)
    if (this.#playbackRequests.has(slot) || this.#presentedIndex.get(slot) === playback.index) {
      return { playback, frame: null }
    }
    const controller = new AbortController()
    const source = this.#sources[slot].signal
    this.#playbackRequests.set(slot, controller)
    try {
      const frame = await this.engine.frame(slot, playback.index, controller.signal)
      if (controller.signal.aborted) return { playback, frame: null }
      return { playback, frame: this.#remember(slot, frame, source) }
    } catch (error) {
      if (controller.signal.aborted) return { playback, frame: null }
      throw error
    } finally {
      if (this.#playbackRequests.get(slot) === controller) this.#playbackRequests.delete(slot)
    }
  }

  /** A caller may pass its current original frame to reuse the same observation. */
  async reveal(slot: Slot, index: number, gain: number, regionId?: string, signal?: AbortSignal, sourceFrame?: ColorFrame) {
    const request = this.#readSignal([slot], signal)
    const source = this.#sources[slot].signal
    const tag = sourceFrame && this.#frameSources.get(sourceFrame)
    const original = sourceFrame?.index === index && tag?.slot === slot && tag.signal === source
      ? sourceFrame : await this.engine.frame(slot, index, request)
    const amplified = await this.engine.processedFrame(slot, index, gain, regionId, request)
    request.throwIfAborted()
    this.#frameSources.set(original, { slot, signal: source })
    return { original, amplified }
  }

  async linkedFrames(relativeUs: number, afterOffsetUs = 0, signal?: AbortSignal) {
    const request = this.#readSignal(['before', 'after'], signal)
    const timing = this.engine.linkedTime(relativeUs, afterOffsetUs)
    const [before, after] = await Promise.all([
      timing.before ? this.engine.frame('before', timing.before.index, request) : null,
      timing.after ? this.engine.frame('after', timing.after.index, request) : null
    ])
    request.throwIfAborted()
    return { timing, before, after }
  }

  probes(slot: Slot): readonly Region[] {
    return structuredClone([...this.#regions[slot].values()])
  }

  setProbe(slot: Slot, region: Region): void {
    const { sourceSize } = this.engine.mediaInfo(slot)
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(region.id) || !['probe', 'anchor'].includes(region.role)) {
      throw new RangeError('INVALID_REGION')
    }
    normalizedRegionToPixels(region.rect, sourceSize)
    const regions = this.#regions[slot]
    const limit = region.role === 'probe' ? 8 : 1
    const used = [...regions.values()].filter(item => item.id !== region.id && item.role === region.role).length
    if (used >= limit) throw new RangeError('INVALID_REGION_LIMIT_OR_ID')
    regions.set(region.id, structuredClone(region))
  }

  removeProbe(slot: Slot, regionId: string): void {
    this.#regions[slot].delete(regionId)
  }

  analyze(slot: Slot, settings: Omit<AnalysisSettings, 'regions'>) {
    return this.engine.analyze(slot, { ...settings, regions: this.probes(slot) })
  }

  compare(regionId: string, options?: ComparisonOptions) {
    return this.engine.compare(regionId, options)
  }

  unload(slot: Slot): void {
    this.#resetSource(slot)
    this.engine.unload(slot)
  }

  #resetSource(slot: Slot): void {
    this.#stopPlaybackFrame(slot)
    this.#sources[slot].abort()
    this.#sources[slot] = new AbortController()
    this.#presentedIndex.delete(slot)
    this.#regions[slot].clear()
  }

  dispose(): void {
    for (const slot of ['before', 'after'] as const) this.#resetSource(slot)
    this.engine.dispose()
  }
}
