import type { VideoSample } from 'mediabunny';

export type DihedralRotation = 0 | 90 | 180 | 270;

export interface CodedFrameLayout {
  readonly width: number;
  readonly height: number;
  readonly rotation: DihedralRotation;
  readonly flipped: boolean;
}

function lumaOf(r: number, g: number, b: number): number {
  return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
}

function unmapBox(
  dx: number, dy: number, targetWidth: number, targetHeight: number, layout: CodedFrameLayout,
): [number, number, number, number] {
  const { width: sw, height: sh, rotation, flipped } = layout;
  const x0 = dx / targetWidth;
  const x1 = (dx + 1) / targetWidth;
  const y0 = dy / targetHeight;
  const y1 = (dy + 1) / targetHeight;
  const ux0 = flipped ? 1 - x1 : x0;
  const ux1 = flipped ? 1 - x0 : x1;
  const uy0 = y0;
  const uy1 = y1;
  if (rotation === 0) return [ux0 * sw, ux1 * sw, uy0 * sh, uy1 * sh];
  if (rotation === 90) return [uy0 * sw, uy1 * sw, (1 - ux1) * sh, (1 - ux0) * sh];
  if (rotation === 180) return [(1 - ux1) * sw, (1 - ux0) * sw, (1 - uy1) * sh, (1 - uy0) * sh];
  return [(1 - uy1) * sw, (1 - uy0) * sw, ux0 * sh, ux1 * sh];
}

function sampleAreaRgba(
  coded: Uint8ClampedArray, sw: number, sh: number,
  cx0: number, cx1: number, cy0: number, cy1: number,
): [number, number, number, number] {
  const ix0 = Math.max(0, Math.floor(cx0));
  const ix1 = Math.min(sw, Math.ceil(cx1));
  const iy0 = Math.max(0, Math.floor(cy0));
  const iy1 = Math.min(sh, Math.ceil(cy1));
  let r = 0, g = 0, b = 0, a = 0, area = 0;
  for (let sy = iy0; sy < iy1; sy++) {
    const wy = Math.min(cy1, sy + 1) - Math.max(cy0, sy);
    if (!(wy > 0)) continue;
    const row = sy * sw;
    for (let sx = ix0; sx < ix1; sx++) {
      const wx = Math.min(cx1, sx + 1) - Math.max(cx0, sx);
      if (!(wx > 0)) continue;
      const w = wx * wy;
      const i = (row + sx) * 4;
      r += coded[i] * w;
      g += coded[i + 1] * w;
      b += coded[i + 2] * w;
      a += coded[i + 3] * w;
      area += w;
    }
  }
  const inv = area > 0 ? 1 / area : 0;
  return [r * inv, g * inv, b * inv, a * inv];
}

function sampleBilinearRgba(
  coded: Uint8ClampedArray, sw: number, sh: number, cx: number, cy: number,
): [number, number, number, number] {
  const x = Math.max(0, Math.min(sw - 1, cx));
  const y = Math.max(0, Math.min(sh - 1, cy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(sw - 1, x0 + 1);
  const y1 = Math.min(sh - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const i00 = (y0 * sw + x0) * 4;
  const i10 = (y0 * sw + x1) * 4;
  const i01 = (y1 * sw + x0) * 4;
  const i11 = (y1 * sw + x1) * 4;
  return [
    coded[i00] * w00 + coded[i10] * w10 + coded[i01] * w01 + coded[i11] * w11,
    coded[i00 + 1] * w00 + coded[i10 + 1] * w10 + coded[i01 + 1] * w01 + coded[i11 + 1] * w11,
    coded[i00 + 2] * w00 + coded[i10 + 2] * w10 + coded[i01 + 2] * w01 + coded[i11 + 2] * w11,
    coded[i00 + 3] * w00 + coded[i10 + 3] * w10 + coded[i01 + 3] * w01 + coded[i11 + 3] * w11,
  ];
}

/** Orients and scales coded sRGB RGBA pixels without allocating OffscreenCanvas surfaces. */
export function orientRgba(
  coded: Uint8ClampedArray,
  layout: CodedFrameLayout,
  targetWidth: number,
  targetHeight: number,
  out?: Uint8ClampedArray,
): Uint8ClampedArray {
  const { width: sw, height: sh, rotation, flipped } = layout;
  const bytes = targetWidth * targetHeight * 4;
  if (rotation === 0 && !flipped && sw === targetWidth && sh === targetHeight) {
    if (out) {
      out.set(coded.subarray(0, bytes));
      return out;
    }
    return coded.slice(0, bytes);
  }
  const dst = out ?? new Uint8ClampedArray(bytes);
  const exact = rotation % 180 === 0
    ? sw === targetWidth && sh === targetHeight
    : sw === targetHeight && sh === targetWidth;
  if (exact) {
    for (let dy = 0; dy < targetHeight; dy++) {
      const rowOffset = dy * targetWidth;
      for (let dx = 0; dx < targetWidth; dx++) {
        const fx = flipped ? targetWidth - 1 - dx : dx;
        let sx: number;
        let sy: number;
        if (rotation === 0) { sx = fx; sy = dy; }
        else if (rotation === 90) { sx = dy; sy = sh - 1 - fx; }
        else if (rotation === 180) { sx = sw - 1 - fx; sy = sh - 1 - dy; }
        else { sx = sw - 1 - dy; sy = fx; }
        const s = (sy * sw + sx) * 4;
        const d = (rowOffset + dx) * 4;
        dst[d] = coded[s];
        dst[d + 1] = coded[s + 1];
        dst[d + 2] = coded[s + 2];
        dst[d + 3] = coded[s + 3];
      }
    }
    return dst;
  }
  const downscale = (rotation % 180 === 0 ? sw >= targetWidth && sh >= targetHeight : sw >= targetHeight && sh >= targetWidth);
  for (let dy = 0; dy < targetHeight; dy++) {
    const rowOffset = dy * targetWidth;
    for (let dx = 0; dx < targetWidth; dx++) {
      const [cx0, cx1, cy0, cy1] = unmapBox(dx, dy, targetWidth, targetHeight, layout);
      const [r, g, b, a] = downscale
        ? sampleAreaRgba(coded, sw, sh, cx0, cx1, cy0, cy1)
        : sampleBilinearRgba(coded, sw, sh, (cx0 + cx1) * 0.5 - 0.5, (cy0 + cy1) * 0.5 - 0.5);
      const d = (rowOffset + dx) * 4;
      dst[d] = Math.round(r);
      dst[d + 1] = Math.round(g);
      dst[d + 2] = Math.round(b);
      dst[d + 3] = Math.round(a);
    }
  }
  return dst;
}

/** Converts coded sRGB RGBA pixels directly into oriented Rec.709 analysis luma. */
export function codedRgbaToLuma(
  coded: Uint8ClampedArray,
  layout: CodedFrameLayout,
  targetWidth: number,
  targetHeight: number,
  outLuma: Uint8Array,
): void {
  const { width: sw, height: sh, rotation, flipped } = layout;
  if (rotation === 0 && !flipped && sw === targetWidth && sh === targetHeight) {
    const count = targetWidth * targetHeight;
    for (let p = 0; p < count; p++) {
      const i = p * 4;
      outLuma[p] = lumaOf(coded[i], coded[i + 1], coded[i + 2]);
    }
    return;
  }
  const exact = rotation % 180 === 0
    ? sw === targetWidth && sh === targetHeight
    : sw === targetHeight && sh === targetWidth;
  if (exact) {
    for (let dy = 0; dy < targetHeight; dy++) {
      const rowOffset = dy * targetWidth;
      for (let dx = 0; dx < targetWidth; dx++) {
        const fx = flipped ? targetWidth - 1 - dx : dx;
        let sx: number;
        let sy: number;
        if (rotation === 0) { sx = fx; sy = dy; }
        else if (rotation === 90) { sx = dy; sy = sh - 1 - fx; }
        else if (rotation === 180) { sx = sw - 1 - fx; sy = sh - 1 - dy; }
        else { sx = sw - 1 - dy; sy = fx; }
        const s = (sy * sw + sx) * 4;
        outLuma[rowOffset + dx] = lumaOf(coded[s], coded[s + 1], coded[s + 2]);
      }
    }
    return;
  }
  if (rotation === 0 && !flipped && sw >= targetWidth && sh >= targetHeight &&
      sw % targetWidth === 0 && sh % targetHeight === 0) {
    const fx = sw / targetWidth;
    const fy = sh / targetHeight;
    const inv = 1 / (fx * fy);
    for (let dy = 0; dy < targetHeight; dy++) {
      const sy0 = dy * fy;
      const outRow = dy * targetWidth;
      for (let dx = 0; dx < targetWidth; dx++) {
        const sx0 = dx * fx;
        let sum = 0;
        for (let oy = 0; oy < fy; oy++) {
          let i = ((sy0 + oy) * sw + sx0) * 4;
          for (let ox = 0; ox < fx; ox++, i += 4) {
            sum += 0.2126 * coded[i] + 0.7152 * coded[i + 1] + 0.0722 * coded[i + 2];
          }
        }
        outLuma[outRow + dx] = Math.round(sum * inv);
      }
    }
    return;
  }
  const downscale = (rotation % 180 === 0 ? sw >= targetWidth && sh >= targetHeight : sw >= targetHeight && sh >= targetWidth);
  for (let dy = 0; dy < targetHeight; dy++) {
    const outRow = dy * targetWidth;
    for (let dx = 0; dx < targetWidth; dx++) {
      const [cx0, cx1, cy0, cy1] = unmapBox(dx, dy, targetWidth, targetHeight, layout);
      const [r, g, b] = downscale
        ? sampleAreaRgba(coded, sw, sh, cx0, cx1, cy0, cy1)
        : sampleBilinearRgba(coded, sw, sh, (cx0 + cx1) * 0.5 - 0.5, (cy0 + cy1) * 0.5 - 0.5);
      outLuma[outRow + dx] = lumaOf(r, g, b);
    }
  }
}

/**
 * Copies visible coded pixels directly via WebCodecs VideoFrame.copyTo into a reusable RGBA buffer.
 * Avoiding Canvas2D.drawImage(VideoFrame) prevents Chromium's discardable cc/image_memory cache from retaining hundreds of MiB.
 */
export async function copyVideoSampleRgba(
  sample: VideoSample,
  scratch?: Uint8ClampedArray,
): Promise<{ coded: Uint8ClampedArray; width: number; height: number } | null> {
  const { left, top, width, height } = sample.visibleRect;
  const bytes = width * height * 4;
  if (!(bytes > 0)) return null;
  const rect = { x: left, y: top, width, height };
  const options = { format: 'RGBA' as const, rect, colorSpace: 'srgb' as const };
  try {
    if (sample.allocationSize(options) !== bytes) return null;
    const coded = scratch && scratch.length >= bytes ? scratch.subarray(0, bytes) : new Uint8ClampedArray(bytes);
    await sample.copyTo(coded, options);
    return { coded, width, height };
  } catch {
    return null;
  }
}
