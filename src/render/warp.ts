import { MAX_ADDED_WARP_PX, type SpatialField } from '../dsp/field/index.js';
import { validBounds, type PixelBounds } from '../dsp/tracking/index.js';

interface SourceFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  timestampUs: number;
}

export interface SourceToAnalysis {
  /** Linear mapping between pixel centers: analysis = (source * scale) + offset. */
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

export interface WarpedFrame extends SourceFrame {
  requestedGain: number;
  effectiveGain: number;
  supportedMask: Uint8Array;
  supportedCoverage: number;
  maxAddedDisplacementPx: number;
  frequencyInterpretation: SpatialField['frequencyInterpretation'] | null;
  reason: 'NO_MEASURED_FIELD' | 'OUTSIDE_MEASURED_WINDOW' | 'NO_SUPPORTED_AMPLIFICATION' | null;
}

/** Borrowed export buffers. Consume the frame before calling the warp again. */
export class ExportWarpWorkspace {
  readonly supportedMask: Uint8Array
  #rgba: Uint8ClampedArray | undefined

  constructor(readonly width: number, readonly height: number) {
    if (![width, height].every(size => Number.isSafeInteger(size) && size > 0)) {
      throw new RangeError('Invalid export workspace geometry')
    }
    this.supportedMask = new Uint8Array(width * height)
  }

  copyRGBA(source: Uint8ClampedArray): Uint8ClampedArray {
    const rgba = this.#rgba ??= new Uint8ClampedArray(this.width * this.height * 4)
    rgba.set(source)
    return rgba
  }
}

function findFrame(timestampsUs: Float64Array, targetUs: number): number {
  let lower = 0;
  let upper = timestampsUs.length;
  while (lower < upper) {
    const mid = (lower + upper) >>> 1;
    if (timestampsUs[mid] < targetUs) lower = mid + 1;
    else upper = mid;
  }
  return timestampsUs[lower] === targetUs ? lower : -1;
}

function maskContains(field: SpatialField, x: number, y: number, support?: PixelBounds): boolean {
  const { width, height, renderMask, validMask } = field;
  const x0 = Math.floor(x);
  const x1 = Math.ceil(x);
  const y0 = Math.floor(y);
  const y1 = Math.ceil(y);
  if (x0 < 0 || x1 >= width || y0 < 0 || y1 >= height ||
      (support && (x0 < support.x || x1 >= support.x + support.width ||
        y0 < support.y || y1 >= support.y + support.height))) return false;
  const a = y0 * width + x0;
  const b = y0 * width + x1;
  const c = y1 * width + x0;
  const d = y1 * width + x1;
  return Boolean(validMask[a] && validMask[b] && validMask[c] && validMask[d] &&
    renderMask[a] && renderMask[b] && renderMask[c] && renderMask[d]);
}

function bilinear(a: number, b: number, c: number, d: number, tx: number, ty: number): number {
  const top = a + tx * (b - a);
  return top + ty * (c + tx * (d - c) - top);
}

function weightedComponent(
  real: Float32Array, imag: Float32Array, a: number, b: number, c: number, d: number,
  x: number, y: number, cos: number, sin: number,
): number {
  return cos * bilinear(real[a], real[b], real[c], real[d], x, y) -
    sin * bilinear(imag[a], imag[b], imag[c], imag[d], x, y);
}

function bilinearPixel(
  source: Uint8ClampedArray, result: Uint8ClampedArray, outputIndex: number, width: number, x: number, y: number,
): void {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.ceil(x);
  const y1 = Math.ceil(y);
  const a = 4 * (y0 * width + x0);
  const b = 4 * (y0 * width + x1);
  const c = 4 * (y1 * width + x0);
  const d = 4 * (y1 * width + x1);
  const tx = x - x0;
  const ty = y - y0;
  const alpha = bilinear(source[a + 3], source[b + 3], source[c + 3], source[d + 3], tx, ty);
  result[outputIndex + 3] = alpha;
  for (let channel = 0; channel < 3; channel++) {
    result[outputIndex + channel] = alpha ? bilinear(
      source[a + channel] * source[a + 3],
      source[b + channel] * source[b + 3],
      source[c + channel] * source[c + 3],
      source[d + channel] * source[d + 3], tx, ty,
    ) / alpha : 0;
  }
}

/** First-order inverse warp sampled only at actual analyzed presentation timestamps. */
export function warpFrame(
  frame: SourceFrame, field: SpatialField | null, requestedGain: number, transform?: SourceToAnalysis,
  support?: PixelBounds, signal?: AbortSignal, workspace?: ExportWarpWorkspace,
): WarpedFrame {
  if (!Number.isFinite(requestedGain) || requestedGain < 1) throw new RangeError('Gain must be finite and at least one');
  const { width, height, timestampUs } = frame;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      frame.rgba.length !== 4 * width * height || !Number.isSafeInteger(timestampUs)) {
    throw new RangeError('Invalid RGBA frame or presentation timestamp');
  }
  signal?.throwIfAborted();
  if (workspace && (workspace.width !== width || workspace.height !== height)) {
    throw new RangeError('Export workspace geometry differs from frame');
  }
  const supportedMask = workspace?.supportedMask ?? new Uint8Array(width * height);
  if (workspace) supportedMask.fill(0);
  const base = {
    ...frame, requestedGain, rgba: workspace ? frame.rgba : frame.rgba.slice(), supportedMask, effectiveGain: 1, supportedCoverage: 0, maxAddedDisplacementPx: 0,
    frequencyInterpretation: field?.frequencyInterpretation ?? null,
  };
  if (!field) return { ...base, reason: 'NO_MEASURED_FIELD' };
  const index = findFrame(field.timestampsUs, timestampUs);
  if (index < 0) return { ...base, reason: 'OUTSIDE_MEASURED_WINDOW' };
  if (!field.supportedCoverage) return { ...base, reason: 'NO_SUPPORTED_AMPLIFICATION' };

  const scaleX = transform?.scaleX ?? field.width / width;
  const scaleY = transform?.scaleY ?? field.height / height;
  const offsetX = transform?.offsetX ?? (scaleX - 1) / 2;
  const offsetY = transform?.offsetY ?? (scaleY - 1) / 2;
  if (![scaleX, scaleY, offsetX, offsetY].every(Number.isFinite) || scaleX <= 0 || scaleY <= 0) {
    throw new RangeError('Invalid oriented source-to-analysis transform');
  }
  if (support && !validBounds(support, field.width, field.height)) {
    throw new RangeError('Selected reveal support falls outside the analysis frame');
  }
  if (field.maximumSupportedAmplitudePx <= 0 || !Number.isFinite(field.maximumSupportedAmplitudePx)) {
    return { ...base, reason: 'NO_SUPPORTED_AMPLIFICATION' };
  }

  const gainMinusOne = Math.min(requestedGain - 1, field.maxSafeMagnificationGain - 1);
  if (workspace && gainMinusOne !== 0) base.rgba = workspace.copyRGBA(frame.rgba);
  const rgba = base.rgba;
  const radians = 2 * Math.PI * 1e-6 * field.frequencyHz * (timestampUs - field.referenceTimeUs);
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const shakeX = field.stabilizationDxPx?.[index] ?? 0;
  const shakeY = field.stabilizationDyPx?.[index] ?? 0;
  let supported = 0;
  let maxAddedDisplacementPx = 0;
  for (let y = 0; y < height; y++) {
    signal?.throwIfAborted();
    const ay = y * scaleY + offsetY - shakeY;
    const ay0 = Math.floor(ay);
    const ay1 = Math.ceil(ay);
    const ry = ay - ay0;
    for (let x = 0; x < width; x++) {
      const ax = x * scaleX + offsetX - shakeX;
      if (!maskContains(field, ax, ay, support)) continue;
      const outputIndex = y * width + x;
      if (gainMinusOne === 0) {
        supportedMask[outputIndex] = 1;
        supported++;
        continue;
      }
      const ax0 = Math.floor(ax);
      const ax1 = Math.ceil(ax);
      const rx = ax - ax0;
      const a = ay0 * field.width + ax0;
      const b = ay0 * field.width + ax1;
      const c = ay1 * field.width + ax0;
      const d = ay1 * field.width + ax1;
      let dx = gainMinusOne * weightedComponent(field.uxRealPx, field.uxImagPx, a, b, c, d, rx, ry, cos, sin);
      let dy = gainMinusOne * weightedComponent(field.uyRealPx, field.uyImagPx, a, b, c, d, rx, ry, cos, sin);
      const amount = Math.hypot(dx, dy);
      if (!Number.isFinite(amount)) continue;
      if (amount > MAX_ADDED_WARP_PX) {
        dx *= MAX_ADDED_WARP_PX / amount;
        dy *= MAX_ADDED_WARP_PX / amount;
      }
      const sx = x - dx / scaleX;
      const sy = y - dy / scaleY;
      if (sx < 0 || sx > width - 1 || sy < 0 || sy > height - 1 ||
          !maskContains(field, ax - dx, ay - dy, support)) continue;
      maxAddedDisplacementPx = Math.max(maxAddedDisplacementPx, Math.min(amount, MAX_ADDED_WARP_PX));
      supportedMask[outputIndex] = 1;
      supported++;
      if (amount > 0) bilinearPixel(frame.rgba, rgba, 4 * outputIndex, width, sx, sy);
    }
  }
  return {
    ...base, effectiveGain: supported ? 1 + gainMinusOne : 1,
    supportedCoverage: supported / (width * height), maxAddedDisplacementPx,
    reason: supported ? null : 'NO_SUPPORTED_AMPLIFICATION',
  };
}
