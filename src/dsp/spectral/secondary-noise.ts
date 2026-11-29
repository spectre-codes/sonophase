import { dot, type TraceData } from './tone.ts';

export interface SecondaryNoise {
  readonly method: 'STATIONARY_AR1' | 'EXACT_TIME_OU';
  readonly correlation: number;
  readonly sensitivity: readonly number[];
  readonly standardDeviation: number;
}

export interface Transition {
  readonly previousWeight: Float64Array;
  readonly innovationScale: Float64Array;
}

function elapsedPeriods(data: TraceData) {
  return data.timestampsUs.map((time, i) =>
    i ? (time - data.timestampsUs[i - 1]) * data.sampleRateHz / 1e6 : 0,
  );
}

function decay(correlation: number, period: number, regular: boolean) {
  return regular ? correlation : correlation ** period;
}

export function secondaryTransition(data: TraceData, correlation: number): Transition {
  const periods = elapsedPeriods(data);
  const previousWeight = periods.map((period, i) => i === 0 ? 0 : decay(correlation, period, data.negativeLagsSupported));
  const innovationScale = previousWeight.map(weight => Math.sqrt(1 - weight ** 2));
  return { previousWeight, innovationScale };
}

export function secondaryNoiseScale(residual: Float64Array, transition: Transition, fittedParameters: number): number {
  const { previousWeight, innovationScale } = transition;
  let energy = residual[0] ** 2;
  for (let i = 1; i < residual.length; i++) {
    energy += ((residual[i] - previousWeight[i] * residual[i - 1]) / innovationScale[i]) ** 2;
  }
  return Math.sqrt(energy / (residual.length - fittedParameters));
}

function supportsInnovations(innovations: Float64Array): boolean {
  const n = innovations.length;
  const mean = innovations.reduce((sum, value) => sum + value, 0) / n;
  const centered = innovations.map(value => value - mean);
  const energy = dot(centered, centered);
  if (!(energy > 0)) return false;
  let minVariance = Infinity;
  let maxVariance = 0;
  for (let i = 0; i < 4; i++) {
    const chunk = centered.subarray(Math.floor(n * i / 4), Math.floor(n * (i + 1) / 4));
    const variance = dot(chunk, chunk) / chunk.length;
    minVariance = Math.min(minVariance, variance);
    maxVariance = Math.max(maxVariance, variance);
  }
  let lagSum = 0;
  for (let lag = 1; lag <= 7; lag++) {
    let covariance = 0;
    for (let i = lag; i < n; i++) covariance += centered[i] * centered[i - lag];
    lagSum += (covariance / energy) ** 2 / (n - lag);
  }
  const fourthMoment = centered.reduce((sum, value) => sum + value ** 4, 0);
  return n * (n + 2) * lagSum <= 26 && maxVariance <= 10 * minVariance && n * fourthMoment <= 12 * energy * energy;
}

/** Profile stationary variance under a signed regularly sampled AR(1) or nonnegative irregular OU model. */
export function fitSecondaryNoise(data: TraceData, residual: Float64Array): SecondaryNoise | null {
  const periods = elapsedPeriods(data);
  const n = residual.length;
  const regular = data.negativeLagsSupported;
  const minimum = regular ? -0.97 : 0;
  const maximum = 0.97;
  const profile = (correlation: number): number => {
    let squares = residual[0] ** 2;
    let logDet = 0;
    for (let i = 1; i < n; i++) {
      const weight = decay(correlation, periods[i], regular);
      const variance = 1 - weight * weight;
      const error = residual[i] - weight * residual[i - 1];
      squares += error * error / variance;
      logDet += Math.log(variance);
    }
    return n * Math.log(squares / n) + logDet;
  };
  const grid = Float64Array.from({ length: 33 }, (_, i) => minimum + (maximum - minimum) * i / 32);
  const scores = grid.map(profile);
  let best = 0;
  for (let i = 1; i < grid.length; i++) if (scores[i] < scores[best]) best = i;
  let left = grid[Math.max(0, best - 1)];
  let right = grid[Math.min(grid.length - 1, best + 1)];
  for (let i = 0; i < 24; i++) {
    const a = (2 * left + right) / 3;
    const b = (left + 2 * right) / 3;
    if (profile(a) <= profile(b)) right = b;
    else left = a;
  }
  const midpoint = (left + right) / 2;
  const fitted = profile(midpoint) < scores[best] - 1e-9 ? midpoint : grid[best];
  if (fitted >= maximum - 1e-6 || regular && fitted <= minimum + 1e-6) return null;
  const transition = secondaryTransition(data, fitted);
  const innovations = residual.map((value, i) =>
    i ? (value - transition.previousWeight[i] * residual[i - 1]) / transition.innovationScale[i] : value,
  );
  if (!supportsInnovations(innovations)) return null;

  // The likelihood envelope is an empirical finite-sample sensitivity screen.
  // Repeating the frequency searches calibrates selection, while the envelope
  // and a separate p-value cushion account for residual nuisance estimation.
  const bestScore = profile(fitted);
  const boundary = (limit: number): number => {
    if (profile(limit) - bestScore <= 6.635) return limit;
    let inside = fitted;
    let outside = limit;
    for (let i = 0; i < 24; i++) {
      const trial = (inside + outside) / 2;
      if (profile(trial) - bestScore <= 6.635) inside = trial;
      else outside = trial;
    }
    return outside;
  };
  return {
    method: regular ? 'STATIONARY_AR1' : 'EXACT_TIME_OU',
    correlation: fitted,
    sensitivity: [...new Set([fitted, boundary(minimum), boundary(maximum)])],
    standardDeviation: secondaryNoiseScale(residual, transition, 8),
  };
}
