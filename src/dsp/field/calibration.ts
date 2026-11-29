import { validBounds, type PixelBounds } from '../tracking/index.js';

type ReadoutAxis = '+y' | '-y' | '+x' | '-x';

export interface RollingShutterOptions {
  rollingShutterMode: 'RS_NONE_BOUND_ONLY' | 'RS_SUPPLIED_PARAMETER' | 'RS_CALIBRATED_SINGLE_PHASE_STRIP';
  readoutDurationMs?: number | null;
  readoutStdMs?: number | null;
  readoutAxis?: ReadoutAxis | null;
  sensorCropSpanFraction?: number | null;
  maxAssumedReadoutMs?: number;
  stripPatchBounds?: PixelBounds | null;
}

export interface RollingShutterResult {
  mode: RollingShutterOptions['rollingShutterMode'];
  applied: boolean;
  readoutDurationMs: number | null;
  readoutStdMs: number | null;
  axis: 'x' | 'y';
  sensorCropSpanFraction: number;
  fullFrameBoundDeg: number | null;
  fitR2: number | null;
  reason: 'INSUFFICIENT_SPAN_FOR_RS_FIT' | 'RS_CALIBRATION_AMBIGUOUS_OR_NONLINEAR' | 'INVALID_READOUT_PARAMETER' | null;
}

interface Projection {
  width: number;
  height: number;
  projectedAmpPx: Float32Array;
  projectedPhaseRad: Float32Array;
  amplitudeSigmaPx: Float32Array;
  validMask: Uint8Array;
  uxRealPx: Float32Array;
  uxImagPx: Float32Array;
  uyRealPx: Float32Array;
  uyImagPx: Float32Array;
}

function wrapRadians(value: number): number {
  return Math.atan2(Math.sin(value), Math.cos(value));
}

function fitStrip(
  field: Projection, strip: PixelBounds, axis: 'x' | 'y', frequencyHz: number, crop: number,
): { durationMs: number; stdMs: number; r2: number } | null {
  const alongX = axis === 'x';
  const positions: number[] = [];
  const phases: number[] = [];
  const start = alongX ? strip.x : strip.y;
  const end = start + (alongX ? strip.width : strip.height);
  const transverseStart = alongX ? strip.y : strip.x;
  const transverseEnd = transverseStart + (alongX ? strip.height : strip.width);
  // One common, signed projection across the strip avoids local principal-axis sign changes.
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (let y = strip.y; y < strip.y + strip.height; y++) {
    for (let x = strip.x; x < strip.x + strip.width; x++) {
      const i = y * field.width + x;
      if (!field.validMask[i]) continue;
      xx += field.uxRealPx[i] ** 2 + field.uxImagPx[i] ** 2;
      xy += field.uxRealPx[i] * field.uyRealPx[i] + field.uxImagPx[i] * field.uyImagPx[i];
      yy += field.uyRealPx[i] ** 2 + field.uyImagPx[i] ** 2;
    }
  }
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let previous = 0;
  let previousPosition = -1;
  for (let along = start; along < end; along++) {
    let real = 0;
    let imag = 0;
    let amplitude = 0;
    let usable = 0;
    for (let across = transverseStart; across < transverseEnd; across++) {
      const i = alongX ? across * field.width + along : along * field.width + across;
      if (!field.validMask[i]) continue;
      const r = dx * field.uxRealPx[i] + dy * field.uyRealPx[i];
      const q = dx * field.uxImagPx[i] + dy * field.uyImagPx[i];
      const amp = Math.hypot(r, q);
      if (amp <= Math.max(0.015, 3 * field.amplitudeSigmaPx[i])) continue;
      real += r;
      imag += q;
      amplitude += amp;
      usable++;
    }
    if (usable < Math.max(1, Math.ceil((transverseEnd - transverseStart) * 0.5)) ||
        Math.hypot(real, imag) < 0.8 * amplitude) continue;
    if (previousPosition >= 0 && along - previousPosition > 2) return null;
    let phase = Math.atan2(imag, real);
    if (phases.length) {
      const step = wrapRadians(phase - previous);
      if (Math.abs(step) > Math.PI / 2) return null;
      phase = previous + step;
    }
    previous = phase;
    previousPosition = along;
    positions.push(along);
    phases.push(phase);
  }
  const n = positions.length;
  if (n < 20 || n < 0.8 * (end - start) || positions[n - 1] - positions[0] < 19) return null;
  const meanX = positions.reduce((a, b) => a + b, 0) / n;
  const meanY = phases.reduce((a, b) => a + b, 0) / n;
  let xxFit = 0;
  let xyFit = 0;
  let yyFit = 0;
  for (let i = 0; i < n; i++) {
    const x = positions[i] - meanX;
    const y = phases[i] - meanY;
    xxFit += x * x;
    xyFit += x * y;
    yyFit += y * y;
  }
  const slope = xyFit / xxFit;
  const residualSum = Math.max(0, yyFit - slope * xyFit);
  const r2 = yyFit > 1e-12 ? 1 - residualSum / yyFit : 0;
  const pixels = alongX ? field.width : field.height;
  const conversion = 1_000 * (pixels - 1) / (2 * Math.PI * frequencyHz * crop);
  const durationMs = slope * conversion;
  if (r2 < 0.9 || Math.abs(durationMs) > 45) return null;
  return { durationMs, stdMs: Math.sqrt(residualSum / (n - 2) / xxFit) * conversion, r2 };
}

export function resolveRollingShutter(
  field: Projection | null, frequencyHz: number, options?: RollingShutterOptions,
): RollingShutterResult {
  const mode = options?.rollingShutterMode ?? 'RS_NONE_BOUND_ONLY';
  const axis = options?.readoutAxis?.endsWith('x') ? 'x' : 'y';
  const providedCrop = options?.sensorCropSpanFraction ?? 1;
  const crop = Number.isFinite(providedCrop) && providedCrop > 0 && providedCrop <= 1 ? providedCrop : 1;
  const max = options?.maxAssumedReadoutMs;
  const assumedMs = max !== undefined && Number.isFinite(max) && max >= 0 ? max : 25;
  const defaults: RollingShutterResult = {
    mode, applied: false, readoutDurationMs: null, readoutStdMs: null, axis, sensorCropSpanFraction: crop,
    fullFrameBoundDeg: 0.36 * frequencyHz * assumedMs * crop, fitR2: null, reason: null,
  };
  if (mode === 'RS_NONE_BOUND_ONLY') return defaults;
  if (crop !== providedCrop) return { ...defaults, reason: 'INVALID_READOUT_PARAMETER' };
  if (mode === 'RS_SUPPLIED_PARAMETER') {
    const duration = options?.readoutDurationMs;
    const std = options?.readoutStdMs ?? null;
    if (typeof duration !== 'number' || !Number.isFinite(duration) ||
        (std !== null && (!Number.isFinite(std) || std < 0)) ||
        (duration < 0 && options?.readoutAxis?.startsWith('+'))) {
      return { ...defaults, reason: 'INVALID_READOUT_PARAMETER' };
    }
    // Accept signed durations and the conventional magnitude-plus-direction form without double negation.
    const durationMs = options?.readoutAxis?.startsWith('-') ? -Math.abs(duration) : duration;
    return {
      ...defaults, applied: true, readoutDurationMs: durationMs, readoutStdMs: std,
      fullFrameBoundDeg: std === null ? null : 0.36 * frequencyHz * std * crop,
    };
  }
  const strip = options?.stripPatchBounds;
  if (!strip || !field || !validBounds(strip, field.width, field.height) || (axis === 'x' ? strip.width : strip.height) < 20) {
    return { ...defaults, reason: 'INSUFFICIENT_SPAN_FOR_RS_FIT' };
  }
  const fit = fitStrip(field, strip, axis, frequencyHz, crop);
  if (!fit || (options?.readoutAxis && Math.sign(fit.durationMs) !== (options.readoutAxis.startsWith('-') ? -1 : 1))) {
    return { ...defaults, reason: 'RS_CALIBRATION_AMBIGUOUS_OR_NONLINEAR' };
  }
  return {
    ...defaults, applied: true, readoutDurationMs: fit.durationMs, readoutStdMs: fit.stdMs, fitR2: fit.r2,
    fullFrameBoundDeg: 0.36 * frequencyHz * fit.stdMs * crop,
  };
}

/** Correction is the signed target-minus-reference readout phase to subtract from the reported observed phase. */
export function rollingShutterForPoints(
  result: RollingShutterResult, a: { x: number; y: number }, b: { x: number; y: number },
  frequencyHz: number, width: number, height: number,
): { correctionDeg: number; systematicBoundDeg: number | null } {
  const dimension = result.axis === 'x' ? width : height;
  const delta = (b[result.axis] - a[result.axis]) / Math.max(1, dimension - 1);
  return {
    correctionDeg: result.applied && result.readoutDurationMs !== null
      ? 0.36 * frequencyHz * result.readoutDurationMs * result.sensorCropSpanFraction * delta : 0,
    systematicBoundDeg: result.fullFrameBoundDeg === null ? null : result.fullFrameBoundDeg * Math.abs(delta),
  };
}

export function applyPhaseDeskew(result: RollingShutterResult, field: Projection, frequencyHz: number): void {
  if (!result.applied || result.readoutDurationMs === null) return;
  const { width, height, projectedPhaseRad, validMask } = field;
  const factor = 2 * Math.PI * 1e-3 * frequencyHz * result.readoutDurationMs * result.sensorCropSpanFraction;
  const divisor = Math.max(1, (result.axis === 'x' ? width : height) - 1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (validMask[i]) projectedPhaseRad[i] = wrapRadians(projectedPhaseRad[i] -
        factor * (result.axis === 'x' ? x : y) / divisor);
    }
  }
}
