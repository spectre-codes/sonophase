import {
  fitSecondaryNoise, secondaryNoiseScale, secondaryTransition, type SecondaryNoise,
} from './secondary-noise.ts';
import {
  cleanTrace, dot, fitToneData, makeToneBasis, makeTrendBasis, orthogonalizeTrend,
  type SignalTrace, type ToneBasis, type ToneFit, type TraceData, type TrendBasis,
} from './tone.ts';
import { seededRandom, type SeededRandom } from '../statistics/random.ts';

export type SecondaryReason =
  | 'INVALID_TIMING_OR_SUPPORT'
  | 'NO_RESOLVABLE_PAIR'
  | 'CARRIER_OR_SIDEBAND_AMBIGUITY'
  | 'JOINT_RESIDUAL_MODEL_UNSUPPORTED'
  | 'NO_TONE_NULL_NOT_REJECTED'
  | 'PRIMARY_ONLY_NULL_NOT_REJECTED'
  | 'JOINT_INTERVAL_UNSUPPORTED';

export interface SecondaryMode {
  readonly id: 'nested-primary' | 'nested-secondary';
  readonly frequencyHz: number;
  readonly real: number;
  readonly imag: number;
  readonly amplitude: number;
  readonly phaseRadians: number;
  readonly nominalJoint95Hz: readonly [number, number];
}

export interface SecondaryAssessment {
  readonly status: 'SUPPORTED' | 'DISCOVERY_ONLY';
  readonly reason: SecondaryReason | null;
  readonly originPtsUs: number | null;
  readonly observedCount: number;
  readonly noise: SecondaryNoise | null;
  readonly discoveredHz: readonly [number, number] | null;
  readonly modes: readonly [SecondaryMode, SecondaryMode] | null;
  readonly noToneP: number | null;
  readonly primaryOnlyP: number | null;
  readonly jointBootstrapRetained: number;
}

export interface SecondaryOptions {
  seed?: number;
  signal?: AbortSignal;
}

interface GridPoint { frequency: number; basis: ToneBasis }
interface Search {
  data: TraceData;
  origin: number;
  trend: TrendBasis;
  grid: GridPoint[];
  spacing: number;
  separation: number;
  resolution: number;
  regularlyAliased: boolean;
}

interface PairFit {
  carrier: number;
  secondary: number;
  coefficients: [number, number, number, number];
  residual: Float64Array;
  fitted: Float64Array;
  squared: number;
}

interface Discovery {
  primary: ToneFit;
  secondary: number;
  primaryFraction: number;
  residualFraction: number;
  powers: Float64Array;
}

const NULL_REPLICATES = 199;
const INTERVAL_REPLICATES = 199;
const NUISANCE_CUSHION = 0.01;
const DETECTION_ALPHA = 0.05;

function buildSearch(data: TraceData, origin: number): Search | null {
  const resolution = 1 / data.durationSeconds;
  const lo = Math.max(2, 2.5 * resolution);
  const hi = data.sampleRateHz / 2 - resolution / 2;
  const trend = makeTrendBasis(data.timestampsUs);
  if (!trend || !(hi > lo)) return null;
  const steps = Math.ceil((hi - lo) * 4 / resolution);
  if (steps < 12 || steps > 1_200) return null;
  const spacing = (hi - lo) / steps;
  const grid: GridPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const frequency = lo + spacing * i;
    const basis = makeToneBasis(data.timestampsUs, frequency, origin, undefined, trend);
    if (!basis) return null;
    grid.push({ frequency, basis });
  }
  const regularlyAliased = data.timestampsUs.every((pts, i) => {
    if (!i) return true;
    const periods = (pts - data.timestampsUs[i - 1]) * data.sampleRateHz / 1e6;
    return Math.abs(periods - Math.round(periods)) <= 0.002;
  });
  return { data, origin, trend, grid, spacing, separation: Math.max(2, 4 * resolution), resolution, regularlyAliased };
}

function scan(values: Float64Array, grid: GridPoint[], powers?: Float64Array) {
  let index = 0;
  let power = -1;
  for (let i = 0; i < grid.length; i++) {
    const { cosine, sine } = grid[i].basis;
    let dc = 0;
    let ds = 0;
    for (let j = 0; j < values.length; j++) {
      dc += values[j] * cosine[j];
      ds += values[j] * sine[j];
    }
    const score = dc * dc + ds * ds;
    if (powers) powers[i] = score;
    if (score > power) { index = i; power = score; }
  }
  return { index, power };
}

function interpolatedFrequency(search: Search, powers: Float64Array, index: number) {
  const f = search.grid[index].frequency;
  if (index === 0 || index === powers.length - 1) return f;
  const left = powers[index - 1];
  const peak = powers[index];
  const right = powers[index + 1];
  const bend = left - 2 * peak + right;
  return bend < 0 ? f + search.spacing * Math.max(-0.5, Math.min(0.5, (left - right) / (2 * bend))) : f;
}

function discover(search: Search, values: Float64Array): Discovery | null {
  const powers = new Float64Array(search.grid.length);
  const first = scan(values, search.grid, powers);
  const primary = fitToneData(search.data.timestampsUs, values, interpolatedFrequency(search, powers, first.index), search.origin);
  if (!primary) return null;
  const detrended = values.slice();
  orthogonalizeTrend(detrended, search.trend);
  const total = dot(detrended, detrended);
  const second = scan(primary.residual, search.grid, powers);
  const residualEnergy = dot(primary.residual, primary.residual);
  if (!(total > 0) || !(residualEnergy > 0)) return null;
  return {
    primary, secondary: interpolatedFrequency(search, powers, second.index),
    primaryFraction: first.power / total, residualFraction: second.power / residualEnergy, powers,
  };
}

function jointFit(search: Search, values: Float64Array, carrier: number, secondary: number): PairFit | null {
  const { timestampsUs } = search.data;
  const first = makeToneBasis(timestampsUs, carrier, search.origin, undefined, search.trend);
  const second = makeToneBasis(timestampsUs, secondary, search.origin, undefined, search.trend);
  if (!first || !second) return null;
  const [x, y, u, v] = [first.cosine, first.sine, second.cosine, second.sine];
  const [p, q, r, s] = [dot(x, u), dot(x, v), dot(y, u), dot(y, v)];
  const h11 = 1 - p * p - r * r;
  const h22 = 1 - q * q - s * s;
  const h12 = -(p * q + r * s);
  // Schur complement after removing trend and the first pair of columns.
  if ((h11 + h22 - Math.hypot(h11 - h22, 2 * h12)) / 2 < 0.65) return null;
  const det = h11 * h22 - h12 * h12;
  const dx = dot(x, values);
  const dy = dot(y, values);
  const du = dot(u, values) - p * dx - r * dy;
  const dv = dot(v, values) - q * dx - s * dy;
  const b = (h11 * dv - h12 * du) / det;
  const a = (h22 * du - h12 * dv) / det;
  const c = dx - p * a - q * b;
  const d = dy - r * a - s * b;
  const offset = dot(search.trend.intercept, values);
  const slope = dot(search.trend.linear, values);
  const fitted = values.map((_, i) =>
    offset * search.trend.intercept[i] + slope * search.trend.linear[i] + c * x[i] + d * y[i] + a * u[i] + b * v[i],
  );
  const residual = values.map((value, i) => value - fitted[i]);
  const primarySine = d / first.sineNorm;
  const secondarySine = b / second.sineNorm;
  return {
    carrier, secondary,
    coefficients: [(c - primarySine * first.sineOnCosine) / first.cosineNorm, -primarySine,
      (a - secondarySine * second.sineOnCosine) / second.cosineNorm, -secondarySine],
    residual, fitted, squared: dot(residual, residual),
  };
}

function refinePair(search: Search, values: Float64Array, carrier: number, secondary: number): PairFit | null {
  let best = jointFit(search, values, carrier, secondary);
  if (!best) return null;
  // Coordinate refinement starts from two globally discovered peaks. Their
  // separation guard keeps the optimizer away from coincident regressors.
  const lo = search.grid[0].frequency;
  const hi = search.grid.at(-1)!.frequency;
  let width = search.spacing;
  for (let pass = 0; pass < 8; pass++) {
    for (const coordinate of [0, 1]) {
      const center = coordinate === 0 ? best.carrier : best.secondary;
      for (const direction of [-1, 1]) {
        const f = center + direction * width;
        if (f < lo || f > hi) continue;
        const a = coordinate === 0 ? f : best.carrier;
        const b = coordinate === 0 ? best.secondary : f;
        if (Math.abs(a - b) < search.separation) continue;
        const fit = jointFit(search, values, a, b);
        if (fit && fit.squared < best.squared) best = fit;
      }
    }
    width *= 0.5;
  }
  return best;
}

function ambiguousCarrier(search: Search, discovery: Discovery): boolean {
  const carrier = discovery.primary.frequencyHz;
  const candidate = discovery.secondary;
  if (Math.abs(carrier - candidate) < search.separation) return true;
  const lower = Math.min(carrier, candidate);
  const upper = Math.max(carrier, candidate);
  const harmonic = Math.round(upper / lower);
  if (harmonic >= 2 && Math.abs(upper - harmonic * lower) <= search.resolution) return true;
  if (search.regularlyAliased) {
    const rate = search.data.sampleRateHz;
    const foldsTo = (base: number, observed: number) => {
      for (let order = 2; order <= 8; order++) {
        const aliased = Math.abs(order * base - Math.round(order * base / rate) * rate);
        if (Math.abs(aliased - observed) <= search.resolution) return true;
      }
      return false;
    };
    if (foldsTo(carrier, candidate) || foldsTo(candidate, carrier)) return true;
  }
  const mirror = 2 * carrier - candidate;
  if (mirror < search.grid[0].frequency + search.resolution ||
      mirror > search.grid.at(-1)!.frequency - search.resolution) return true;
  const power = discovery.residualFraction * dot(discovery.primary.residual, discovery.primary.residual);
  return search.grid.some((point, i) =>
    Math.abs(point.frequency - mirror) <= search.resolution && discovery.powers[i] >= 0.25 * power,
  );
}

function simulate(
  values: Float64Array, random: SeededRandom, transition: ReturnType<typeof secondaryTransition>,
  standardDeviation: number, mean?: Float64Array,
) {
  let state = 0;
  for (let i = 0; i < values.length; i++) {
    state = transition.previousWeight[i] * state + standardDeviation * transition.innovationScale[i] * random.gaussian();
    values[i] = state + (mean?.[i] ?? 0);
  }
}

function calibrate(
  search: Search, observed: Discovery, noise: SecondaryNoise, options: SecondaryOptions,
): { noToneP: number; primaryOnlyP: number | null } {
  let noToneP = 0;
  let primaryOnlyP = 0;
  const values = new Float64Array(search.data.values.length);
  for (const correlation of noise.sensitivity) {
    const transition = secondaryTransition(search.data, correlation);
    const random = seededRandom((options.seed ?? 0x7b66b390) ^ 0x2466);
    let exceedances = 0;
    for (let replicate = 0; replicate < NULL_REPLICATES; replicate++) {
      options.signal?.throwIfAborted();
      simulate(values, random, transition, 1);
      orthogonalizeTrend(values, search.trend);
      if (scan(values, search.grid).power / dot(values, values) >= observed.primaryFraction) exceedances++;
    }
    noToneP = Math.max(noToneP, (exceedances + 1) / (NULL_REPLICATES + 1) + NUISANCE_CUSHION);
  }
  noToneP = Math.min(1, noToneP);
  if (noToneP > DETECTION_ALPHA) return { noToneP, primaryOnlyP: null };

  for (const correlation of noise.sensitivity) {
    const transition = secondaryTransition(search.data, correlation);
    const random = seededRandom(options.seed ?? 0x7b66b390);
    // Learn scale under the carrier-only fit. Removing an exploratory line
    // would understate simulated noise for the fitted primary-only null.
    const scale = secondaryNoiseScale(observed.primary.residual, transition, 5);
    let exceedances = 0;
    for (let replicate = 0; replicate < NULL_REPLICATES; replicate++) {
      options.signal?.throwIfAborted();
      simulate(values, random, transition, scale, observed.primary.fitted);
      const result = discover(search, values);
      if (!result || result.residualFraction >= observed.residualFraction) exceedances++;
    }
    primaryOnlyP = Math.max(primaryOnlyP, (exceedances + 1) / (NULL_REPLICATES + 1) + NUISANCE_CUSHION);
  }
  return { noToneP, primaryOnlyP: Math.min(1, primaryOnlyP) };
}

function jointFrequencyRadius(search: Search, fit: PairFit, noise: SecondaryNoise, options: SecondaryOptions) {
  const rng = seededRandom((options.seed ?? 0x7b66b390) ^ 0x81a0);
  const transition = secondaryTransition(search.data, noise.correlation);
  const values = new Float64Array(search.data.values.length);
  const errors = [];
  let retained = 0;
  for (let replicate = 0; replicate < INTERVAL_REPLICATES; replicate++) {
    options.signal?.throwIfAborted();
    simulate(values, rng, transition, noise.standardDeviation, fit.fitted);
    const result = discover(search, values);
    const pair = result && refinePair(search, values, result.primary.frequencyHz, result.secondary);
    const error = pair
      ? Math.max(Math.abs(pair.carrier - fit.carrier), Math.abs(pair.secondary - fit.secondary))
      : Infinity;
    if (error < search.resolution) retained++;
    errors.push(error);
  }
  errors.sort((a, b) => a - b);
  const radius = errors[Math.ceil(0.95 * (INTERVAL_REPLICATES + 1)) - 1];
  if (retained < Math.ceil(0.95 * INTERVAL_REPLICATES) || !(radius < search.resolution) ||
      fit.carrier - radius <= search.grid[0].frequency || fit.carrier + radius >= search.grid.at(-1)!.frequency ||
      fit.secondary - radius <= search.grid[0].frequency || fit.secondary + radius >= search.grid.at(-1)!.frequency ||
      Math.abs(fit.secondary - fit.carrier) - 2 * radius < search.separation) return { radius: null, retained };
  return { radius, retained };
}

function mode(id: SecondaryMode['id'], frequencyHz: number, real: number, imag: number, radius: number): SecondaryMode {
  return { id, frequencyHz, real, imag, amplitude: Math.hypot(real, imag), phaseRadians: Math.atan2(imag, real),
    nominalJoint95Hz: [frequencyHz - radius, frequencyHz + radius] };
}

/**
 * A guarded stationary two-line assessment under declared Gaussian residual models.
 * A supported pair describes optical recurrence. It cannot identify two independent physical causes.
 */
export function analyzeSecondarySpectrum(trace: SignalTrace, options: SecondaryOptions = {}): SecondaryAssessment {
  options.signal?.throwIfAborted();
  const data = cleanTrace(trace);
  const initial: SecondaryAssessment = {
    status: 'DISCOVERY_ONLY', reason: 'INVALID_TIMING_OR_SUPPORT', originPtsUs: trace.timestampsUs[0] ?? null,
    observedCount: data?.values.length ?? 0, noise: null, discoveredHz: null, modes: null,
    noToneP: null, primaryOnlyP: null, jointBootstrapRetained: 0,
  };
  if (!data || data.values.length < 120 || trace.timestampsUs.length > 300 ||
      data.values.length < 0.7 * trace.timestampsUs.length || data.durationSeconds < 2 || data.maxGapPeriods > 5) return initial;
  const search = buildSearch(data, trace.timestampsUs[0]);
  if (!search) return initial;
  const discovery = discover(search, data.values);
  if (!discovery) return { ...initial, reason: 'NO_RESOLVABLE_PAIR' };
  const discoveredHz = [discovery.primary.frequencyHz, discovery.secondary] as const;
  const candidate = { ...initial, discoveredHz };
  if (discovery.primaryFraction < 0.45 || discovery.residualFraction < 0.13) {
    return { ...candidate, reason: 'NO_RESOLVABLE_PAIR' };
  }
  if (ambiguousCarrier(search, discovery)) return { ...candidate, reason: 'CARRIER_OR_SIDEBAND_AMBIGUITY' };
  const fit = refinePair(search, data.values, ...discoveredHz);
  if (!fit || Math.hypot(fit.coefficients[2], fit.coefficients[3]) < 0.035) {
    return { ...candidate, reason: 'NO_RESOLVABLE_PAIR' };
  }
  const noise = fitSecondaryNoise(data, fit.residual);
  if (!noise || !(noise.standardDeviation > 0)) return { ...candidate, reason: 'JOINT_RESIDUAL_MODEL_UNSUPPORTED' };
  const tests = calibrate(search, discovery, noise, options);
  const tested = { ...candidate, ...tests, noise };
  if (tests.noToneP > DETECTION_ALPHA) return { ...tested, reason: 'NO_TONE_NULL_NOT_REJECTED' };
  if (tests.primaryOnlyP === null || tests.primaryOnlyP > DETECTION_ALPHA) {
    return { ...tested, reason: 'PRIMARY_ONLY_NULL_NOT_REJECTED' };
  }
  const { radius, retained } = jointFrequencyRadius(search, fit, noise, options);
  if (radius === null) return { ...tested, reason: 'JOINT_INTERVAL_UNSUPPORTED', jointBootstrapRetained: retained };
  const [a, b, u, v] = fit.coefficients;
  return { ...tested, status: 'SUPPORTED', reason: null, jointBootstrapRetained: retained,
    modes: [mode('nested-primary', fit.carrier, a, b, radius), mode('nested-secondary', fit.secondary, u, v, radius)] };
}
