export interface Point { readonly x: number; readonly y: number }
export interface Size { readonly width: number; readonly height: number }
export interface Rect extends Point, Size {}
export type QuarterTurn = 0 | 90 | 180 | 270
export type MediaKind = 'video' | 'image' | 'image-sequence'
export type TimingOrigin = 'decoded-pts' | 'explicit' | 'assumed-period' | 'static'
export type AudioState = 'available' | 'absent' | 'unsupported'
export interface FrameTiming { readonly index: number; readonly ptsUs: number; readonly durationUs: number }
export interface Timeline { readonly origin: TimingOrigin; readonly frames: readonly FrameTiming[] }
export interface MediaMetadata {
  readonly id: string
  readonly label: string
  readonly kind: MediaKind
  readonly container: string
  readonly sourceSize: Size
  /** Clockwise track rotation before horizontal flip. Image EXIF is applied by the browser. */
  readonly orientation: QuarterTurn
  readonly orientationSource?: 'container' | 'image-decoder-applied'
  readonly codedSize?: Size
  readonly codedVisibleRect?: Rect
  readonly flipped?: boolean
  readonly pixelAspectRatio?: { readonly numerator: number; readonly denominator: number }
  readonly durationUs: number
  readonly timeline: Timeline
  readonly videoCodec?: string
  readonly audio: { readonly state: AudioState; readonly codec?: string; readonly sampleRate?: number; readonly channels?: number }
}
export interface ColorFrame extends FrameTiming, Size {
  readonly rgba: Uint8ClampedArray
  readonly colorSpace: 'srgb'
}
export interface LumaFrame extends FrameTiming, Size { readonly luma: Uint8Array }
export interface WindowSelection {
  readonly startIndex: number
  readonly endIndex: number
  readonly detail?: boolean
}
export interface AnalysisWindow {
  readonly frames: readonly LumaFrame[]
  /** Owned buffer shared with the frame views when provided by the decoder. */
  readonly lumaPixels?: Uint8Array
  readonly sourceSize: Size
  readonly analysisSize: Size
  readonly timing: TimingOrigin
  readonly selection: WindowSelection
}
export interface AudioBlock {
  readonly ptsUs: number
  readonly channels: readonly Float32Array[]
}
export interface NativeAudio {
  readonly sampleRate: number
  readonly channels: number
  readonly blocks: readonly AudioBlock[]
}
export interface MediaSource {
  readonly metadata: MediaMetadata
  frame(index: number, signal?: AbortSignal): Promise<ColorFrame>
  colorFrames?(startIndex: number, endIndex: number, signal?: AbortSignal): AsyncIterable<ColorFrame>
  analysisWindow(selection: WindowSelection, signal?: AbortSignal): Promise<AnalysisWindow>
  audio(signal?: AbortSignal, interval?: { readonly startUs: number; readonly endUs: number }): Promise<NativeAudio | null>
  dispose(): void
}
export interface Region {
  readonly id: string
  /** Coordinates normalized to the oriented source frame. */
  readonly rect: Rect
  readonly role: 'probe' | 'anchor'
}
