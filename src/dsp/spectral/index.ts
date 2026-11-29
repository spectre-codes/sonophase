import { seededRandom } from '../statistics/random.ts';
import {
  cleanTrace, dot, fitToneData, makeToneBasis, makeTrendBasis, orthogonalizeTrend,
  type SignalTrace, type ToneBasis, type ToneFit, type TraceData,
} from './tone.ts';

export { fft, nextPowerOfTwo } from './fft.ts';
export { cleanTrace, fitTone, fitToneData, hann, makeToneBasis, prepareToneWithNullWeights } from './tone.ts';
export type { SignalTrace, ToneFit } from './tone.ts';

export interface SpectrumPoint {
  frequencyHz: number;
  power: number;
  amplitude: number;
  phaseRadians: number;
  /** Only the maximum discovery peak can be promoted by the global no-tone test. */
  detected: boolean;
}

export interface SpectrumAnalysis {
  status: 'DETECTED' | 'NO_SIGNIFICANT_TONE' | 'ABSTAINED';
  reason: 'INVALID_TRACE_OR_TIMING' | 'INSUFFICIENT_SAMPLES' | 'TIMESTAMP_GAPS' | 'EMPTY_BAND' |
    'NO_RESOLVABLE_VARIATION' | 'NULL_MODEL_UNSUPPORTED' | 'GLOBAL_NULL_NOT_REJECTED' | null;
  frequencyHz: number | null;
  originPtsUs: number | null;
  sampleRateHz: number | null;
  maxIntervalErrorFraction: number | null;
  uniformGrid: boolean | null;
  falseAlarmP: number | null;
  nullModel: { method: 'EXACT_TIME_GAUSSIAN_AR1_SENSITIVITY' | 'EXACT_TIME_GAUSSIAN_OU_PROFILE'; simulationsPerRho: number; rho: number; rhoSensitivity: number[] } | null;
  candidates: SpectrumPoint[];
  spectrum: { frequenciesHz: Float64Array; power: Float64Array; scale: 'FRACTION_OF_DETRENDED_VARIANCE' };
  selected: ToneFit | null;
}

export interface SpectrumOptions {
  minHz?: number;
  maxHz?: number;
  seed?: number;
  signal?: AbortSignal;
}

interface SearchBasis {
  frequencies: Float64Array;
  tones: (ToneBasis | null)[];
}

function makeSearchBasis(data: TraceData, minHz: number, maxHz: number, originPtsUs: number): SearchBasis {
  const steps = Math.max(1, Math.ceil(2 * data.durationSeconds * (maxHz - minHz)));
  const frequencies = Float64Array.from({ length: steps + 1 }, (_, i) => minHz + (maxHz - minHz) * i / steps);
  const trend = makeTrendBasis(data.timestampsUs);
  return {
    frequencies,
    tones: Array.from(frequencies, (f) => makeToneBasis(data.timestampsUs, f, originPtsUs, undefined, trend)),
  };
}

function regressionPowers(values: Float64Array, tones: SearchBasis['tones'], total: number, power?: Float64Array): number {
  let maximum = 0;
  for (let peak = 0; peak < tones.length; peak++) {
    const basis = tones[peak];
    let normalized = 0;
    if (basis && total > 0) {
      let dc = 0;
      let ds = 0;
      for (let i = 0; i < values.length; i++) {
        dc += values[i] * basis.cosine[i];
        ds += values[i] * basis.sine[i];
      }
      normalized = Math.min(1, (dc * dc + ds * ds) / total);
      if (normalized > maximum) maximum = normalized;
    }
    if (power) power[peak] = normalized;
  }
  return maximum;
}

function refine(
  data: TraceData,
  originPtsUs: number,
  low: number,
  high: number,
  signal?: AbortSignal,
): ToneFit | null {
  let a = low;
  let b = high;
  const ratio = (Math.sqrt(5) - 1) / 2;
  let c = fitToneData(data.timestampsUs, data.values, b - (b - a) * ratio, originPtsUs);
  let d = fitToneData(data.timestampsUs, data.values, a + (b - a) * ratio, originPtsUs);
  for (let i = 0; i < 19; i++) {
    signal?.throwIfAborted();
    if ((c?.power ?? -1) > (d?.power ?? -1)) {
      b = d?.frequencyHz ?? a + (b - a) * ratio;
      d = c;
      c = fitToneData(data.timestampsUs, data.values, b - (b - a) * ratio, originPtsUs);
    } else {
      a = c?.frequencyHz ?? b - (b - a) * ratio;
      c = d;
      d = fitToneData(data.timestampsUs, data.values, a + (b - a) * ratio, originPtsUs);
    }
  }
  const interior = (c?.power ?? -1) > (d?.power ?? -1) ? c : d;
  const left = fitToneData(data.timestampsUs, data.values, low, originPtsUs);
  const right = fitToneData(data.timestampsUs, data.values, high, originPtsUs);
  const edge = (left?.power ?? -1) > (right?.power ?? -1) ? left : right;
  return (interior?.power ?? -1) > (edge?.power ?? -1) ? interior : edge;
}

function modulationResidual(data: TraceData, primary: ToneFit): Float64Array | null {
  const times = data.timestampsUs;
  const trend = makeTrendBasis(times)!;
  const origin = primary.originPtsUs;
  const fitResidual = (spacing: number): Float64Array => {
    const columns = [trend.intercept, trend.linear];
    for (const f of [primary.frequencyHz, primary.frequencyHz - spacing, primary.frequencyHz + spacing]) {
      if (!(f > 0)) continue;
      for (const trig of [Math.cos, Math.sin]) {
        const column = times.map((time) => trig(2 * Math.PI * f * (time - origin) / 1e6));
        for (const other of columns) {
          const projection = dot(column, other);
          for (let i = 0; i < times.length; i++) column[i] -= projection * other[i];
        }
        const norm = Math.sqrt(dot(column, column));
        if (norm < 1e-5 * Math.sqrt(times.length)) continue;
        for (let i = 0; i < times.length; i++) column[i] /= norm;
        columns.push(column);
      }
    }
    const residual = data.values.slice();
    for (const column of columns) {
      const projection = dot(residual, column);
      for (let i = 0; i < residual.length; i++) residual[i] -= projection * column[i];
    }
    return residual;
  };
  const lo = Math.max(0.25, 1.25 / data.durationSeconds);
  const hi = 2;
  if (!(hi > lo)) return null;
  const step = 1 / (8 * data.durationSeconds);
  let bestSpacing = lo;
  let best = primary.residual;
  let energy = dot(best, best);
  const initialEnergy = energy;
  const evaluate = (spacing: number): void => {
    const residual = fitResidual(spacing);
    const variance = dot(residual, residual);
    if (variance < energy) {
      energy = variance;
      best = residual;
      bestSpacing = spacing;
    }
  };
  for (let f = lo; f <= hi; f += step) evaluate(f);
  for (let j = 0; j < 8; j++) {
    const width = step / 2 ** (j + 1);
    const center = bestSpacing;
    evaluate(Math.max(lo, center - width));
    evaluate(Math.min(hi, center + width));
  }
  return energy < 0.6 * initialEnergy ? best : null;
}

function diagnostics(innovations: Float64Array, firstLag = 2): boolean {
  const n = innovations.length;
  const mean = innovations.reduce((a, b) => a + b, 0) / n;
  const centered = innovations.map((x) => x - mean);
  const energy = dot(centered, centered);
  if (!(energy > 0)) return true;
  let cumulative = 0;
  let maxPartition = 0;
  let minPartition = Infinity;
  for (let i = 0; i < 4; i++) {
    const partition = centered.subarray(Math.floor(n * i / 4), Math.floor(n * (i + 1) / 4));
    const variance = dot(partition, partition) / partition.length;
    maxPartition = Math.max(maxPartition, variance);
    minPartition = Math.min(minPartition, variance);
  }
  let kurtosis = 0;
  for (const x of centered) kurtosis += x ** 4;
  for (let lag = firstLag; lag <= 7; lag++) {
    let cov = 0;
    for (let i = lag; i < n; i++) cov += centered[i] * centered[i - lag];
    cumulative += (cov / energy) ** 2 / (n - lag);
  }
  // Abstentions guard model support; these are diagnostics, not a second significance test.
  return n * (n + 2) * cumulative <= 26 && maxPartition <= 10 * minPartition && n * kurtosis <= 12 * energy * energy;
}

function coefficients(rho: number, intervalPeriods: number): number {
  return rho >= 0 ? rho ** intervalPeriods : Math.abs(rho) ** Math.round(intervalPeriods) * (Math.round(intervalPeriods) % 2 ? -1 : 1);
}

interface NoiseModel { rho: number; testRhos: number[] }

function samplingPeriods(data: TraceData): Float64Array {
  return data.timestampsUs.map((x, i) => i ? (x - data.timestampsUs[i - 1]) * data.sampleRateHz / 1e6 : 0);
}

function irregularNoise(periods: Float64Array, residual: Float64Array): NoiseModel | null {
  // For a stationary OU covariance, a transition across an observed gap d
  // has mean rho^d times the last residual and variance sigma² (1-rho^(2d)).
  // The initial observation has stationary variance sigma². Profile sigma²
  // out of the Gaussian likelihood and include every observed transition.
  // rho=0 is the exact independent-noise boundary of this model.
  const n = residual.length;
  const profile = (rho: number) => {
    const logRho = Math.log(rho);
    let sum = residual[0] ** 2;
    let determinant = 0;
    for (let i = 1; i < n; i++) {
      const transition = periods[i] * logRho;
      const variance = -Math.expm1(2 * transition);
      const error = residual[i] - Math.exp(transition) * residual[i - 1];
      sum += error * error / variance;
      determinant += Math.log(variance);
    }
    return n * Math.log(sum / n) + determinant;
  };
  const maxRho = 0.97;
  const grid = Array.from({ length: 25 }, (_, i) => maxRho * i / 24);
  const losses = grid.map(profile);
  let best = 0;
  for (let i = 1; i < grid.length; i++) if (losses[i] < losses[best]) best = i;
  let left = grid[Math.max(0, best - 1)];
  let right = grid[Math.min(grid.length - 1, best + 1)];
  for (let i = 0; i < 30; i++) {
    const a = (2 * left + right) / 3;
    const b = (left + 2 * right) / 3;
    if (profile(a) <= profile(b)) right = b;
    else left = a;
  }
  const interior = (left + right) / 2;
  const fitted = profile(interior) < losses[best] - 1e-10 ? interior : grid[best];
  if (fitted >= maxRho - 1e-7) return null;

  const innovations = residual.map((value, i) => {
    if (i === 0) return value;
    const logDecay = Math.log(fitted) * periods[i];
    return (value - Math.exp(logDecay) * residual[i - 1]) / Math.sqrt(-Math.expm1(2 * logDecay));
  });
  // Unlike discrete signed AR(1), the OU family cannot absorb negative lag-1
  // dependence. Test that lag along with the existing residual diagnostics.
  if (!diagnostics(innovations, 1)) return null;

  const minLoss = profile(fitted);
  // Nominal 99% one-parameter likelihood profile. The 0.01 screening
  // cushion remains in the max-discovery calibration. This finite grid is
  // an empirical nuisance sensitivity analysis, not a distribution-free CI.
  const withinProfile = (rho: number) => profile(rho) - minLoss <= 6.635;
  const endpoint = (limit: number) => {
    if (withinProfile(limit)) return limit;
    let inside = fitted;
    let outside = limit;
    for (let i = 0; i < 24; i++) {
      const middle = (inside + outside) / 2;
      if (withinProfile(middle)) inside = middle;
      else outside = middle;
    }
    return outside;
  };
  const lower = endpoint(0);
  const upper = endpoint(maxRho);
  return { rho: fitted, testRhos: [...new Set([fitted, lower, upper])] };
}

function arModel(data: TraceData, residual: Float64Array, total: number): NoiseModel | null {
  const n = residual.length;
  if (dot(residual, residual) < 1e-10 * total) return { rho: 0, testRhos: [0, 0.22] };
  const periods = samplingPeriods(data);
  if (!data.negativeLagsSupported) return irregularNoise(periods, residual);
  let e = 0;
  let cov = 0;
  for (let i = 1; i < n; i++) {
    e += residual[i - 1] ** 2;
    cov += residual[i - 1] * residual[i];
  }
  if (!(e > 0)) return null;
  const rho = cov / e;
  if (Math.abs(rho) >= 0.98) return null;
  const modeledRho = Math.max(-0.97, rho);
  const innovations = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) {
    const step = coefficients(modeledRho, periods[i]);
    innovations[i - 1] = (residual[i] - step * residual[i - 1]) / Math.sqrt(1 - step * step);
  }
  if (!diagnostics(innovations)) return null;
  const width = Math.max(0.09, 2.576 * Math.sqrt((1 - modeledRho ** 2) / n));
  const lower = Math.max(-0.97, modeledRho - width);
  const upper = Math.min(0.97, modeledRho + width);
  return { rho: modeledRho, testRhos: Array.from(new Set([modeledRho, lower, upper])) };
}

const SIMULATIONS_PER_RHO = 199;

function screenAgainstNull(
  data: TraceData,
  tones: SearchBasis['tones'],
  testRhos: number[],
  observed: number,
  options: SpectrumOptions,
): number {
  const periods = samplingPeriods(data);
  const values = new Float64Array(periods.length);
  const trend = makeTrendBasis(data.timestampsUs)!;
  let largestP = 0;
  for (const rho of testRhos) {
    // Common random numbers reduce Monte Carlo variation in the nuisance sensitivity comparison.
    const random = seededRandom(options.seed ?? 0x53505053);
    const steps = periods.map((period) => coefficients(rho, period));
    const scales = steps.map((step) => Math.sqrt(Math.max(0, 1 - step * step)));
    let greaterOrEqual = 0;
    for (let replication = 0; replication < SIMULATIONS_PER_RHO; replication++) {
      options.signal?.throwIfAborted();
      values[0] = random.gaussian();
      for (let i = 1; i < values.length; i++) values[i] = steps[i] * values[i - 1] + scales[i] * random.gaussian();
      orthogonalizeTrend(values, trend);
      const total = dot(values, values);
      if (regressionPowers(values, tones, total) >= observed) greaterOrEqual++;
    }
    largestP = Math.max(largestP, (greaterOrEqual + 1) / (SIMULATIONS_PER_RHO + 1));
  }
  // Guard finite-noise-fit uncertainty across the tested AR(1) models. This is calibrated and
  // interpreted conditionally on the residual model, never as a distribution-free probability.
  return Math.min(1, largestP + 0.01);
}

export function analyzeSpectrum(trace: SignalTrace, options: SpectrumOptions = {}): SpectrumAnalysis {
  options.signal?.throwIfAborted();
  const data = cleanTrace(trace);
  const result: SpectrumAnalysis = {
    status: 'ABSTAINED',
    reason: 'INVALID_TRACE_OR_TIMING',
    frequencyHz: null,
    originPtsUs: trace.timestampsUs.length ? trace.timestampsUs[0] : null,
    sampleRateHz: data?.sampleRateHz ?? null,
    maxIntervalErrorFraction: data?.maxIntervalErrorFraction ?? null,
    uniformGrid: data?.uniformGrid ?? null,
    falseAlarmP: null,
    nullModel: null,
    candidates: [],
    spectrum: { frequenciesHz: new Float64Array(), power: new Float64Array(), scale: 'FRACTION_OF_DETRENDED_VARIANCE' },
    selected: null,
  };
  if (!data) return result;
  if (data.values.length < 36 || trace.timestampsUs.length > 300 || data.values.length / trace.values.length < 0.7) {
    return { ...result, reason: 'INSUFFICIENT_SAMPLES' };
  }
  if (data.maxGapPeriods > 5) return { ...result, reason: 'TIMESTAMP_GAPS' };
  const originPtsUs = trace.timestampsUs[0];
  const minHz = Math.max(2.5 / data.durationSeconds, options.minHz ?? 2);
  const maxHz = Math.min(data.sampleRateHz / 2 - 0.5 / data.durationSeconds, options.maxHz ?? Infinity);
  if (!Number.isFinite(minHz) || !(maxHz > minHz) || data.durationSeconds * (maxHz - minHz) < 1) {
    return { ...result, reason: 'EMPTY_BAND' };
  }
  const search = makeSearchBasis(data, minHz, maxHz, originPtsUs);
  result.spectrum.frequenciesHz = search.frequencies;
  const power = new Float64Array(search.frequencies.length);
  result.spectrum.power = power;
  const detrended = data.values.slice();
  orthogonalizeTrend(detrended, makeTrendBasis(data.timestampsUs)!);
  const total = dot(detrended, detrended);
  if (total <= data.values.length * 1e-14) return { ...result, reason: 'NO_RESOLVABLE_VARIATION' };
  const maximum = regressionPowers(data.values, search.tones, total, power);
  const peakIndexes = Array.from(power.keys()).filter((i) => i === 0 || power[i] >= power[i - 1])
    .filter((i) => i === power.length - 1 || power[i] > power[i + 1])
    .sort((a, b) => power[b] - power[a]);
  const selectedFits: ToneFit[] = [];
  for (const index of peakIndexes) {
    if (selectedFits.length === 6) break;
    const frequency = search.frequencies[index];
    if (selectedFits.some((fit) => Math.abs(fit.frequencyHz - frequency) < 1.25 / data.durationSeconds)) continue;
    const fit = refine(data, originPtsUs, search.frequencies[Math.max(0, index - 1)],
      search.frequencies[Math.min(power.length - 1, index + 1)], options.signal);
    if (fit) selectedFits.push(fit);
  }
  result.candidates = selectedFits.map((fit) => ({
    frequencyHz: fit.frequencyHz, power: fit.power, amplitude: fit.amplitude, phaseRadians: fit.phaseRadians, detected: false,
  }));
  const strongest = selectedFits[0];
  if (!strongest) return { ...result, reason: 'EMPTY_BAND' };
  // Estimate noise without preserving a strong discovered line in the null or deleting weaker maxima.
  const noise = strongest.power >= 0.20 ? strongest.residual : detrended;
  let model = arModel(data, noise, total);
  if (!model && strongest.power >= 0.50) {
    // A strong carrier can leave a deterministic envelope in the residual. A single
    // symmetric two-sideband fit is allowed solely to estimate noise, both before and
    // after refitting so the tone result keeps its original no-tone discovery statistic.
    const envelopeNoise = modulationResidual(data, strongest);
    if (envelopeNoise) model = arModel(data, envelopeNoise, total);
  }
  if (!model) return { ...result, reason: 'NULL_MODEL_UNSUPPORTED' };
  result.nullModel = {
    method: data.negativeLagsSupported ? 'EXACT_TIME_GAUSSIAN_AR1_SENSITIVITY' : 'EXACT_TIME_GAUSSIAN_OU_PROFILE',
    simulationsPerRho: SIMULATIONS_PER_RHO,
    rho: model.rho, rhoSensitivity: model.testRhos,
  };
  const p = screenAgainstNull(data, search.tones, model.testRhos, maximum, options);
  result.falseAlarmP = p;
  if (p > 0.05) return { ...result, status: 'NO_SIGNIFICANT_TONE', reason: 'GLOBAL_NULL_NOT_REJECTED' };
  result.candidates[0].detected = true;
  return { ...result, status: 'DETECTED', reason: null, frequencyHz: strongest.frequencyHz, selected: strongest };
}
