import { evaluateWelch, type WelchAudio } from '../acoustic/index.js';
import type { StabilizationResult } from '../stabilization/index.js';
import { validBounds, validOpticalBatch, type OpticalBatch, type PixelBounds } from '../tracking/index.js';
import { applyPhaseDeskew, resolveRollingShutter, type RollingShutterOptions, type RollingShutterResult } from './calibration.js';
import { makeTemporalWorkspace, regressPixels, type TemporalField } from './regression.js';
import { traceNodalContours, type NodalContour } from './nodes.js';

export { rollingShutterForPoints } from './calibration.js';
export type { RollingShutterOptions, RollingShutterResult } from './calibration.js';

export interface FieldOptions {
  frequencyHz: number;
  candidateId?: string;
  support?: readonly PixelBounds[];
  calibration?: RollingShutterOptions;
  stabilization?: StabilizationResult;
  referenceTimeUs?: number;
  frequencyInterpretation?: 'observed-baseband' | 'conditional-audio-model';
  signal?: AbortSignal;
  /** Prepared at the field's frequency on the same exact timing window. */
  welch?: WelchAudio;
}

export interface SpatialField {
  candidateId: string | null;
  frequencyHz: number;
  width: number;
  height: number;
  referenceTimeUs: number;
  timestampsUs: Float64Array;
  frequencyInterpretation: 'observed-baseband' | 'conditional-audio-model';
  /** Exposure-observed, row-timed vector components. Used on sampled frames only. */
  uxRealPx: Float32Array;
  uxImagPx: Float32Array;
  uyRealPx: Float32Array;
  uyImagPx: Float32Array;
  /** Projection onto a signed principal image-plane direction, in analysis-px and radians. */
  projectedAmpPx: Float32Array;
  projectedPhaseRad: Float32Array;
  directionXY: Float32Array;
  /** Conservative local noise scale for support screening, without a calibrated confidence level. */
  amplitudeSigmaPx: Float32Array;
  validMask: Uint8Array;
  renderMask: Uint8Array;
  supportedCoverage: number;
  nodalContours: NodalContour[];
  rollingShutter: RollingShutterResult;
  coherenceRegime: 'MODULATED_WELCH_MSC' | 'STATIONARY_TONE_FREQUENCY_MATCH_ONLY' |
    'NO_AUDIO' | 'INSUFFICIENT_SPATIAL_ASSOCIATION';
  /** Narrowband association under crossed A/V modulation, never source attribution. */
  coherenceMap: Float32Array | null;
  coherenceValidMask: Uint8Array | null;
  coherenceSegmentCount: number;
  coherenceThresholds: Float32Array | null;
  stabilizationDxPx: Float64Array | null;
  stabilizationDyPx: Float64Array | null;
  maximumSupportedAmplitudePx: number;
  maxSafeMagnificationGain: number;
  reason: 'ILL_CONDITIONED_TEMPORAL_BASIS' | 'NO_VALID_FIELD' | 'NO_SUPPORTED_AMPLIFICATION' | null;
}

type SpatialComponents = Pick<SpatialField,
  'width' | 'height' | 'uxRealPx' | 'uxImagPx' | 'uyRealPx' | 'uyImagPx' |
  'projectedAmpPx' | 'projectedPhaseRad' | 'directionXY' | 'amplitudeSigmaPx' | 'validMask' | 'renderMask'>;

export const MAX_ADDED_WARP_PX = 3.5;
const MAX_LOCAL_HARMONIC_AMPLITUDE_PX = 1.5;
const MIN_FIELD_GRADIENT_VARIANCE = 1.25 ** 2;
const WINDOW_AREA = 25;

function newSpatialComponents(width: number, height: number): SpatialComponents {
  const size = width * height;
  const values = () => new Float32Array(size).fill(NaN);
  return {
    width, height, uxRealPx: values(), uxImagPx: values(), uyRealPx: values(), uyImagPx: values(),
    projectedAmpPx: values(), projectedPhaseRad: values(), directionXY: new Float32Array(size * 2).fill(NaN),
    amplitudeSigmaPx: values(), validMask: new Uint8Array(size), renderMask: new Uint8Array(size),
  };
}

function gradient(mean: Float64Array, width: number, height: number, scratch?: { x: Float64Array; y: Float64Array }) {
  const { x, y } = scratch ?? { x: new Float64Array(mean.length), y: new Float64Array(mean.length) };
  for (let row = 2; row < height - 2; row++) {
    for (let column = 2; column < width - 2; column++) {
      const p = row * width + column;
      x[p] = (mean[p - 2] - 8 * mean[p - 1] + 8 * mean[p + 1] - mean[p + 2]) / 12;
      y[p] = (mean[p - 2 * width] - 8 * mean[p - width] + 8 * mean[p + width] - mean[p + 2 * width]) / 12;
    }
  }
  return { x, y };
}

function supportDomain(width: number, height: number, support?: readonly PixelBounds[]): Uint8Array {
  const domain = new Uint8Array(width * height);
  if (!support) return domain.fill(1);
  for (const rect of support) {
    if (!validBounds(rect, width, height)) throw new RangeError('Field support falls outside the analysis frame');
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      domain.fill(1, y * width + rect.x, y * width + rect.x + rect.width);
    }
  }
  return domain;
}

function spatialize(
  time: TemporalField, output: SpatialComponents, domain: Uint8Array, signal?: AbortSignal,
  gradientScratch?: { x: Float64Array; y: Float64Array },
): { valid: number; renderable: number; peakAmplitude: number } {
  const { width, height } = output;
  const { mean, real, imag, coefficientVariance, valid } = time;
  const grad = gradient(mean, width, height, gradientScratch);
  let count = 0;
  let renderable = 0;
  let peakAmplitude = 0;
  // Two pixels for the local tensor and two for the finite-difference stencil.
  for (let y = 4; y < height - 4; y++) {
    signal?.throwIfAborted();
    for (let x = 4; x < width - 4; x++) {
      const center = y * width + x;
      if (!domain[center]) continue;
      if (!(valid[center - 4 * width - 4] && valid[center - 4 * width + 4] &&
          valid[center + 4 * width - 4] && valid[center + 4 * width + 4])) continue;
      let b = 0, b2 = 0, sx = 0, sy = 0, sr = 0, si = 0;
      let bx = 0, by = 0, br = 0, bi = 0;
      let xx = 0, xy = 0, yy = 0, xr = 0, xi = 0, yr = 0, yi = 0;
      let zz = 0, temporalNoise = 0;
      for (let row = -2; row <= 2; row++) {
        for (let column = -2; column <= 2; column++) {
          const p = center + row * width + column;
          const luma = mean[p];
          const gx = grad.x[p];
          const gy = grad.y[p];
          const re = real[p];
          const im = imag[p];
          b += luma;
          b2 += luma ** 2;
          sx += gx; sy += gy; sr += re; si += im;
          bx += luma * gx; by += luma * gy; br += luma * re; bi += luma * im;
          xx += gx * gx; xy += gx * gy; yy += gy * gy;
          xr += gx * re; xi += gx * im; yr += gy * re; yi += gy * im;
          zz += re * re + im * im;
          temporalNoise += coefficientVariance[p];
        }
      }
      // Remove the local additive brightness and multiplicative gain dimensions from
      // both sides of the derivative fit to prevent flicker masquerading as motion.
      b2 -= b * b / WINDOW_AREA;
      if (b2 < WINDOW_AREA * 4 ** 2) continue;
      bx -= b * sx / WINDOW_AREA;
      by -= b * sy / WINDOW_AREA;
      br -= b * sr / WINDOW_AREA;
      bi -= b * si / WINDOW_AREA;
      xx -= sx * sx / WINDOW_AREA + bx * bx / b2;
      xy -= sx * sy / WINDOW_AREA + bx * by / b2;
      yy -= sy * sy / WINDOW_AREA + by * by / b2;
      xr -= sx * sr / WINDOW_AREA + bx * br / b2;
      xi -= sx * si / WINDOW_AREA + bx * bi / b2;
      yr -= sy * sr / WINDOW_AREA + by * br / b2;
      yi -= sy * si / WINDOW_AREA + by * bi / b2;
      zz -= (sr * sr + si * si) / WINDOW_AREA + (br * br + bi * bi) / b2;
      const disc = Math.hypot(xx - yy, 2 * xy);
      const strong = (xx + yy + disc) / 2;
      const weak = (xx + yy - disc) / 2;
      if (weak / WINDOW_AREA < MIN_FIELD_GRADIENT_VARIANCE || weak / strong < 0.04) continue;
      const factor = -1 / (xx * yy - xy * xy);
      const ur = (yy * xr - xy * yr) * factor;
      const ui = (yy * xi - xy * yi) * factor;
      const vr = (xx * yr - xy * xr) * factor;
      const vi = (xx * yi - xy * xi) * factor;
      const eXX = ur ** 2 + ui ** 2;
      const eYY = vr ** 2 + vi ** 2;
      const eXY = ur * vr + ui * vi;
      const amplitude = Math.sqrt((eXX + eYY + Math.hypot(eXX - eYY, 2 * eXY)) / 2);
      if (!Number.isFinite(amplitude) || amplitude > MAX_LOCAL_HARMONIC_AMPLITUDE_PX) continue;
      const fitEnergy = Math.max(0, -(ur * xr + ui * xi + vr * yr + vi * yi));
      const residual = Math.max(0, zz - fitEnergy);
      if (Math.sqrt(residual / WINDOW_AREA) > Math.max(3.5, 0.35 * Math.sqrt(fitEnergy / WINDOW_AREA))) continue;
      const sigma = Math.sqrt(Math.max(temporalNoise / WINDOW_AREA, residual / (WINDOW_AREA - 4)) / weak);
      const angle = 0.5 * Math.atan2(2 * eXY, eXX - eYY);
      let dx = Math.cos(angle);
      let dy = Math.sin(angle);
      if (Math.abs(dy) > Math.abs(dx) && dy < 0) {
        dx = -dx;
        dy = -dy;
      }
      output.validMask[center] = 1;
      count++;
      output.uxRealPx[center] = ur;
      output.uxImagPx[center] = ui;
      output.uyRealPx[center] = vr;
      output.uyImagPx[center] = vi;
      output.directionXY[2 * center] = dx;
      output.directionXY[2 * center + 1] = dy;
      output.projectedAmpPx[center] = amplitude;
      output.projectedPhaseRad[center] = Math.atan2(dx * ui + dy * vi, dx * ur + dy * vr);
      output.amplitudeSigmaPx[center] = sigma;
      if (amplitude > Math.max(0.015, 3 * sigma)) {
        output.renderMask[center] = 1;
        renderable++;
        peakAmplitude = Math.max(peakAmplitude, amplitude);
      }
    }
  }
  return { valid: count, renderable, peakAmplitude };
}

export function estimateField(batch: OpticalBatch, options: FieldOptions): SpatialField {
  if (!validOpticalBatch(batch)) throw new RangeError('Invalid optical frame geometry or presentation timestamps');
  const { width, height, timestampsUs } = batch;
  const { frequencyHz, stabilization, signal } = options;
  signal?.throwIfAborted();
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) throw new RangeError('A positive harmonic frequency is required');
  const referenceTimeUs = options.referenceTimeUs ?? timestampsUs[0];
  if (!Number.isSafeInteger(referenceTimeUs)) throw new RangeError('Invalid phasor reference timestamp');
  if (stabilization?.mode === 'CORRECTED' &&
      (stabilization.dxPx.length !== timestampsUs.length || stabilization.dyPx.length !== timestampsUs.length)) {
    throw new RangeError('Anchor and field windows differ');
  }
  const output = newSpatialComponents(width, height);
  const domain = supportDomain(width, height, options.support);
  const strip = options.calibration?.rollingShutterMode === 'RS_CALIBRATED_SINGLE_PHASE_STRIP'
    ? options.calibration.stripPatchBounds : null;
  const computeDomain = options.support && strip && validBounds(strip, width, height)
    ? supportDomain(width, height, [...options.support, strip])
    : domain;
  const pixels = width * height;
  const workspace = makeTemporalWorkspace(pixels);
  const gradientScratch = { x: new Float64Array(pixels), y: new Float64Array(pixels) };
  const time = regressPixels(batch, frequencyHz, referenceTimeUs, 0, timestampsUs.length, false, stabilization, signal, workspace);
  const spatial = time ? spatialize(time, output, computeDomain, signal, gradientScratch) : { valid: 0, renderable: 0, peakAmplitude: 0 };
  const rollingShutter = resolveRollingShutter(output, frequencyHz, options.calibration);
  applyPhaseDeskew(rollingShutter, output, frequencyHz);
  if (computeDomain !== domain) {
    spatial.renderable = 0;
    spatial.valid = 0;
    spatial.peakAmplitude = 0;
    for (let p = 0; p < domain.length; p++) {
      if (domain[p]) {
        spatial.valid += output.validMask[p];
        if (output.renderMask[p]) {
          spatial.renderable++;
          spatial.peakAmplitude = Math.max(spatial.peakAmplitude, output.projectedAmpPx[p]);
        }
      } else {
        output.validMask[p] = output.renderMask[p] = 0;
        output.projectedAmpPx[p] = output.projectedPhaseRad[p] = output.amplitudeSigmaPx[p] = NaN;
        output.uxRealPx[p] = output.uxImagPx[p] = output.uyRealPx[p] = output.uyImagPx[p] = NaN;
        output.directionXY[2 * p] = output.directionXY[2 * p + 1] = NaN;
      }
    }
  }
  const association = spatialAssociation(batch, options, output, workspace, gradientScratch);
  return {
    ...output, referenceTimeUs, frequencyHz, timestampsUs,
    candidateId: options.candidateId ?? null,
    frequencyInterpretation: options.frequencyInterpretation ?? 'observed-baseband',
    stabilizationDxPx: stabilization?.dxPx ?? null,
    stabilizationDyPx: stabilization?.dyPx ?? null,
    supportedCoverage: spatial.renderable / (width * height),
    maximumSupportedAmplitudePx: spatial.peakAmplitude,
    maxSafeMagnificationGain: spatial.peakAmplitude ? 1 + MAX_ADDED_WARP_PX / spatial.peakAmplitude : 1,
    reason: !time ? 'ILL_CONDITIONED_TEMPORAL_BASIS' : !spatial.valid ? 'NO_VALID_FIELD' :
      !spatial.renderable ? 'NO_SUPPORTED_AMPLIFICATION' : null,
    nodalContours: spatial.valid ? traceNodalContours(output, rollingShutter, frequencyHz, signal) : [],
    rollingShutter,
    ...association,
  };
}


type SpatialAssociation = Pick<SpatialField, 'coherenceRegime' | 'coherenceMap' | 'coherenceValidMask' |
  'coherenceSegmentCount' | 'coherenceThresholds'>;

function spatialAssociation(
  batch: OpticalBatch, options: FieldOptions, field: SpatialComponents,
  workspace: ReturnType<typeof makeTemporalWorkspace>, gradientScratch: { x: Float64Array; y: Float64Array },
): SpatialAssociation {
  const { welch, frequencyHz, stabilization, signal } = options;
  const unavailable: SpatialAssociation = {
    coherenceRegime: 'NO_AUDIO', coherenceMap: null, coherenceValidMask: null,
    coherenceThresholds: null, coherenceSegmentCount: welch?.segments.length ?? 0,
  };
  if (!welch || welch.status === 'MISSING_AUDIO') return unavailable;
  if (welch.status !== 'READY') return { ...unavailable, coherenceRegime: 'INSUFFICIENT_SPATIAL_ASSOCIATION' };
  if (welch.audioAmplitudeCv === null || welch.audioAmplitudeCv < 0.08) {
    return { ...unavailable, coherenceRegime: welch.audioAmplitudeCv === null ? 'INSUFFICIENT_SPATIAL_ASSOCIATION' :
      'STATIONARY_TONE_FREQUENCY_MATCH_ONLY' };
  }
  const { width, height, renderMask, directionXY, amplitudeSigmaPx } = field;
  const size = width * height;
  const supported = new Uint32Array(renderMask.reduce((sum, included) => sum + included, 0));
  if (!supported.length) return { ...unavailable, coherenceRegime: 'INSUFFICIENT_SPATIAL_ASSOCIATION' };
  for (let p = 0, index = 0; p < size; p++) if (renderMask[p]) supported[index++] = p;
  const fit = newSpatialComponents(width, height);
  const sliced = welch.segments.map(segment => {
    const { startIndex, endIndexExclusive } = segment;
    if (!Number.isInteger(startIndex) || !Number.isInteger(endIndexExclusive) ||
        startIndex < 0 || endIndexExclusive > batch.timestampsUs.length) return null;
    const time = regressPixels(batch, frequencyHz, welch.originPtsUs, startIndex, endIndexExclusive, true, stabilization, signal, workspace);
    if (!time) return null;
    fit.validMask.fill(0);
    fit.renderMask.fill(0);
    spatialize(time, fit, renderMask, signal, gradientScratch);
    const values = new Float32Array(supported.length * 2).fill(NaN);
    for (let index = 0; index < supported.length; index++) {
      const p = supported[index];
      if (!fit.validMask[p]) continue;
      // The whole-window direction fixes a common signed projection across overlapping segments.
      const x = directionXY[2 * p];
      const y = directionXY[2 * p + 1];
      values[2 * index] = x * fit.uxRealPx[p] + y * fit.uyRealPx[p];
      values[2 * index + 1] = x * fit.uxImagPx[p] + y * fit.uyImagPx[p];
    }
    return values;
  });
  const map = new Float32Array(size).fill(NaN);
  const mask = new Uint8Array(size);
  const thresholds = new Float32Array(size).fill(NaN);
  const phasors = welch.segments.map(() => ({ real: NaN, imag: NaN }));
  let available = false;
  for (let index = 0; index < supported.length; index++) {
    if (index % width === 0) signal?.throwIfAborted();
    const p = supported[index];
    let sumAmplitude = 0;
    let validSegments = 0;
    for (let k = 0; k < sliced.length; k++) {
      const samples = sliced[k];
      const real = samples?.[2 * index] ?? NaN;
      const imag = samples?.[2 * index + 1] ?? NaN;
      phasors[k].real = real;
      phasors[k].imag = imag;
      if (Number.isFinite(real) && Number.isFinite(imag)) {
        sumAmplitude += Math.hypot(real, imag);
        validSegments++;
      }
    }
    if (validSegments < 5 || sumAmplitude <= validSegments * 3 * amplitudeSigmaPx[p]) continue;
    const result = evaluateWelch(welch, phasors);
    if (result.status !== 'MODULATED_WELCH_MSC' || result.gammaSquared === null || result.threshold === null) continue;
    map[p] = result.gammaSquared;
    mask[p] = 1;
    thresholds[p] = result.threshold;
    available = true;
  }
  return available ? {
    ...unavailable, coherenceRegime: 'MODULATED_WELCH_MSC',
    coherenceMap: map, coherenceValidMask: mask, coherenceThresholds: thresholds,
  } : { ...unavailable, coherenceRegime: 'INSUFFICIENT_SPATIAL_ASSOCIATION' };
}
