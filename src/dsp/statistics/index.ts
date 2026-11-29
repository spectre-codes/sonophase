import { seededRandom } from './random.ts';
import { fitOuNoise, sampleOuNoise, supportsExactTime } from './irregular.ts';
import {
  cleanTrace, dot, fitToneData, makeToneBasis, makeTrendBasis, orthogonalizeTrend,
  type SignalTrace, type ToneBasis,
} from '../spectral/tone.ts';

export interface BootstrapOptions {
  seed?: number;
  signal?: AbortSignal;
  phaseSystematicBoundDegrees?: number | null;
}
export interface JointUncertainty {
  status: 'AVAILABLE' | 'INSUFFICIENT_SAMPLES' | 'SINGULAR_TONE_BASIS' | 'UNSTABLE_FREQUENCY' |
    'UNSUPPORTED_TIMING' | 'UNSUPPORTED_NOISE_MODEL';
  readonly method?: 'CIRCULAR_BLOCK' | 'EXACT_TIME_OU';
  readonly noiseTimeCorrelation?: number;
  frequencyInterpretation: 'BASEBAND' | 'CONDITIONAL_ALIAS_BRANCH' | null;
  frequencyHz: number | null;
  frequencyCi95Hz: [number, number] | null;
  phaseStatus: 'AVAILABLE' | 'PHASE_UNCERTAINTY_TOO_WIDE' | 'SINGLE_TRACE_NO_RELATIVE_PHASE' | 'UNAVAILABLE';
  phaseDegrees: number | null;
  phaseHalfWidth95Degrees: number | null;
  phaseConcentration: number | null;
  phaseSystematicBoundDegrees: number | null;
  amplitude: number | null;
  amplitudeCi95: [number, number] | null;
  secondAmplitude: number | null;
  replicateCount: number;
  blockLength: number | null;
  frequencyReplicatesHz: Float64Array;
  phaseReplicatesDegrees: Float64Array;
}

const REPLICATES = 200;

export function wrapDegrees(value: number): number {
  const normalized = ((value % 360 + 540) % 360) - 180;
  return normalized === -180 ? 180 : normalized;
}

function quantile(values: Float64Array, probability: number): number {
  const sorted = values.slice().sort();
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil((sorted.length + 1) * probability) - 1));
  return sorted[index];
}

function nominalInterval(values: Float64Array, center: number, degreesInflation: number): [number, number] {
  const low = center + degreesInflation * (quantile(values, 0.025) - center);
  const high = center + degreesInflation * (quantile(values, 0.975) - center);
  return [low, high];
}

interface SearchGrid {
  frequencies: Float64Array;
  bases: (ToneBasis | null)[];
}
function jointPeak(
  grid: SearchGrid, first: Float64Array, second: Float64Array | null, trend: NonNullable<ReturnType<typeof makeTrendBasis>>,
): { frequencyHz: number; onBoundary: boolean } {
  const prewhitenedA = first.slice();
  orthogonalizeTrend(prewhitenedA, trend);
  const energyA = Math.max(dot(prewhitenedA, prewhitenedA), 1e-24);
  let energyB = 1;
  if (second) {
    const prewhitenedB = second.slice();
    orthogonalizeTrend(prewhitenedB, trend);
    energyB = Math.max(dot(prewhitenedB, prewhitenedB), 1e-24);
  }
  const powers = grid.bases.map((basis) => {
    if (!basis) return 0;
    const powerA = (dot(first, basis.cosine) ** 2 + dot(first, basis.sine) ** 2) / energyA;
    const powerB = second ? (dot(second, basis.cosine) ** 2 + dot(second, basis.sine) ** 2) / energyB : 0;
    return powerA + powerB;
  });
  let index = 0;
  for (let i = 1; i < powers.length; i++) if (powers[i] > powers[index]) index = i;
  if (index === 0 || index === powers.length - 1) return { frequencyHz: grid.frequencies[index], onBoundary: true };
  const a = Math.log(Math.max(1e-24, powers[index - 1]));
  const b = Math.log(Math.max(1e-24, powers[index]));
  const c = Math.log(Math.max(1e-24, powers[index + 1]));
  const curvature = a - 2 * b + c;
  const offset = curvature < -1e-10 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / curvature)) : 0;
  const spacing = grid.frequencies[index + 1] - grid.frequencies[index];
  return { frequencyHz: grid.frequencies[index] + offset * spacing, onBoundary: false };
}

function pairedData(first: SignalTrace, second: SignalTrace | null) {
  const n = first.timestampsUs.length;
  if (!second) {
    const data = cleanTrace(first);
    return data ? { data, secondValues: null } : null;
  }
  if (second.timestampsUs.length !== n || second.values.length !== n || first.values.length !== n ||
    (first.valid && first.valid.length !== n) || (second.valid && second.valid.length !== n)) return null;
  const valid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (first.timestampsUs[i] !== second.timestampsUs[i]) return null;
    valid[i] = Number((!first.valid || !!first.valid[i]) && (!second.valid || !!second.valid[i]));
  }
  const data = cleanTrace({ ...first, valid });
  const other = cleanTrace({ ...second, valid });
  return data && other ? { data, secondValues: other.values } : null;
}

/** Bootstrap on a discovered branch, using exact-time innovations for irregular sampling. */
export function jointBootstrap(
  first: SignalTrace, second: SignalTrace | null, selectedFrequencyHz: number, options: BootstrapOptions = {},
): JointUncertainty {
  options.signal?.throwIfAborted();
  const input = pairedData(first, second);
  const result: JointUncertainty = {
    status: 'INSUFFICIENT_SAMPLES',
    frequencyInterpretation: null,
    frequencyHz: null,
    frequencyCi95Hz: null,
    phaseStatus: second ? 'UNAVAILABLE' : 'SINGLE_TRACE_NO_RELATIVE_PHASE',
    phaseDegrees: null,
    phaseHalfWidth95Degrees: null,
    phaseConcentration: null,
    phaseSystematicBoundDegrees: options.phaseSystematicBoundDegrees ?? null,
    amplitude: null,
    amplitudeCi95: null,
    secondAmplitude: null,
    replicateCount: 0,
    blockLength: null,
    frequencyReplicatesHz: new Float64Array(),
    phaseReplicatesDegrees: new Float64Array(),
  };
  if (!input || !Number.isFinite(selectedFrequencyHz) || selectedFrequencyHz <= 0) return result;
  const { data, secondValues } = input;
  const { timestampsUs, values, durationSeconds, sampleRateHz } = data;
  const n = values.length;
  if (n < 36 || n > 300 || n / first.values.length < 0.7) return result;
  const irregular = !data.uniformGrid;
  if (irregular && !supportsExactTime(data)) return { ...result, status: 'UNSUPPORTED_TIMING' };
  const duration = durationSeconds;
  const fold = Math.round(selectedFrequencyHz / sampleRateHz);
  const baseband = Math.abs(selectedFrequencyHz - fold * sampleRateHz);
  const superNyquist = selectedFrequencyHz > sampleRateHz / 2;
  result.frequencyInterpretation = superNyquist ? 'CONDITIONAL_ALIAS_BRANCH' : 'BASEBAND';
  if (baseband < 1 / duration) return { ...result, status: 'SINGULAR_TONE_BASIS' };
  const trend = makeTrendBasis(timestampsUs);
  if (!trend) return { ...result, status: 'SINGULAR_TONE_BASIS' };
  const origin = first.timestampsUs[0];
  const halfBand = Math.min(1.2 / duration, 0.8 * baseband, 0.8 * (sampleRateHz / 2 - baseband));
  if (!(halfBand > 1e-8)) return { ...result, status: 'SINGULAR_TONE_BASIS' };
  const subdivisions = irregular ? 32 : 8;
  const frequencies = Float64Array.from({ length: 2 * subdivisions + 1 },
    (_, i) => selectedFrequencyHz + (i / subdivisions - 1) * halfBand);
  const grid: SearchGrid = {
    frequencies,
    bases: Array.from(frequencies, (f) => makeToneBasis(timestampsUs, f, origin, undefined, trend)),
  };
  const observed = jointPeak(grid, values, secondValues, trend);
  if (observed.onBoundary) return { ...result, status: 'UNSTABLE_FREQUENCY' };
  const fitA = fitToneData(timestampsUs, values, observed.frequencyHz, origin);
  const fitB = secondValues ? fitToneData(timestampsUs, secondValues, observed.frequencyHz, origin) : null;
  if (!fitA || (secondValues && !fitB)) return { ...result, status: 'SINGULAR_TONE_BASIS' };
  const noise = irregular ? fitOuNoise(data, fitA.residual, fitB?.residual ?? null) : null;
  if (irregular && !noise) return { ...result, status: 'UNSUPPORTED_NOISE_MODEL' };
  const blockLength = Math.max(8, Math.min(Math.floor(n / 4), Math.ceil(2 * sampleRateHz / baseband)));
  const rng = seededRandom(options.seed ?? 0x554e4345);
  const resampledA = new Float64Array(n);
  const resampledB = fitB ? new Float64Array(n) : null;
  const frequencySamples: number[] = [];
  const amplitudeSamples: number[] = [];
  const phaseSamples: number[] = [];
  let onBoundary = 0;
  for (let j = 0; j < REPLICATES; j++) {
    options.signal?.throwIfAborted();
    if (noise) sampleOuNoise(noise, rng, fitA.fitted, fitB?.fitted ?? null, resampledA, resampledB);
    else {
      let start = 0;
      for (let i = 0; i < n; i++) {
        if (i % blockLength === 0) start = Math.floor(rng.uniform() * n);
        const k = (start + i % blockLength) % n;
        resampledA[i] = fitA.fitted[i] + fitA.residual[k];
        if (resampledB && fitB) resampledB[i] = fitB.fitted[i] + fitB.residual[k];
      }
    }
    const estimate = jointPeak(grid, resampledA, resampledB, trend);
    if (estimate.onBoundary) onBoundary++;
    const a = fitToneData(timestampsUs, resampledA, estimate.frequencyHz, origin);
    const b = resampledB ? fitToneData(timestampsUs, resampledB, estimate.frequencyHz, origin) : null;
    if (!a || (fitB && !b)) continue;
    frequencySamples.push(estimate.frequencyHz);
    amplitudeSamples.push(a.amplitude);
    if (b) phaseSamples.push(wrapDegrees((b.phaseRadians - a.phaseRadians) * 180 / Math.PI));
  }
  result.replicateCount = frequencySamples.length;
  result.blockLength = noise ? null : blockLength;
  if (frequencySamples.length < REPLICATES * 0.95 || onBoundary > REPLICATES * 0.05) {
    return { ...result, status: 'UNSTABLE_FREQUENCY' };
  }
  const frequencyReplicatesHz = Float64Array.from(frequencySamples);
  const inflation = Math.sqrt(n / (n - (noise ? 5 : 4)));
  const outcome: JointUncertainty = {
    ...result,
    status: 'AVAILABLE',
    method: noise ? 'EXACT_TIME_OU' : 'CIRCULAR_BLOCK',
    ...(noise ? { noiseTimeCorrelation: noise.rho } : {}),
    frequencyHz: observed.frequencyHz,
    frequencyCi95Hz: nominalInterval(frequencyReplicatesHz, observed.frequencyHz, inflation),
    amplitude: fitA.amplitude,
    amplitudeCi95: nominalInterval(Float64Array.from(amplitudeSamples), fitA.amplitude, inflation),
    secondAmplitude: fitB?.amplitude ?? null,
    frequencyReplicatesHz,
  };
  if (!fitB) return outcome;
  const observedPhase = wrapDegrees((fitB.phaseRadians - fitA.phaseRadians) * 180 / Math.PI);
  const angleRad = Math.PI / 180;
  const deviations = Float64Array.from(phaseSamples, (sample) => Math.abs(wrapDegrees(sample - observedPhase)));
  const resultantX = phaseSamples.reduce((sum, sample) => sum + Math.cos(sample * angleRad), 0) / phaseSamples.length;
  const resultantY = phaseSamples.reduce((sum, sample) => sum + Math.sin(sample * angleRad), 0) / phaseSamples.length;
  const concentration = Math.hypot(resultantX, resultantY);
  const halfWidth = quantile(deviations, 0.95) * inflation;
  const status = concentration >= 0.70 && halfWidth <= 45 ? 'AVAILABLE' : 'PHASE_UNCERTAINTY_TOO_WIDE';
  return {
    ...outcome,
    phaseStatus: status,
    phaseDegrees: status === 'AVAILABLE' ? observedPhase : null,
    phaseHalfWidth95Degrees: halfWidth,
    phaseConcentration: concentration,
    phaseReplicatesDegrees: status === 'AVAILABLE' ? Float64Array.from(phaseSamples) : new Float64Array(),
  };
}

export interface BootstrapComparison {
  relationship: 'INDEPENDENT' | 'MATCHED_REPLICATES';
  status: 'SHIFT_DETECTED' | 'NO_SIGNIFICANT_SHIFT' | 'INSUFFICIENT_UNCERTAINTY' | 'INCOMPATIBLE_FREQUENCY_INTERPRETATION';
  shiftHz: number | null;
  shiftCi95Hz: [number, number] | null;
  phaseShiftDegrees: number | null;
  phaseShiftHalfWidth95Degrees: number | null;
  phaseSystematicBoundDegrees: number | null;
  phaseStatus: 'SHIFT_DETECTED' | 'NO_SIGNIFICANT_SHIFT' | 'INSUFFICIENT_UNCERTAINTY';
}

/**
 * Independent takes use independent empirical draws. MATCHED_REPLICATES requires a joint
 * resampling design with existing index-matched replicates, not merely equal recording lengths.
 */
export function compareBootstrap(
  before: JointUncertainty,
  after: JointUncertainty,
  relationship: BootstrapComparison['relationship'] = 'INDEPENDENT',
): BootstrapComparison {
  const result: BootstrapComparison = {
    relationship, status: 'INSUFFICIENT_UNCERTAINTY', shiftHz: null, shiftCi95Hz: null,
    phaseShiftDegrees: null, phaseShiftHalfWidth95Degrees: null, phaseSystematicBoundDegrees: null,
    phaseStatus: 'INSUFFICIENT_UNCERTAINTY',
  };
  if (before.frequencyHz === null || after.frequencyHz === null ||
    !before.frequencyReplicatesHz.length || !after.frequencyReplicatesHz.length) return result;
  if (before.frequencyInterpretation !== after.frequencyInterpretation) {
    return { ...result, status: 'INCOMPATIBLE_FREQUENCY_INTERPRETATION' };
  }
  const matched = relationship === 'MATCHED_REPLICATES';
  if (matched && before.frequencyReplicatesHz.length !== after.frequencyReplicatesHz.length) return result;
  const random = seededRandom(0x434f4d50);
  const draw = (original: Float64Array, revised: Float64Array, phase = false) =>
    Float64Array.from({ length: matched ? original.length : 2000 }, (_, i) => {
      const a = matched ? i : Math.floor(random.uniform() * original.length);
      const b = matched ? i : Math.floor(random.uniform() * revised.length);
      const shift = revised[b] - original[a];
      return phase ? wrapDegrees(shift) : shift;
    });
  result.shiftHz = after.frequencyHz - before.frequencyHz;
  result.shiftCi95Hz = nominalInterval(draw(before.frequencyReplicatesHz, after.frequencyReplicatesHz), result.shiftHz, 1);
  result.status = result.shiftCi95Hz[0] > 0 || result.shiftCi95Hz[1] < 0 ? 'SHIFT_DETECTED' : 'NO_SIGNIFICANT_SHIFT';
  if (before.phaseDegrees === null || after.phaseDegrees === null || !before.phaseReplicatesDegrees.length || !after.phaseReplicatesDegrees.length ||
      (matched && before.phaseReplicatesDegrees.length !== after.phaseReplicatesDegrees.length)) return result;
  result.phaseShiftDegrees = wrapDegrees(after.phaseDegrees - before.phaseDegrees);
  const phaseOffsets = draw(before.phaseReplicatesDegrees, after.phaseReplicatesDegrees, true)
    .map((phase) => Math.abs(wrapDegrees(phase - result.phaseShiftDegrees!)));
  result.phaseShiftHalfWidth95Degrees = quantile(phaseOffsets, 0.95);
  if (before.phaseSystematicBoundDegrees !== null && after.phaseSystematicBoundDegrees !== null) {
    result.phaseSystematicBoundDegrees = before.phaseSystematicBoundDegrees + after.phaseSystematicBoundDegrees;
    result.phaseStatus = Math.abs(result.phaseShiftDegrees) > result.phaseShiftHalfWidth95Degrees + result.phaseSystematicBoundDegrees
      ? 'SHIFT_DETECTED' : 'NO_SIGNIFICANT_SHIFT';
  }
  return result;
}
