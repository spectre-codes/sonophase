/** Half-open integer rectangle in oriented analysis-pixel coordinates. */
export interface PixelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Frame-major contiguous luma, with timestamps in source presentation coordinates. */
export interface OpticalBatch {
  width: number;
  height: number;
  lumaPixels: Uint8Array;
  timestampsUs: Float64Array;
}

export type TrackingMode = '2D_FULL' | '1D_APERTURE_NORMAL' | 'INVALID';
export type TrackingFailure =
  | 'LOW_TEXTURE_CONTRAST'
  | 'PATCH_OUTSIDE_BOUNDS'
  | 'DISPLACEMENT_OUT_OF_RANGE'
  | 'UNSTABLE_CONTRAST'
  | 'HIGH_IMAGE_RESIDUAL';

export interface TrackTrace {
  timestampsUs: Float64Array;
  dxPx: Float64Array;
  dyPx: Float64Array;
  valid: Uint8Array;
  reasons: Array<TrackingFailure | null>;
  trackingMode: TrackingMode;
  principalAxisUnit: [number, number] | null;
  conditionRatio: number;
  meanImageResidualLuma: number | null;
  usableFrames: number;
}

interface Image {
  pixels: Uint8Array | Float32Array;
  width: number;
  height: number;
}

interface Template {
  bounds: PixelBounds;
  values: Float64Array;
  gx: Float64Array;
  gy: Float64Array;
  energy: number;
  contrast: number;
  xx: number;
  xy: number;
  yy: number;
  strong: number;
  conditionRatio: number;
  mode: Exclude<TrackingMode, 'INVALID'>;
  axis: [number, number];
}

interface Match {
  dx: number;
  dy: number;
  residual: number;
}

const MIN_GRADIENT_VARIANCE = 1.25 ** 2;

export function validOpticalBatch(batch: OpticalBatch): boolean {
  const { width, height, lumaPixels, timestampsUs } = batch;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      lumaPixels.length !== width * height * timestampsUs.length || !timestampsUs.length) return false;
  return timestampsUs.every((value, index) =>
    Number.isSafeInteger(value) && value >= 0 && (index === 0 || value > timestampsUs[index - 1]));
}

export function validBounds(bounds: PixelBounds, width: number, height: number, margin = 0, minimum = 1): boolean {
  const { x, y, width: w, height: h } = bounds;
  return [x, y, w, h].every(Number.isSafeInteger) &&
    w >= minimum && h >= minimum && x >= margin && y >= margin &&
    x + w <= width - margin && y + h <= height - margin;
}

function downsample(image: Image, workspace?: Float32Array): Image {
  const { width, height, pixels } = image;
  const reducedWidth = Math.ceil(width / 2);
  const reducedHeight = Math.ceil(height / 2);
  const reduced = workspace ?? new Float32Array(reducedWidth * reducedHeight);
  for (let r = 0; r < height; r += 2) {
    const top = Math.max(r - 1, 0) * width;
    const middle = r * width;
    const bottom = Math.min(r + 1, height - 1) * width;
    for (let c = 0; c < width; c += 2) {
      const left = Math.max(c - 1, 0);
      const right = Math.min(c + 1, width - 1);
      reduced[(r >> 1) * reducedWidth + (c >> 1)] =
        (pixels[top + left] + 2 * pixels[top + c] + pixels[top + right] +
         2 * (pixels[middle + left] + 2 * pixels[middle + c] + pixels[middle + right]) +
         pixels[bottom + left] + 2 * pixels[bottom + c] + pixels[bottom + right]) / 16;
    }
  }
  return { pixels: reduced, width: reducedWidth, height: reducedHeight };
}

function prepare(image: Image, bounds: PixelBounds): Template | TrackingFailure {
  if (!validBounds(bounds, image.width, image.height, 2, 4)) return 'PATCH_OUTSIDE_BOUNDS';
  const count = bounds.width * bounds.height;
  const values = new Float64Array(count);
  const gx = new Float64Array(count);
  const gy = new Float64Array(count);
  const { pixels, width } = image;
  let mean = 0;
  let meanX = 0;
  let meanY = 0;
  let k = 0;
  for (let y = bounds.y; y < bounds.y + bounds.height; y++) {
    for (let x = bounds.x; x < bounds.x + bounds.width; x++, k++) {
      const p = y * width + x;
      values[k] = pixels[p];
      gx[k] = (pixels[p - 2] - 8 * pixels[p - 1] + 8 * pixels[p + 1] - pixels[p + 2]) / 12;
      gy[k] = (pixels[p - 2 * width] - 8 * pixels[p - width] + 8 * pixels[p + width] - pixels[p + 2 * width]) / 12;
      mean += values[k] / count;
      meanX += gx[k] / count;
      meanY += gy[k] / count;
    }
  }
  let energy = 0;
  let gainX = 0;
  let gainY = 0;
  for (let i = 0; i < count; i++) {
    values[i] -= mean;
    gx[i] -= meanX;
    gy[i] -= meanY;
    energy += values[i] ** 2;
    gainX += gx[i] * values[i];
    gainY += gy[i] * values[i];
  }
  const contrast = Math.sqrt(energy / count);
  if (contrast < 4) return 'LOW_TEXTURE_CONTRAST';
  gainX /= energy;
  gainY /= energy;
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (let i = 0; i < count; i++) {
    gx[i] -= gainX * values[i];
    gy[i] -= gainY * values[i];
    xx += gx[i] ** 2;
    xy += gx[i] * gy[i];
    yy += gy[i] ** 2;
  }
  const discriminant = Math.hypot(xx - yy, 2 * xy);
  const strong = (xx + yy + discriminant) / 2;
  const weak = Math.max(0, (xx + yy - discriminant) / 2);
  if (strong / count < MIN_GRADIENT_VARIANCE) return 'LOW_TEXTURE_CONTRAST';
  const conditionRatio = weak / strong;
  if (conditionRatio >= 0.04 && weak / count < MIN_GRADIENT_VARIANCE) return 'LOW_TEXTURE_CONTRAST';
  const mode = conditionRatio < 0.04 ? '1D_APERTURE_NORMAL' : '2D_FULL';
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  return {
    bounds, values, gx, gy, energy, contrast, xx, xy, yy, strong, conditionRatio, mode,
    axis: [Math.cos(angle), Math.sin(angle)],
  };
}

function fit(
  template: Template, image: Image, initialX: number, initialY: number, maxDisplacement: number, samples: Float64Array,
): Match | TrackingFailure {
  const { bounds, values, energy, gx, gy, xx, xy, yy, strong, mode, axis } = template;
  const { pixels, width, height } = image;
  const det = xx * yy - xy ** 2;
  let dx = initialX;
  let dy = initialY;
  if (mode === '1D_APERTURE_NORMAL') {
    const normal = dx * axis[0] + dy * axis[1];
    dx = normal * axis[0];
    dy = normal * axis[1];
  }
  for (let iteration = 0; iteration <= 12; iteration++) {
    const left = bounds.x + dx;
    const top = bounds.y + dy;
    if (left < 0 || top < 0 || left + bounds.width > width || top + bounds.height > height ||
        Math.hypot(dx, dy) > maxDisplacement) return 'DISPLACEMENT_OUT_OF_RANGE';
    const x0 = Math.floor(left);
    const y0 = Math.floor(top);
    const fractionX = left - x0;
    const fractionY = top - y0;
    const rightOffset = fractionX ? 1 : 0;
    const bottomOffset = fractionY ? width : 0;
    let index = 0;
    let mean = 0;
    for (let row = 0; row < bounds.height; row++) {
      let p = (y0 + row) * width + x0;
      for (let column = 0; column < bounds.width; column++, p++, index++) {
        const a = pixels[p] + fractionX * (pixels[p + rightOffset] - pixels[p]);
        const b = pixels[p + bottomOffset] +
          fractionX * (pixels[p + bottomOffset + rightOffset] - pixels[p + bottomOffset]);
        const value = a + fractionY * (b - a);
        samples[index] = value;
        mean += value;
      }
    }
    mean /= values.length;
    let variance = 0;
    let cross = 0;
    for (let i = 0; i < samples.length; i++) {
      samples[i] -= mean;
      variance += samples[i] ** 2;
      cross += samples[i] * values[i];
    }
    const contrastRatio = Math.sqrt(variance / energy);
    const fittedGain = cross / energy;
    if (contrastRatio < 0.35 || contrastRatio > 2.8) return 'UNSTABLE_CONTRAST';

    if (iteration === 12) return validateFit(template, samples, fittedGain, dx, dy);
    const fitScale = Math.abs(fittedGain) >= 0.35 ? fittedGain : contrastRatio;
    let bx = 0;
    let by = 0;
    for (let i = 0; i < samples.length; i++) {
      const error = samples[i] / fitScale - values[i];
      bx += gx[i] * error;
      by += gy[i] * error;
    }
    let stepX: number;
    let stepY: number;
    if (mode === '1D_APERTURE_NORMAL') {
      const step = (axis[0] * bx + axis[1] * by) / strong;
      stepX = step * axis[0];
      stepY = step * axis[1];
    } else {
      stepX = (yy * bx - xy * by) / det;
      stepY = (xx * by - xy * bx) / det;
    }
    if (Math.hypot(stepX, stepY) < 1e-4) return validateFit(template, samples, fittedGain, dx, dy);
    dx -= stepX;
    dy -= stepY;
  }
  return 'HIGH_IMAGE_RESIDUAL';
}

function validateFit(
  template: Template, centeredSamples: Float64Array, gain: number, dx: number, dy: number,
): Match | TrackingFailure {
  if (!Number.isFinite(gain) || gain < 0.4 || gain > 2.5) return 'UNSTABLE_CONTRAST';
  let squared = 0;
  for (let i = 0; i < centeredSamples.length; i++) squared += (centeredSamples[i] / gain - template.values[i]) ** 2;
  const residual = Math.sqrt(squared / centeredSamples.length);
  if (residual > Math.max(3.5, 0.25 * template.contrast)) return 'HIGH_IMAGE_RESIDUAL';
  return { dx, dy, residual };
}

/** Source orientation is already applied. Positive components point right and down. */
export function trackRegion(batch: OpticalBatch, bounds: PixelBounds, signal?: AbortSignal): TrackTrace {
  signal?.throwIfAborted();
  if (!validOpticalBatch(batch)) throw new RangeError('Invalid optical frame geometry or presentation timestamps');
  const { width, height, lumaPixels, timestampsUs } = batch;
  const frameSize = width * height;
  const count = timestampsUs.length;
  const trace: TrackTrace = {
    timestampsUs,
    dxPx: new Float64Array(count).fill(NaN),
    dyPx: new Float64Array(count).fill(NaN),
    valid: new Uint8Array(count),
    reasons: Array<TrackingFailure | null>(count).fill(null),
    trackingMode: 'INVALID', principalAxisUnit: null, conditionRatio: 0,
    meanImageResidualLuma: null, usableFrames: 0,
  };
  const reference = { width, height, pixels: lumaPixels.subarray(0, frameSize) };
  const fine = prepare(reference, bounds);
  if (typeof fine === 'string') {
    trace.reasons.fill(fine);
    return trace;
  }
  let coarse: Template | TrackingFailure = 'PATCH_OUTSIDE_BOUNDS';
  let reducedPixels: Float32Array | undefined;
  if (bounds.width >= 16 && bounds.height >= 16) {
    const reduced = downsample(reference);
    reducedPixels = reduced.pixels as Float32Array;
    const x = Math.max(2, Math.floor(bounds.x / 2));
    const y = Math.max(2, Math.floor(bounds.y / 2));
    coarse = prepare(reduced, {
      x, y,
      width: Math.min(reduced.width - 2, Math.floor((bounds.x + bounds.width) / 2)) - x,
      height: Math.min(reduced.height - 2, Math.floor((bounds.y + bounds.height) / 2)) - y,
    });
  }
  trace.trackingMode = fine.mode;
  trace.principalAxisUnit = fine.axis;
  trace.conditionRatio = fine.conditionRatio;
  trace.dxPx[0] = 0;
  trace.dyPx[0] = 0;
  trace.valid[0] = 1;
  trace.usableFrames = 1;
  const fineSamples = new Float64Array(fine.values.length);
  const coarseSamples = typeof coarse === 'string' ? null : new Float64Array(coarse.values.length);
  let lastX = 0;
  let lastY = 0;
  let squaredResidual = 0;
  for (let frame = 1; frame < count; frame++) {
    signal?.throwIfAborted();
    const image = { width, height, pixels: lumaPixels.subarray(frame * frameSize, (frame + 1) * frameSize) };
    let initialX = lastX;
    let initialY = lastY;
    if (typeof coarse !== 'string' && coarseSamples) {
      const coarseMatch = fit(coarse, downsample(image, reducedPixels), lastX / 2, lastY / 2, 4, coarseSamples);
      if (typeof coarseMatch !== 'string') {
        initialX = 2 * coarseMatch.dx;
        initialY = 2 * coarseMatch.dy;
      }
    }
    let match = fit(fine, image, initialX, initialY, 8, fineSamples);
    if (typeof match === 'string' && (initialX || initialY)) match = fit(fine, image, 0, 0, 8, fineSamples);
    if (typeof match === 'string') {
      trace.reasons[frame] = match;
      continue;
    }
    trace.dxPx[frame] = lastX = match.dx;
    trace.dyPx[frame] = lastY = match.dy;
    trace.valid[frame] = 1;
    trace.usableFrames++;
    squaredResidual += match.residual ** 2;
  }
  trace.meanImageResidualLuma = Math.sqrt(squaredResidual / trace.usableFrames);
  return trace;
}
