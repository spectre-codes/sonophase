/** Browser-local media access. Timestamps are integer presentation microseconds. */
export type MediaErrorCode =
  | 'FILE_TOO_LARGE' | 'UNSUPPORTED_MEDIA' | 'UNSUPPORTED_VIDEO_CODEC'
  | 'INVALID_TIMESTAMPS' | 'INCONSISTENT_GEOMETRY' | 'UNSUPPORTED_DIMENSIONS'
  | 'WINDOW_TOO_LARGE' | 'OUT_OF_RANGE' | 'DISPOSED' | 'DECODE_FAILED';

export class MediaError extends Error {
  constructor(public readonly code: MediaErrorCode, message: string) {
    super(message);
    this.name = 'MediaError';
  }
}

import type { MediaSource, MediaMetadata, ColorFrame, FrameTiming, LumaFrame, WindowSelection } from '../types';

export type SequenceTiming = { timestampsUs: readonly number[] } | { framePeriodUs: number; startUs?: number };
export interface MediaOptions { analysisMaxWidth?: number; analysisMaxHeight?: number; label?: string }

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_PIXELS = 1920 * 1080;
const MAX_WINDOW = 300;

export function abort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Operation cancelled', 'AbortError');
}

export function validateTimestamps(timestampsUs: readonly number[]): void {
  for (let i = 0; i < timestampsUs.length; i++) {
    if (!Number.isSafeInteger(timestampsUs[i]) || timestampsUs[i] < 0 || (i > 0 && timestampsUs[i] <= timestampsUs[i - 1])) {
      throw new MediaError('INVALID_TIMESTAMPS', 'Presentation timestamps must be strictly increasing integer microseconds.');
    }
  }
}

export function timingDiagnostics(timestampsUs: readonly number[]): { uniform: boolean | null; medianIntervalUs: number | null; maxRelativeDeviation: number | null } {
  validateTimestamps(timestampsUs);
  if (timestampsUs.length < 3) return { uniform: null, medianIntervalUs: null, maxRelativeDeviation: null };
  const intervals = timestampsUs.slice(1).map((value, i) => value - timestampsUs[i]);
  const sorted = [...intervals].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  const maxRelativeDeviation = intervals.reduce((maximum, value) => Math.max(maximum, Math.abs(value - median) / median), 0);
  return { uniform: maxRelativeDeviation <= 0.05, medianIntervalUs: median, maxRelativeDeviation };
}

export function sanitizedLabel(label: string): string {
  return (label.split(/[\\/]/).at(-1) ?? '').replace(/[\p{Cc}\p{Cf}<>]/gu, '').trim().slice(0, 120) || 'local media';
}

export async function contentId(blobs: readonly Blob[], signal?: AbortSignal): Promise<string> {
  // Hash each source separately, then hash the ordered, length-delimited digest list.
  const descriptors: string[] = [];
  for (const blob of blobs) {
    abort(signal);
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    descriptors.push(`${blob.size}:${Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('')}`);
  }
  const final = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(descriptors.join('\n')));
  return `sha256:${Array.from(new Uint8Array(final), x => x.toString(16).padStart(2, '0')).join('')}`;
}

export function canvas(width: number, height: number): OffscreenCanvas {
  if (typeof OffscreenCanvas === 'undefined') throw new MediaError('UNSUPPORTED_MEDIA', 'OffscreenCanvas is required to inspect local image pixels.');
  return new OffscreenCanvas(width, height);
}

/** Each decoded frame is a compatibility view into one bounded transferable buffer. */
export function createLumaWindow(
  width: number, height: number, frameCount: number,
  lumaPixels = new Uint8Array(width * height * frameCount),
) {
  const target = canvas(width, height);
  const context = target.getContext('2d', { willReadFrequently: true });
  if (!context) throw new MediaError('UNSUPPORTED_MEDIA', 'Canvas 2D is unavailable.');
  const frameSize = width * height;
  let offset = 0;
  return {
    context, lumaPixels,
    read(timing: FrameTiming, atOffset = offset): LumaFrame {
      const pixels = context.getImageData(0, 0, width, height).data;
      const luma = lumaPixels.subarray(atOffset, atOffset + frameSize);
      offset = atOffset + frameSize;
      for (let p = 0; p < luma.length; p++) luma[p] = Math.round(0.2126 * pixels[p * 4] + 0.7152 * pixels[p * 4 + 1] + 0.0722 * pixels[p * 4 + 2]);
      return { ...timing, width, height, luma };
    },
    close() { releaseCanvas(target); }
  };
}

export function releaseCanvas(target: OffscreenCanvas): void {
  // Drop the backing surface after the last readback instead of waiting for canvas collection.
  target.width = target.height = 0;
}

type ImageKind = 'image/png' | 'image/jpeg'

async function imageKind(blob: Blob): Promise<ImageKind | null> {
  const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer())
  const png = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length === png.length && png.every((value, index) => bytes[index] === value)) return 'image/png'
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg' : null
}

async function preflightImage(blob: Blob, kind: ImageKind): Promise<void> {
  if (kind === 'image/png') {
    const header = new DataView(await blob.slice(0, 24).arrayBuffer())
    if (header.byteLength < 24 || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) {
      throw new MediaError('DECODE_FAILED', 'PNG dimensions are unavailable.')
    }
    validateGeometry(header.getUint32(16), header.getUint32(20))
    return
  }
  const header = new DataView(await blob.slice(0, 1024 * 1024).arrayBuffer())
  const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
  let offset = 2
  while (offset + 4 <= header.byteLength && header.getUint8(offset++) === 0xff) {
    while (offset < header.byteLength && header.getUint8(offset) === 0xff) offset++
    if (offset + 3 > header.byteLength) break
    const marker = header.getUint8(offset++)
    if (marker === 0xda || marker === 0xd9) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    const length = header.getUint16(offset)
    if (length < 2 || offset + length > header.byteLength) break
    if (startOfFrame.has(marker) && length >= 8) {
      validateGeometry(header.getUint16(offset + 5), header.getUint16(offset + 3))
      return
    }
    offset += length
  }
  throw new MediaError('DECODE_FAILED', 'JPEG dimensions were not found within the header limit.')
}

async function bitmap(blob: Blob): Promise<ImageBitmap> {
  const kind = await imageKind(blob)
  if (!kind) throw new MediaError('UNSUPPORTED_MEDIA', 'Supported static image formats are JPEG and PNG.')
  await preflightImage(blob, kind)
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch { throw new MediaError('DECODE_FAILED', 'Image decoding failed.'); }
}

export function validateGeometry(width: number, height: number): void {
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0) ||
      Math.max(width, height) > 1920 || Math.min(width, height) > 1080 || width * height > MAX_PIXELS) {
    throw new MediaError('UNSUPPORTED_DIMENSIONS', 'Visible image dimensions exceed the initial 1920 by 1080 envelope.');
  }
}

export function analysisSize(width: number, height: number, options: MediaOptions): [number, number] {
  const maxWidth = options.analysisMaxWidth ?? 320;
  const maxHeight = options.analysisMaxHeight ?? 180;
  if (!Number.isInteger(maxWidth) || !Number.isInteger(maxHeight) || maxWidth < 1 || maxHeight < 1 || maxWidth > 480 || maxHeight > 270) {
    throw new MediaError('UNSUPPORTED_DIMENSIONS', 'Analysis dimensions must fit the 480 by 270 envelope.');
  }
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

async function createImages(blobs: readonly Blob[], timestampsUs: readonly number[], provenance: 'static' | 'explicit' | 'assumed-period', options: MediaOptions, signal?: AbortSignal): Promise<MediaSource> {
  if (blobs.length > 100_000) throw new MediaError('UNSUPPORTED_MEDIA', 'Sequence exceeds the 100,000-frame index limit.');
  if (blobs.length === 0) throw new MediaError('UNSUPPORTED_MEDIA', 'At least one image is required.');
  if (blobs.reduce((sum, blob) => sum + blob.size, 0) > MAX_BYTES) throw new MediaError('FILE_TOO_LARGE', 'Media exceeds the 64 MiB admission limit.');
  if (timestampsUs.length !== blobs.length) throw new MediaError('INVALID_TIMESTAMPS', 'Each image requires one timestamp.');
  validateTimestamps(timestampsUs);
  let width = 0;
  let height = 0;
  for (const blob of blobs) {
    abort(signal);
    const image = await bitmap(blob);
    try {
      validateGeometry(image.width, image.height);
      if (width && (image.width !== width || image.height !== height)) throw new MediaError('INCONSISTENT_GEOMETRY', 'Sequence images must have equal oriented dimensions.');
      width = image.width;
      height = image.height;
    } finally { image.close(); }
  }
  const [analysisWidth, analysisHeight] = analysisSize(width, height, options);
  const timeline = timestampsUs.map((ptsUs, index) => ({ index, ptsUs, durationUs: index + 1 < timestampsUs.length ? timestampsUs[index + 1] - ptsUs : 0 }));
  const metadata: MediaMetadata = Object.freeze({
    kind: provenance === 'static' ? 'image' : 'image-sequence', id: await contentId(blobs, signal),
    label: sanitizedLabel(options.label ?? 'local media'), sourceSize: { width, height }, container: provenance === 'static' ? (await imageKind(blobs[0]) ?? 'image') : 'image-sequence',
    orientation: 0, orientationSource: 'image-decoder-applied', durationUs: timestampsUs.length > 1 ? timestampsUs.at(-1)! - timestampsUs[0] : 0,
    timeline: { origin: provenance, frames: timeline }, audio: { state: 'absent' as const }
  });
  let disposed = false;
  const ensure = () => { if (disposed) throw new MediaError('DISPOSED', 'Media source was disposed.'); };
  const frame = async (index: number, requestSignal?: AbortSignal): Promise<ColorFrame> => {
    ensure(); abort(requestSignal);
    if (!Number.isInteger(index) || index < 0 || index >= blobs.length) throw new MediaError('OUT_OF_RANGE', 'Frame index is outside the source.');
    const image = await bitmap(blobs[index]);
    try {
      ensure(); abort(requestSignal);
      const source = canvas(width, height);
      try {
        const context = source.getContext('2d', { willReadFrequently: true });
        if (!context) throw new MediaError('UNSUPPORTED_MEDIA', 'Canvas 2D is unavailable.');
        context.drawImage(image, 0, 0);
        const rgba = context.getImageData(0, 0, width, height).data;
        return { index, ptsUs: timestampsUs[index], durationUs: timeline[index].durationUs, width, height, rgba, colorSpace: 'srgb' };
      } finally { releaseCanvas(source); }
    } finally { image.close(); }
  };
  return {
    metadata, frame,
    async analysisWindow(selection: WindowSelection, requestSignal?: AbortSignal) {
      ensure();
      const { startIndex, endIndex } = selection;
      if (!Number.isInteger(startIndex) || !Number.isInteger(endIndex) || startIndex < 0 || endIndex >= blobs.length || startIndex > endIndex) throw new MediaError('OUT_OF_RANGE', 'Invalid inclusive analysis window.');
      if (endIndex - startIndex + 1 > MAX_WINDOW) throw new MediaError('WINDOW_TOO_LARGE', 'Analysis windows are limited to 300 frames.');
      const [targetWidth, targetHeight] = selection.detail ? analysisSize(width, height, { analysisMaxWidth: 480, analysisMaxHeight: 270 }) : [analysisWidth, analysisHeight];
      const frames: LumaFrame[] = [];
      const window = createLumaWindow(targetWidth, targetHeight, endIndex - startIndex + 1);
      try {
        for (let i = startIndex; i <= endIndex; i++) {
          ensure(); abort(requestSignal);
          const image = await bitmap(blobs[i]);
          try {
            ensure(); abort(requestSignal);
            window.context.clearRect(0, 0, targetWidth, targetHeight);
            window.context.drawImage(image, 0, 0, targetWidth, targetHeight);
            frames.push(window.read(timeline[i]));
          } finally { image.close(); }
        }
        return { frames, lumaPixels: window.lumaPixels, sourceSize: { width, height },
          analysisSize: { width: targetWidth, height: targetHeight }, timing: provenance, selection };
      } finally { window.close(); }
    },
    async audio(requestSignal) { ensure(); abort(requestSignal); return null; },
    dispose() { disposed = true; }
  };
}

export async function openImageSequence(blobs: readonly Blob[], timing: SequenceTiming, options: MediaOptions = {}, signal?: AbortSignal): Promise<MediaSource> {
  let timestampsUs: readonly number[];
  if ('timestampsUs' in timing) timestampsUs = [...timing.timestampsUs];
  else {
    if (!Number.isSafeInteger(timing.framePeriodUs) || timing.framePeriodUs <= 0 || !Number.isSafeInteger(timing.startUs ?? 0)) throw new MediaError('INVALID_TIMESTAMPS', 'The assumed frame period must be a positive integer number of microseconds.');
    timestampsUs = blobs.map((_, index) => (timing.startUs ?? 0) + index * timing.framePeriodUs);
  }
  return createImages([...blobs], timestampsUs, 'timestampsUs' in timing ? 'explicit' : 'assumed-period', options, signal);
}

export async function openMedia(blob: Blob, options: MediaOptions = {}, signal?: AbortSignal): Promise<MediaSource> {
  abort(signal);
  if (!blob.size) throw new MediaError('UNSUPPORTED_MEDIA', 'The source is empty.');
  if (blob.size > MAX_BYTES) throw new MediaError('FILE_TOO_LARGE', 'Media exceeds the 64 MiB admission limit.');
  if (blob.type.startsWith('image/') || await imageKind(blob)) return createImages([blob], [0], 'static', options, signal);
  const { openVideo } = await import('./video');
  return openVideo(blob, options, signal);
}
