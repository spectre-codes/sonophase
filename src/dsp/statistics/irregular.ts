import { dot, type TraceData } from '../spectral/tone.ts';
import type { SeededRandom } from './random.ts';

const MAX_RHO = 0.97;

export interface OuNoise {
  readonly rho: number;
  readonly decay: Float64Array;
  readonly relativeSd: Float64Array;
  readonly sdA: number;
  readonly parallelB: number;
  readonly perpendicularB: number;
}

function periodsOf(data: TraceData): Float64Array {
  return data.timestampsUs.map((pts, i) => i ? (pts - data.timestampsUs[i - 1]) * data.sampleRateHz / 1e6 : 0);
}

/** The exact-time model crosses isolated missed observations, within the spectral timing envelope. */
export function supportsExactTime(data: TraceData): boolean {
  if (data.values.length < 72 || data.maxGapPeriods > 5) return false;
  const periods = periodsOf(data);
  if (periods.some((value, i) => i > 0 && value < 0.25)) return false;
  const start = data.timestampsUs[0];
  const durationUs = data.timestampsUs.at(-1)! - start;
  const quadrants = [0, 0, 0, 0];
  for (const pts of data.timestampsUs) quadrants[Math.min(3, Math.floor(4 * (pts - start) / durationUs))]++;
  return quadrants.every(count => count >= 12);
}

function diagnostics(innovations: Float64Array): Float64Array | null {
  const n = innovations.length;
  const mean = innovations.reduce((sum, item) => sum + item, 0) / n;
  const centered = innovations.map(value => value - mean);
  const total = dot(centered, centered);
  if (!(total > 0)) return null;
  let fourthMoment = 0;
  for (const value of centered) fourthMoment += value ** 4;
  let minEnergy = Infinity;
  let maxEnergy = 0;
  for (let i = 0; i < 4; i++) {
    const quarter = centered.subarray(Math.floor(n * i / 4), Math.floor(n * (i + 1) / 4));
    const energy = dot(quarter, quarter) / quarter.length;
    minEnergy = Math.min(minEnergy, energy);
    maxEnergy = Math.max(maxEnergy, energy);
  }
  let temporal = 0;
  for (let lag = 1; lag <= 7; lag++) {
    const covariance = dot(centered.subarray(lag), centered.subarray(0, n - lag));
    temporal += (covariance / total) ** 2 / (n - lag);
  }
  return n * (n + 2) * temporal <= 26 && maxEnergy <= 10 * minEnergy &&
    n * fourthMoment <= 12 * total ** 2 ? centered.map(value => value / Math.sqrt(total)) : null;
}

function compatibleCrossLags(a: Float64Array, b: Float64Array): boolean {
  const n = a.length;
  let lagScore = 0;
  for (let lag = 1; lag <= 7; lag++) {
    const ab = dot(a.subarray(lag), b.subarray(0, n - lag));
    const ba = dot(b.subarray(lag), a.subarray(0, n - lag));
    lagScore += (ab ** 2 + ba ** 2) / (n - lag);
  }
  // Screen remaining cross-lag structure after removing contemporaneous covariance.
  return n * (n + 2) * lagScore <= 40;
}

/** Profile the scalar time correlation and the contemporaneous stationary covariance jointly. */
export function fitOuNoise(data: TraceData, residualA: Float64Array, residualB: Float64Array | null): OuNoise | null {
  const n = residualA.length;
  const periods = periodsOf(data);
  const profile = (rho: number) => {
    const logRho = Math.log(rho);
    let aa = residualA[0] ** 2;
    let bb = residualB ? residualB[0] ** 2 : 1;
    let ab = residualB ? residualA[0] * residualB[0] : 0;
    let logDeterminant = 0;
    for (let i = 1; i < n; i++) {
      const step = periods[i] * logRho;
      const decay = Math.exp(step);
      const relativeVariance = -Math.expm1(2 * step);
      const a = residualA[i] - decay * residualA[i - 1];
      aa += a * a / relativeVariance;
      if (residualB) {
        const b = residualB[i] - decay * residualB[i - 1];
        bb += b * b / relativeVariance;
        ab += a * b / relativeVariance;
      }
      logDeterminant += Math.log(relativeVariance);
    }
    const covarianceDeterminant = aa * bb - ab ** 2;
    if (!(aa > 0) || !(covarianceDeterminant > aa * bb * 1e-8)) return Infinity;
    return n * Math.log(covarianceDeterminant) + (residualB ? 2 : 1) * logDeterminant;
  };

  const intervals = 24;
  const grid = Array.from({ length: intervals + 1 }, (_, index) => MAX_RHO * index / intervals);
  const losses = grid.map(profile);
  const best = losses.reduce((index, loss, i) => loss < losses[index] ? i : index, 0);
  if (!Number.isFinite(losses[best])) return null;
  let low = grid[Math.max(best - 1, 0)];
  let high = grid[Math.min(best + 1, intervals)];
  for (let i = 0; i < 28; i++) {
    const a = (2 * low + high) / 3;
    const b = (low + 2 * high) / 3;
    if (profile(a) <= profile(b)) high = b;
    else low = a;
  }
  const interior = (low + high) / 2;
  const rho = profile(interior) < losses[best] - 1e-10 ? interior : grid[best];
  if (rho >= MAX_RHO - 1e-7) return null;

  const logRho = Math.log(rho);
  const decay = periods.map((period, i) => i ? Math.exp(period * logRho) : 0);
  const relativeSd = periods.map((period, i) => i ? Math.sqrt(-Math.expm1(2 * period * logRho)) : 1);
  const innovations = (residual: Float64Array) =>
    residual.map((value, i) => i ? (value - decay[i] * residual[i - 1]) / relativeSd[i] : value);
  const a = innovations(residualA);
  const diagnosticA = diagnostics(a);
  if (!diagnosticA) return null;
  const energyA = dot(a, a);
  const sdA = Math.sqrt(energyA / n);
  if (!residualB) return { rho, decay, relativeSd, sdA, parallelB: 0, perpendicularB: 0 };

  const b = innovations(residualB);
  if (!diagnostics(b)) return null;
  const projection = dot(a, b) / energyA;
  const orthogonalB = b.map((value, i) => value - projection * a[i]);
  const diagnosticB = diagnostics(orthogonalB);
  if (!diagnosticB || !compatibleCrossLags(diagnosticA, diagnosticB)) return null;

  return { rho, decay, relativeSd, sdA, parallelB: projection * sdA,
    perpendicularB: Math.sqrt(dot(orthogonalB, orthogonalB) / n) };
}

export function sampleOuNoise(
  noise: OuNoise, rng: SeededRandom, fittedA: Float64Array, fittedB: Float64Array | null,
  targetA: Float64Array, targetB: Float64Array | null,
): void {
  let a = 0;
  let b = 0;
  for (let i = 0; i < targetA.length; i++) {
    const common = rng.gaussian();
    a = noise.decay[i] * a + noise.relativeSd[i] * noise.sdA * common;
    targetA[i] = fittedA[i] + a;
    if (targetB && fittedB) {
      const innovation = noise.parallelB * common + noise.perpendicularB * rng.gaussian();
      b = noise.decay[i] * b + noise.relativeSd[i] * innovation;
      targetB[i] = fittedB[i] + b;
    }
  }
}
