import { describe, expect, it } from 'vitest';
import { prepareWelchAudio } from '../src/dsp/acoustic/index.js';
import { estimateField, rollingShutterForPoints } from '../src/dsp/field/index.js';
import { correctTrace, stabilizeAnchor } from '../src/dsp/stabilization/index.js';
import { trackRegion, type OpticalBatch } from '../src/dsp/tracking/index.js';
import { ExportWarpWorkspace, warpFrame } from '../src/render/warp.js';

const TAU = 2 * Math.PI;
const tracked = { x: 12, y: 12, width: 52, height: 46 };
type Motion = (t: number, x: number, y: number, frame: number) => [number, number];

function texture(x: number, y: number): number {
  return 126 + 26 * Math.sin(x * 0.56 + y * 0.16) + 20 * Math.cos(-x * 0.19 + y * 0.53) +
    14 * Math.sin(x * 0.39 - y * 0.64 + 0.2) + 10 * Math.cos(x * 0.61 + y * 0.34);
}

function makeBatch(
  width: number, height: number, n: number, motion: Motion,
  photometry: (value: number, frame: number, x: number, y: number) => number = value => value,
  pattern = texture,
): OpticalBatch {
  const timestampsUs = Float64Array.from({ length: n }, (_, i) =>
    490_000 + Math.round(i * 1_000_000 / 60) + (i % 5 - i % 3) * 312);
  const lumaPixels = new Uint8Array(n * width * height);
  for (let frame = 0; frame < n; frame++) {
    const t = (timestampsUs[frame] - timestampsUs[0]) / 1e6;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [dx, dy] = motion(t, x, y, frame);
        const value = photometry(pattern(x - dx, y - dy), frame, x, y);
        lumaPixels[(frame * height + y) * width + x] = Math.min(255, Math.max(0, Math.round(value)));
      }
    }
  }
  return { width, height, timestampsUs, lumaPixels };
}

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

function angleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function sourceImage(width: number, height: number, timestampUs: number) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = 4 * (y * width + x);
      rgba[p] = texture(x / 2, y / 2);
      rgba[p + 1] = x;
      rgba[p + 2] = y;
      rgba[p + 3] = 255;
    }
  }
  return { width, height, timestampUs, rgba };
}

describe('photometric pyramidal tracking and split-half reference', () => {
  it('recovers signed two-dimensional displacement through orientation, gain, and offset', () => {
    for (const amplitude of [0.35, 1.8, 4]) {
      for (let degree = 0; degree < 360; degree += 30) {
        const dx = amplitude * Math.cos(degree * Math.PI / 180);
        const dy = amplitude * Math.sin(degree * Math.PI / 180);
        const batch = makeBatch(82, 78, 2, (_t, _x, _y, f) => f ? [dx, dy] : [0, 0],
          (value, frame) => frame ? 1.28 * value + 12 : value);
        const result = trackRegion(batch, tracked);
        expect(result.trackingMode).toBe('2D_FULL');
        expect(result.valid[1]).toBe(1);
        expect(Math.hypot(result.dxPx[1] - dx, result.dyPx[1] - dy)).toBeLessThan(0.045);
      }
    }
  });

  it('discloses aperture ambiguity and rejects low texture and occlusion', () => {
    const motion: Motion = (_t, _x, _y, frame) => frame ? [0.45, -0.6] : [0, 0];
    const stripe = makeBatch(82, 78, 2, motion, value => value,
      (_x, y) => 128 + 34 * Math.sin(y * 0.54) + 18 * Math.cos(y * 0.39));
    const edge = trackRegion(stripe, tracked);
    expect(edge.trackingMode).toBe('1D_APERTURE_NORMAL');
    expect(edge.dxPx[1]).toBeCloseTo(0, 10);
    expect(edge.dyPx[1]).toBeCloseTo(-0.6, 1);
    const flat = makeBatch(82, 78, 2, motion, value => value, () => 120);
    expect(trackRegion(flat, tracked).reasons).toEqual(['LOW_TEXTURE_CONTRAST', 'LOW_TEXTURE_CONTRAST']);
    const occluded = makeBatch(82, 78, 2, motion, (value, frame, x, y) =>
      frame && x > 19 && x < 52 && y > 17 && y < 50 ? 20 : value);
    const result = trackRegion(occluded, tracked);
    expect(result.valid[1]).toBe(0);
    expect(result.reasons[1]).toBe('HIGH_IMAGE_RESIDUAL');
    expect(result.dxPx[1]).toBeNaN();
  });

  it('stabilizes independent static halves and rejects local contamination', () => {
    const shake: Motion = (t, _x, _y, i) => i ? [1.4 * Math.sin(t * 15), -1.35 * Math.sin(t * 11)] : [0, 0];
    const batch = makeBatch(82, 78, 18, shake);
    const result = stabilizeAnchor(batch, tracked);
    expect(result.mode).toBe('CORRECTED');
    if (result.mode !== 'CORRECTED') throw new Error('Expected a valid anchor');
    expect(result.maxHalfDisagreementPx).toBeLessThan(0.06);
    for (let i = 0; i < batch.timestampsUs.length; i++) {
      const [x, y] = shake((batch.timestampsUs[i] - batch.timestampsUs[0]) / 1e6, 0, 0, i);
      expect(Math.hypot(result.dxPx[i] - x, result.dyPx[i] - y)).toBeLessThan(0.04);
    }
    const raw = trackRegion(batch, tracked);
    const corrected = correctTrace(raw, result);
    expect(Math.max(...corrected.dxPx.map(Math.abs))).toBeLessThan(0.035);
    expect(Math.max(...raw.dxPx.map(Math.abs))).toBeGreaterThan(1);
    const contaminated = makeBatch(82, 78, 12, (t, x, y, i) => {
      const [dx, dy] = shake(t, x, y, i);
      return i >= 5 && x >= 38 ? [dx + 0.35, dy - 0.20] : [dx, dy];
    });
    expect(stabilizeAnchor(contaminated, tracked)).toMatchObject({
      mode: 'REJECTED', rejectionReason: 'STATIC_ANCHOR_CONTAMINATED', failedFrame: 5,
    });
    expect(stabilizeAnchor(batch, tracked, [tracked])).toMatchObject({
      mode: 'REJECTED', rejectionReason: 'ANCHOR_OVERLAPS_PROBE',
    });
  });
});

describe('temporal-first field and source-resolution inverse warp', () => {
  const frequencyHz = 11.35;
  const fAngle = (t: number) => TAU * t * frequencyHz;
  const frameCount = 89;

  it('recovers vector phasors on exact irregular timestamps and rejects pure flicker for reveal', () => {
    const batch = makeBatch(60, 54, frameCount,
      t => [0.47 * Math.cos(fAngle(t) + 0.35), 0.25 * Math.cos(fAngle(t) - 0.73)]);
    const field = estimateField(batch, { frequencyHz });
    const re = [];
    const im = [];
    const reY = [];
    const imY = [];
    for (let y = 8; y < 46; y++) {
      for (let x = 8; x < 52; x++) {
        const i = y * field.width + x;
        if (!field.validMask[i]) continue;
        re.push(field.uxRealPx[i]);
        im.push(field.uxImagPx[i]);
        reY.push(field.uyRealPx[i]);
        imY.push(field.uyImagPx[i]);
      }
    }
    expect(field.supportedCoverage).toBeGreaterThan(0.6);
    expect(Math.abs(median(re) - 0.47 * Math.cos(0.35))).toBeLessThan(0.02);
    expect(Math.abs(median(im) - 0.47 * Math.sin(0.35))).toBeLessThan(0.015);
    expect(Math.abs(median(reY) - 0.25 * Math.cos(-0.73))).toBeLessThan(0.015);
    expect(Math.abs(median(imY) - 0.25 * Math.sin(-0.73))).toBeLessThan(0.015);
    const flicker = makeBatch(60, 54, frameCount, () => [0, 0], (value, i) => {
      const t = (batch.timestampsUs[i] - batch.timestampsUs[0]) / 1e6;
      return 0.92 * value + (4 + value * 0.06) * Math.cos(fAngle(t));
    });
    expect(estimateField(flicker, { frequencyHz }).reason).toBe('NO_SUPPORTED_AMPLIFICATION');
  });

  it('withholds dense reveal when the sparse tracker sees large nonlinear motion', () => {
    const batch = makeBatch(60, 54, frameCount, t => [3.7 * Math.cos(fAngle(t)), 0]);
    const sparse = trackRegion(batch, { x: 10, y: 10, width: 32, height: 30 });
    const range = Math.max(...sparse.dxPx.filter(Number.isFinite)) - Math.min(...sparse.dxPx.filter(Number.isFinite));
    expect(range).toBeGreaterThan(7);
    const field = estimateField(batch, { frequencyHz });
    expect(field.supportedCoverage).toBeLessThan(0.10);
  });

  it('preserves traveling-wave phase by default and applies signed deskew only by explicit calibration', () => {
    const width = 72;
    const height = 66;
    const readoutMs = -25;
    const phaseAt = (y: number) => TAU * frequencyHz * readoutMs / 1000 * y / (height - 1);
    const wave = makeBatch(width, height, frameCount, (t, _x, y) => [0.63 * Math.cos(fAngle(t) + phaseAt(y)), 0]);
    const observed = estimateField(wave, { frequencyHz });
    expect(observed.rollingShutter.applied).toBe(false);
    expect(observed.nodalContours).toEqual([]);
    const a = 10 * width + 30;
    const b = 55 * width + 30;
    expect(Math.abs(angleDiff(observed.projectedPhaseRad[b] - observed.projectedPhaseRad[a], phaseAt(55) - phaseAt(10))))
      .toBeLessThan(0.2);
    const supplied = estimateField(wave, { frequencyHz, calibration: {
      rollingShutterMode: 'RS_SUPPLIED_PARAMETER', readoutDurationMs: readoutMs, readoutAxis: '-y', readoutStdMs: 1,
    } });
    expect(supplied.rollingShutter.readoutDurationMs).toBe(-25);
    expect(Math.abs(angleDiff(supplied.projectedPhaseRad[b], supplied.projectedPhaseRad[a]))).toBeLessThan(0.2);
    const correction = rollingShutterForPoints(supplied.rollingShutter, { x: 30, y: 10 }, { x: 30, y: 55 },
      frequencyHz, width, height);
    expect(correction.correctionDeg).toBeCloseTo((phaseAt(55) - phaseAt(10)) * 180 / Math.PI);
    expect(correction.systematicBoundDeg).toBeGreaterThan(0);
    const fitted = estimateField(wave, { frequencyHz, calibration: {
      rollingShutterMode: 'RS_CALIBRATED_SINGLE_PHASE_STRIP', readoutAxis: '-y',
      stripPatchBounds: { x: 10, y: 9, width: 45, height: 48 },
    } });
    expect(fitted.rollingShutter.applied).toBe(true);
    expect(Math.abs(fitted.rollingShutter.readoutDurationMs! - readoutMs)).toBeLessThan(2);
  });

  it('traces a supported nodal path inside significant opposing lobes', () => {
    const batch = makeBatch(76, 70, frameCount, (t, x) =>
      [0.72 * Math.tanh((x - 38) / 6) * Math.cos(fAngle(t)), 0]);
    const field = estimateField(batch, { frequencyHz });
    const longest = field.nodalContours.sort((a, b) => b.pointsNorm.length - a.pointsNorm.length)[0];
    expect(field.nodalContours.flatMap(path => path.pointsNorm).length).toBeGreaterThan(30);
    expect(longest?.pointsNorm.length).toBeGreaterThan(10);
    for (const path of field.nodalContours) {
      for (const point of path.pointsNorm) {
        const index = Math.floor(field.height * point.yNorm) * field.width + Math.floor(field.width * point.xNorm);
        expect(field.validMask[index]).toBe(1);
      }
    }
    expect(longest.flankingLobePhaseDiffDeg).toBeGreaterThan(155);
    expect(longest.pointsNorm.every(point => Math.abs(point.xNorm - 0.5) < 0.04)).toBe(true);
  });

  it('renders sampled color frames only and preserves every unsupported pixel', () => {
    const batch = makeBatch(60, 54, frameCount, t => [0.60 * Math.cos(fAngle(t)), 0.14 * Math.sin(fAngle(t))]);
    const roi = { x: 8, y: 8, width: 42, height: 35 };
    const field = estimateField(batch, { frequencyHz, support: [roi] });
    const source = sourceImage(120, 108, batch.timestampsUs[0]);
    expect(warpFrame(source, field, 1).rgba).toEqual(source.rgba);
    const result = warpFrame(source, field, 500);
    expect(result.requestedGain).toBe(500);
    expect(result.effectiveGain).toBeLessThan(10);
    expect(result.maxAddedDisplacementPx).toBeLessThanOrEqual(3.5);
    expect(result.maxAddedDisplacementPx).toBeGreaterThan(2.5);
    expect(result.supportedCoverage).toBeGreaterThan(0.2);
    let changed = 0;
    for (let i = 0; i < result.supportedMask.length; i++) {
      const p = 4 * i;
      if (result.rgba[p + 1] !== source.rgba[p + 1]) {
        changed++;
        expect(result.supportedMask[i]).toBe(1);
        expect(result.rgba[p + 1]).toBeLessThan(source.rgba[p + 1]);
      }
      if (!result.supportedMask[i]) {
        for (let channel = 0; channel < 4; channel++) {
          expect(result.rgba[p + channel]).toBe(source.rgba[p + channel]);
        }
      }
    }
    expect(changed).toBeGreaterThan(2500);
    expect(warpFrame({ ...source, timestampUs: source.timestampUs + 1 }, field, 4)).toMatchObject({
      rgba: source.rgba, effectiveGain: 1, reason: 'OUTSIDE_MEASURED_WINDOW',
    });

    const workspace = new ExportWarpWorkspace(source.width, source.height);
    const borrowed = warpFrame(source, field, 500, undefined, undefined, undefined, workspace);
    expect(borrowed).toEqual(result);
    expect(borrowed.rgba).not.toBe(source.rgba);
    expect(borrowed.supportedMask).toBe(workspace.supportedMask);
    const second = { ...source, timestampUs: batch.timestampsUs[2] };
    expect(warpFrame(second, field, 500, undefined, undefined, undefined, workspace)).toEqual(warpFrame(second, field, 500));
    const one = warpFrame(source, field, 1, undefined, undefined, undefined, workspace);
    expect(one.rgba).toBe(source.rgba);
    expect(one).toEqual(warpFrame(source, field, 1));
    const outOfWindow = { ...source, timestampUs: source.timestampUs + 1 };
    expect(warpFrame(outOfWindow, field, 4, undefined, undefined, undefined, workspace)).toEqual(warpFrame(outOfWindow, field, 4));

  });

  it('maps shared modulation while withholding stationary and unsupported audio association', () => {
    const envelope = (t: number) => 0.59 + 0.30 * Math.cos(TAU * 0.82 * t);
    const independent = (t: number) => 0.59 + 0.30 * Math.sin(TAU * 0.43 * t);
    const width = 68;
    const height = 44;
    const batch = makeBatch(width, height, 240, (t, x) => [(x < 34 ? envelope(t) : independent(t)) * Math.cos(fAngle(t)), 0]);
    const sampleRate = 1600;
    const ptsUs = batch.timestampsUs[0];
    const samples = (modulation: (t: number) => number) => ({
      sampleRate, channels: 1, blocks: [{ ptsUs, channels: [Float32Array.from(
        { length: 6500 }, (_, i) => modulation(i / sampleRate) * Math.cos(fAngle(i / sampleRate) + 0.16),
      )] }],
    });
    const common = prepareWelchAudio(batch.timestampsUs, samples(envelope), frequencyHz, frequencyHz);
    const field = estimateField(batch, { frequencyHz, welch: common });
    expect(common.segments.length).toBeGreaterThan(12);
    expect(field.coherenceRegime).toBe('MODULATED_WELCH_MSC');
    const measured = (start: number, end: number) => {
      const values: number[] = [];
      for (let y = 8; y < 37; y++) {
        for (let x = start; x < end; x++) {
          const p = y * width + x;
          if (field.coherenceValidMask?.[p]) values.push(field.coherenceMap![p]);
        }
      }
      expect(values.length).toBeGreaterThan(150);
      return median(values);
    };
    expect(measured(8, 28)).toBeGreaterThan(0.95);
    expect(measured(40, 61)).toBeLessThan(0.50);
    const stationary = prepareWelchAudio(batch.timestampsUs, samples(() => 0.6), frequencyHz, frequencyHz);
    expect(estimateField(batch, { frequencyHz, welch: stationary })).toMatchObject({
      coherenceRegime: 'STATIONARY_TONE_FREQUENCY_MATCH_ONLY', coherenceMap: null, coherenceValidMask: null,
    });
    expect(estimateField(batch, { frequencyHz })).toMatchObject({
      coherenceRegime: 'NO_AUDIO', coherenceMap: null, coherenceValidMask: null,
    });
  });

  it('abstains on insufficient or singular timing support and honors canceled jobs', () => {
    const batch = makeBatch(32, 32, 6, () => [0, 0]);
    expect(estimateField(batch, { frequencyHz }).reason).toBe('ILL_CONDITIONED_TEMPORAL_BASIS');
    const abort = AbortSignal.abort();
    expect(() => estimateField(makeBatch(30, 30, 9, () => [0, 0]), { frequencyHz, signal: abort })).toThrow();
    expect(() => trackRegion({ ...batch, timestampsUs: Float64Array.of(1, 1, 2, 3, 4, 5) }, tracked)).toThrow();
  });
});
