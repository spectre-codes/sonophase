import { describe, expect, it } from 'vitest';
import { analyzeSpectrum } from '../src/dsp/spectral/index.ts';
import { cleanTrace } from '../src/dsp/spectral/tone.ts';
import { jointBootstrap, wrapDegrees } from '../src/dsp/statistics/index.ts';
import { fitOuNoise, sampleOuNoise } from '../src/dsp/statistics/irregular.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';

const n = 240;
const fps = 60;
const frequency = 17.41;
const phase = 178.3;

function traces({ longOutage = false, alternating = false, seed = 0xbc126111 } = {}) {
  const rng = seededRandom(seed);
  const timestampsUs = Float64Array.from({ length: n }, (_, i) => 400_000 +
    Math.round((i + (i ? 0.24 * (2 * rng.uniform() - 1) : 0)) * 1e6 / fps));
  const valuesA = new Float64Array(n);
  const valuesB = new Float64Array(n);
  const valid = new Uint8Array(n).fill(1);
  let noiseA = 0;
  let noiseB = 0;
  for (let i = 0; i < n; i++) {
    const t = (timestampsUs[i] - timestampsUs[0]) / 1e6;
    const coefficient = i === 0 ? 0 : alternating ? -0.82 : 0.53 ** ((timestampsUs[i] - timestampsUs[i - 1]) * fps / 1e6);
    const scale = Math.sqrt(1 - coefficient ** 2);
    const innovation = rng.gaussian();
    noiseA = coefficient * noiseA + scale * innovation;
    noiseB = coefficient * noiseB + scale * (0.6 * innovation + 0.8 * rng.gaussian());
    valuesA[i] = 0.45 * Math.cos(2 * Math.PI * frequency * t) + 0.05 * noiseA;
    valuesB[i] = 0.40 * Math.cos(2 * Math.PI * frequency * t + phase * Math.PI / 180) + 0.06 * noiseB;
  }
  // Three missing frames create an isolated four-period observed transition.
  valid.fill(0, 90, longOutage ? 100 : 93);
  const actualA = { timestampsUs, values: valuesA, valid };
  const actualB = { timestampsUs, values: valuesB, valid };
  return [actualA, actualB] as const;
}

describe('irregular uncertainty', () => {
  it('re-estimates frequency and signed phase on actual observation times without consuming missing values', () => {
    const [a, b] = traces();
    expect(cleanTrace(a)?.maxGapPeriods).toBeGreaterThan(3);
    const peak = analyzeSpectrum(a);
    expect(peak.frequencyHz).not.toBeNull();
    const result = jointBootstrap(a, b, peak.frequencyHz!, { seed: 328, phaseSystematicBoundDegrees: 6.25 });
    expect(result.method).toBe('EXACT_TIME_OU');
    expect(result.status).toBe('AVAILABLE');
    expect(result.phaseStatus).toBe('AVAILABLE');
    expect(result.frequencyHz).toBeCloseTo(frequency, 2);
    expect(Math.abs(wrapDegrees(result.phaseDegrees! - phase))).toBeLessThan(3);
    expect(result.phaseSystematicBoundDegrees).toBe(6.25);
    expect(result.blockLength).toBeNull();
    expect(result.replicateCount).toBe(200);
    expect(new Set(result.frequencyReplicatesHz).size).toBeGreaterThan(150);
    expect(result.phaseReplicatesDegrees.some(value => value < -179)).toBe(true);
    expect(result.phaseReplicatesDegrees.some(value => value > 177)).toBe(true);

    a.values.fill(NaN, 90, 93);
    b.values.fill(999999, 90, 93);
    expect(jointBootstrap(a, b, peak.frequencyHz!, { seed: 328, phaseSystematicBoundDegrees: 6.25 })).toEqual(result);
  });

  it('abstains on a genuine timed outage even with the known branch supplied', () => {
    const [a, b] = traces({ longOutage: true });
    expect(analyzeSpectrum(a).reason).toBe('TIMESTAMP_GAPS');
    const result = jointBootstrap(a, b, frequency);
    expect(result.status).toBe('UNSUPPORTED_TIMING');
    expect(result.frequencyCi95Hz).toBeNull();
    expect(result.phaseDegrees).toBeNull();
  });

  it('abstains when negative lag structure violates the irregular OU assumption', () => {
    const [a, b] = traces({ alternating: true });
    const result = jointBootstrap(a, b, frequency);
    expect(result.status).toBe('UNSUPPORTED_NOISE_MODEL');
    expect(result.replicateCount).toBe(0);
  });

  it('samples gap-dependent transition variance and contemporaneous paired covariance', () => {
    const [a] = traces();
    const data = cleanTrace(a)!;
    const seed = seededRandom(986);
    const noiseA = new Float64Array(data.values.length);
    const noiseB = new Float64Array(data.values.length);
    let aLast = 0;
    let bLast = 0;
    for (let i = 0; i < noiseA.length; i++) {
      const decay = i ? 0.68 ** ((data.timestampsUs[i] - data.timestampsUs[i - 1]) * data.sampleRateHz / 1e6) : 0;
      const innovation = seed.gaussian();
      aLast = decay * aLast + Math.sqrt(1 - decay ** 2) * innovation;
      bLast = decay * bLast + Math.sqrt(1 - decay ** 2) * (0.6 * innovation + 0.8 * seed.gaussian());
      noiseA[i] = aLast;
      noiseB[i] = bLast;
    }
    const fitted = fitOuNoise(data, noiseA, noiseB)!;
    expect(fitted).not.toBeNull();
    expect(fitted.rho).toBeGreaterThan(0.50);
    expect(fitted.rho).toBeLessThan(0.82);
    const gap = 90;
    expect(fitted.relativeSd[gap]).toBeGreaterThan(fitted.relativeSd[gap - 1]);
    const origin = new Float64Array(2);
    const targetA = new Float64Array(2);
    const targetB = new Float64Array(2);
    const localNoise = { ...fitted, decay: Float64Array.of(0, fitted.decay[gap]), relativeSd: Float64Array.of(1, fitted.relativeSd[gap]) };
    let aa = 0;
    let bb = 0;
    let ab = 0;
    let rr = 0;
    const rng = seededRandom(1234);
    for (let i = 0; i < 16_000; i++) {
      sampleOuNoise(localNoise, rng, origin, origin, targetA, targetB);
      const a1 = targetA[1] - fitted.decay[gap] * targetA[0];
      const b1 = targetB[1] - fitted.decay[gap] * targetB[0];
      aa += a1 ** 2;
      bb += b1 ** 2;
      ab += a1 * b1;
      rr += targetA[0] ** 2;
    }
    expect(aa / rr).toBeCloseTo(fitted.relativeSd[gap] ** 2, 1);
    const predicted = fitted.parallelB / Math.hypot(fitted.parallelB, fitted.perpendicularB);
    expect(ab / Math.sqrt(aa * bb)).toBeCloseTo(predicted, 1);
  });
});
