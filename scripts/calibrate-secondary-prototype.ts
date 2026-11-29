/** Development reproducer. This module is excluded from the product build and public engine seam. */
import { seededRandom } from '../src/dsp/statistics/random.ts';
import type { SpectrumAnalysis } from '../src/dsp/spectral/index.ts';
import {
  cleanTrace, dot, fitToneData, makeToneBasis, makeTrendBasis,
  type SignalTrace, type ToneFit, type TraceData,
} from '../src/dsp/spectral/tone.ts';

export interface SecondarySpectrumAnalysis {
  status: 'DETECTED' | 'DISCOVERY_ONLY';
  reason: 'UNSUPPORTED_PRIMARY_OR_TIMING' | 'UNRESOLVED_RESIDUAL' | 'CARRIER_AMBIGUITY' | 'CONDITIONAL_NULL_NOT_REJECTED' | null;
  frequencyHz: number | null;
  discoveredFrequencyHz: number | null;
  falseAlarmP: number | null;
  /** Selected from the greatest admissible residual improvement after repeating the primary fit. */
  selected: ToneFit | null;
}

interface GridPoint {
  frequencyHz: number;
  cosine: Float64Array;
  sine: Float64Array;
}

function basisGrid(data: TraceData, primary: SpectrumAnalysis): GridPoint[] {
  const trend = makeTrendBasis(data.timestampsUs);
  return Array.from(primary.spectrum.frequenciesHz).flatMap(frequencyHz => {
    const basis = makeToneBasis(data.timestampsUs, frequencyHz, primary.originPtsUs!, undefined, trend);
    return basis ? [{ frequencyHz, cosine: basis.cosine, sine: basis.sine }] : [];
  });
}

function scan(values: Float64Array, grid: readonly GridPoint[]) {
  let index = 0;
  const powers = Float64Array.from(grid, ({ cosine, sine }) => dot(values, cosine) ** 2 + dot(values, sine) ** 2);
  for (let i = 1; i < powers.length; i++) if (powers[i] > powers[index]) index = i;
  return { index, power: powers[index], powers };
}

function peakFit(data: TraceData, origin: number, values: Float64Array, grid: readonly GridPoint[], index: number) {
  let left = grid[Math.max(0, index - 1)].frequencyHz;
  let right = grid[Math.min(grid.length - 1, index + 1)].frequencyHz;
  let best = fitToneData(data.timestampsUs, values, grid[index].frequencyHz, origin);
  for (let i = 0; i < 13; i++) {
    const a = (left * 2 + right) / 3;
    const b = (left + right * 2) / 3;
    const fitA = fitToneData(data.timestampsUs, values, a, origin);
    const fitB = fitToneData(data.timestampsUs, values, b, origin);
    if (fitA && fitA.power > (best?.power ?? -1)) best = fitA;
    if (fitB && fitB.power > (best?.power ?? -1)) best = fitB;
    if ((fitA?.power ?? -1) >= (fitB?.power ?? -1)) right = b;
    else left = a;
  }
  return best;
}

const REPLICATES = 199;

function exactDecay(rho: number, periods: number): number {
  if (rho >= 0) return rho ** periods;
  return Math.abs(rho) ** Math.round(periods) * (Math.round(periods) % 2 ? -1 : 1);
}

function comparePrimaryOnly(
  data: TraceData, origin: number, observed: number, carrier: ToneFit, grid: readonly GridPoint[],
  noiseModels: readonly number[], signal?: AbortSignal,
): number {
  let worst = 0;
  for (const rho of noiseModels) {
    const decay = data.timestampsUs.map((pts, i) => i ? exactDecay(rho, (pts - data.timestampsUs[i - 1]) * data.sampleRateHz / 1e6) : 0);
    const stdevs = decay.map(value => Math.sqrt(1 - value ** 2));
    const residual = carrier.residual;
    let innovationSquares = residual[0] ** 2;
    for (let i = 1; i < residual.length; i++) {
      innovationSquares += ((residual[i] - decay[i] * residual[i - 1]) / stdevs[i]) ** 2;
    }
    // Fit the null variance while retaining unresolved energy in its residual.
    // This avoids learning noise from data after subtracting a selected second line.
    const sigma = Math.sqrt(innovationSquares / (residual.length - 5));
    const rng = seededRandom(0x4a4e5332);
    const simulated = new Float64Array(residual.length);
    let exceedances = 0;
    for (let j = 0; j < REPLICATES; j++) {
      signal?.throwIfAborted();
      let noise = 0;
      for (let i = 0; i < simulated.length; i++) {
        noise = decay[i] * noise + sigma * stdevs[i] * rng.gaussian();
        simulated[i] = carrier.fitted[i] + noise;
      }
      const winner = scan(simulated, grid).index;
      const fit = peakFit(data, origin, simulated, grid, winner);
      if (!fit) {
        exceedances++;
        continue;
      }
      const total = dot(fit.residual, fit.residual);
      if (total > 0 && scan(fit.residual, grid).power / total >= observed) exceedances++;
    }
    worst = Math.max(worst, (exceedances + 1) / (REPLICATES + 1));
  }
  return Math.min(1, worst + 0.01);
}

function couldBeHarmonic(carrier: number, candidate: number, resolution: number) {
  const lower = Math.min(carrier, candidate);
  const upper = Math.max(carrier, candidate);
  const multiple = Math.round(upper / lower);
  return multiple >= 2 && Math.abs(upper - multiple * lower) <= resolution;
}

/**
 * Conditional secondary research procedure. The primary-only null repeats both
 * the full carrier search and residual maximum. The returned phasor is a
 * residual estimate and carries no joint two-frequency interval.
 */
export function analyzeSecondarySpectrum(
  trace: SignalTrace, primary: SpectrumAnalysis, signal?: AbortSignal,
): SecondarySpectrumAnalysis {
  signal?.throwIfAborted();
  const result: SecondarySpectrumAnalysis = {
    status: 'DISCOVERY_ONLY', reason: 'UNSUPPORTED_PRIMARY_OR_TIMING', frequencyHz: null,
    discoveredFrequencyHz: null, falseAlarmP: null, selected: null,
  };
  const data = cleanTrace(trace);
  if (primary.status !== 'DETECTED' || !primary.selected || !primary.nullModel ||
      !data || data.maxGapPeriods > 3 || data.values.length < 120 || data.durationSeconds < 2 ||
      primary.selected.power < 0.5 || primary.originPtsUs !== trace.timestampsUs[0]) return result;

  const grid = basisGrid(data, primary);
  if (grid.length < 12) return result;
  const origin = primary.originPtsUs;
  const carrier = peakFit(data, origin, data.values, grid, scan(data.values, grid).index);
  if (!carrier || Math.abs(carrier.frequencyHz - primary.selected.frequencyHz) > 1 / data.durationSeconds) return result;
  const residual = carrier.residual;
  const energy = dot(residual, residual);
  if (!(energy > 0)) return { ...result, reason: 'UNRESOLVED_RESIDUAL' };
  const residualPeak = scan(residual, grid);
  const candidate = peakFit(data, origin, residual, grid, residualPeak.index);
  if (!candidate || residualPeak.power / energy < 0.13) {
    return { ...result, reason: 'UNRESOLVED_RESIDUAL', discoveredFrequencyHz: candidate?.frequencyHz ?? null };
  }
  const frequencyHz = candidate.frequencyHz;
  const resolution = 1 / data.durationSeconds;
  const separation = Math.max(2, 4 * resolution);
  const mirror = 2 * carrier.frequencyHz - frequencyHz;
  if (Math.abs(frequencyHz - carrier.frequencyHz) < separation ||
      couldBeHarmonic(carrier.frequencyHz, frequencyHz, resolution) ||
      mirror < grid[0].frequencyHz + resolution || mirror > grid.at(-1)!.frequencyHz - resolution ||
      grid.some((point, i) => Math.abs(point.frequencyHz - mirror) <= resolution && residualPeak.powers[i] >= residualPeak.power * 0.25)) {
    return { ...result, reason: 'CARRIER_AMBIGUITY', discoveredFrequencyHz: frequencyHz };
  }
  const p = comparePrimaryOnly(data, origin, residualPeak.power / energy, carrier, grid, primary.nullModel.rhoSensitivity, signal);
  if (p > 0.05) return { ...result, reason: 'CONDITIONAL_NULL_NOT_REJECTED', falseAlarmP: p, discoveredFrequencyHz: frequencyHz };
  return { ...result, status: 'DETECTED', reason: null, frequencyHz, discoveredFrequencyHz: frequencyHz, falseAlarmP: p, selected: candidate };
}
