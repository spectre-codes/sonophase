import type { NativeAudio } from '../../types.ts';
import {
  cleanTrace, fft, fitTone, hann, nextPowerOfTwo, prepareToneWithNullWeights,
  type SignalTrace, type SpectrumAnalysis, type ToneFit,
} from '../spectral/index.ts';

export type AcousticInput = NativeAudio;
export interface AudioCandidate {
  frequencyHz: number;
  amplitude: number;
  snrDb: number;
}
export interface AudioSpectrum {
  status: 'AVAILABLE' | 'MISSING_AUDIO' | 'SILENT_AUDIO' | 'INVALID_AUDIO' | 'INSUFFICIENT_AUDIO' | 'AUDIO_SAMPLE_LIMIT';
  frequencyHz: Float64Array;
  power: Float64Array;
  candidates: AudioCandidate[];
  sampleRateHz: number | null;
  channel: number;
  coverageUs: number;
  analysisRate: 'NATIVE';
  scale: 'NORMALIZED_PCM_AMPLITUDE_SQUARED';
}
interface AudioRun { ptsUs: number; values: Float32Array }
interface AudioInterval { startUs: number; endUs: number }

const MAX_AUDIO_SAMPLES = 1_000_000;
const MIN_AUDIO_HZ = 5;
const MAX_AUDIO_HZ = 320;

function pcmRuns(audio: AcousticInput, channel: number, interval?: AudioInterval): AudioRun[] | null {
  if (!(Number.isSafeInteger(channel) && channel >= 0 && channel < audio.channels)
      || !(audio.sampleRate >= 1000 && audio.sampleRate <= 384000)) return null;
  const ratePerUs = audio.sampleRate / 1e6;
  const groups: { ptsUs: number; count: number; chunks: Float32Array[] }[] = [];
  let current: (typeof groups)[number] | undefined;
  let lastSourcePts = -Infinity;
  for (const block of audio.blocks) {
    const data = block.channels[channel];
    if (!Number.isSafeInteger(block.ptsUs) || block.ptsUs <= lastSourcePts ||
      !data || block.channels.length !== audio.channels || block.channels.some((samples) => samples.length !== data.length)) return null;
    lastSourcePts = block.ptsUs;
    const from = interval ? Math.max(0, Math.ceil((interval.startUs - block.ptsUs) * ratePerUs - 1e-9)) : 0;
    const until = interval ? Math.min(data.length, Math.ceil((interval.endUs - block.ptsUs) * ratePerUs - 1e-9)) : data.length;
    if (until <= from) continue;
    const ptsUs = block.ptsUs + from / ratePerUs;
    const samples = data.subarray(from, until);
    const expectedPtsUs = current ? current.ptsUs + current.count / ratePerUs : -Infinity;
    // Integer-microsecond rounding is accounted for; larger discontinuities remain separate runs.
    if (!current || Math.abs(ptsUs - expectedPtsUs) > 2) {
      if (ptsUs < expectedPtsUs - 2) return null;
      current = { ptsUs, count: 0, chunks: [] };
      groups.push(current);
    }
    current.count += samples.length;
    current.chunks.push(samples);
  }
  if (groups.reduce((count, group) => count + group.count, 0) > MAX_AUDIO_SAMPLES) throw new RangeError('AUDIO_SAMPLE_LIMIT');
  return groups.map((group) => {
    const values = new Float32Array(group.count);
    let offset = 0;
    for (const samples of group.chunks) {
      values.set(samples, offset);
      offset += samples.length;
    }
    return { ptsUs: group.ptsUs, values };
  });
}

function nativeSpectrum(runs: readonly AudioRun[], sampleRate: number, size: number, minIndex: number, maxIndex: number): Float64Array | null {
  const power = new Float64Array(maxIndex - minIndex + 1);
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  let totalWeight = 0;
  for (const run of runs) {
    const values = run.values;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    if (!Number.isFinite(mean)) return null;
    real.fill(0);
    imag.fill(0);
    let windowSum = 0;
    for (let i = 0; i < values.length; i++) {
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (values.length - 1));
      real[i] = w * (values[i] - mean);
      windowSum += w;
    }
    fft(real, imag);
    const duration = values.length / sampleRate;
    totalWeight += duration;
    const scale = duration * (2 / windowSum) ** 2;
    for (let i = minIndex; i <= maxIndex; i++) power[i - minIndex] += scale * (real[i] ** 2 + imag[i] ** 2);
  }
  for (let i = 0; i < power.length; i++) power[i] /= totalWeight;
  return power;
}

/** Native-rate, Hann-windowed FFT with no anti-aliasing or group-delay dependency from resampling. */
export function audioSpectrum(audio: AcousticInput | null, channel = 0, interval?: AudioInterval): AudioSpectrum {
  const result: AudioSpectrum = {
    status: 'MISSING_AUDIO', frequencyHz: new Float64Array(), power: new Float64Array(), candidates: [],
    sampleRateHz: audio?.sampleRate ?? null, channel, coverageUs: 0, analysisRate: 'NATIVE',
    scale: 'NORMALIZED_PCM_AMPLITUDE_SQUARED',
  };
  if (!audio) return result;
  let runs: AudioRun[] | null;
  try { runs = pcmRuns(audio, channel, interval); }
  catch (error) {
    if (!(error instanceof RangeError) || error.message !== 'AUDIO_SAMPLE_LIMIT') throw error;
    return { ...result, status: 'AUDIO_SAMPLE_LIMIT' };
  }
  if (!runs) return { ...result, status: 'INVALID_AUDIO' };
  const supported = runs.filter((run) => run.values.length >= audio.sampleRate * 0.45);
  result.coverageUs = runs.reduce((end, run) => end + run.values.length * 1e6 / audio.sampleRate, 0);
  if (!supported.length) return { ...result, status: 'INSUFFICIENT_AUDIO' };
  let rmsPower = 0;
  for (const run of supported) {
    const mean = run.values.reduce((a, b) => a + b, 0) / run.values.length;
    rmsPower += run.values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  }
  if (!Number.isFinite(rmsPower)) return { ...result, status: 'INVALID_AUDIO' };
  if (rmsPower / supported.reduce((sum, run) => sum + run.values.length, 0) < 1e-12) return { ...result, status: 'SILENT_AUDIO' };
  const size = nextPowerOfTwo(2 * supported.reduce((longest, run) => Math.max(longest, run.values.length), 0));
  const bin = audio.sampleRate / size;
  const lo = Math.ceil(MIN_AUDIO_HZ / bin);
  const hi = Math.floor(Math.min(MAX_AUDIO_HZ, audio.sampleRate * 0.48) / bin);
  const power = nativeSpectrum(supported, audio.sampleRate, size, lo - 1, hi + 1);
  if (!power) return { ...result, status: 'INVALID_AUDIO' };
  const search = power.slice(1, -1);
  const sorted = search.slice().sort();
  const floor = Math.max(1e-20, sorted[Math.floor(sorted.length / 2)]);
  const maxPower = sorted.at(-1) ?? 0;
  const peakIndices = Array.from(search.keys(), (i) => i + 1)
    .filter((i) => power[i] >= power[i - 1] && power[i] > power[i + 1])
    .sort((a, b) => power[b] - power[a]);
  for (const peak of peakIndices) {
    const snrDb = 10 * Math.log10(power[peak] / floor);
    // Relative amplitude guard rejects deterministic Hann sidelobes in quiet single-tone clips.
    if (snrDb < 12 || power[peak] < maxPower * 0.015 ** 2 || power[peak] < 1e-12) break;
    const a = Math.log(Math.max(1e-30, power[peak - 1]));
    const b = Math.log(Math.max(1e-30, power[peak]));
    const c = Math.log(Math.max(1e-30, power[peak + 1]));
    const curvature = a - 2 * b + c;
    const delta = curvature < -1e-12 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * curvature))) : 0;
    const frequencyHz = (peak + lo - 1 + delta) * bin;
    if (frequencyHz < MIN_AUDIO_HZ || frequencyHz > MAX_AUDIO_HZ ||
      result.candidates.some((candidate) => Math.abs(candidate.frequencyHz - frequencyHz) < 2)) continue;
    result.candidates.push({
      frequencyHz, snrDb, amplitude: Math.exp((b - (a - c) * delta / 4) / 2),
    });
    if (result.candidates.length === 8) break;
  }
  return { ...result, status: 'AVAILABLE', frequencyHz: Float64Array.from(search, (_, i) => (i + lo) * bin), power: search };
}

export interface WelchSegment {
  startIndex: number;
  endIndexExclusive: number;
  real: number;
  imag: number;
}
export interface WelchAudio {
  status: 'READY' | 'MISSING_AUDIO' | 'TOO_FEW_SEGMENTS' | 'INVALID_AUDIO';
  originPtsUs: number;
  segments: WelchSegment[];
  audioAmplitudeCv: number | null;
  effectiveSegments: number;
  threshold: number | null;
}
export interface Association {
  status: 'MISSING_AUDIO' | 'TOO_FEW_SEGMENTS' | 'INVALID_AUDIO' | 'STATIONARY_TONE_FREQUENCY_MATCH_ONLY' |
    'UNMATCHED_MODULATION' | 'MODULATED_WELCH_MSC';
  gammaSquared: number | null;
  audioAmplitudeCv: number | null;
  opticalAmplitudeCv: number | null;
  segments: number;
  effectiveSegments: number;
  threshold: number | null;
  thresholdInterpretation: 'SCREENING_HEURISTIC';
  interpretation: 'NARROWBAND_ASSOCIATION_SHARED_EXCITATION_POSSIBLE';
}
interface Phasor { real: number; imag: number }

function amplitudeCv(phasors: readonly Phasor[]): number | null {
  const amplitudes = phasors.map((p) => Math.hypot(p.real, p.imag));
  const mean = amplitudes.reduce((sum, value) => sum + value, 0) / amplitudes.length;
  return mean > 1e-12
    ? Math.sqrt(amplitudes.reduce((s, a) => s + (a - mean) ** 2, 0) / amplitudes.length) / mean
    : null;
}

function effectivelyDisjoint(segments: readonly WelchSegment[]): number {
  let count = 0;
  let end = -1;
  for (const segment of segments) {
    if (segment.startIndex < end) continue;
    end = segment.endIndexExclusive;
    count++;
  }
  return count;
}

function screeningThreshold(effective: number): number | null {
  // Conservative nominal degrees of freedom: count a disjoint subset and account for mean fitting.
  // Adjacent windows or envelope samples can remain correlated, so this is a screening rule.
  return effective > 2 ? Math.max(0.3, 1 - 0.01 ** (1 / (effective - 2))) : null;
}

export function prepareWelchAudio(
  timestampsUs: ArrayLike<number>, audio: AcousticInput | null, frequencyHz: number, basebandHz: number, channel = 0,
): WelchAudio {
  const result: WelchAudio = {
    status: 'MISSING_AUDIO', originPtsUs: timestampsUs[0] ?? 0, segments: [],
    audioAmplitudeCv: null, effectiveSegments: 0, threshold: null,
  };
  if (!audio) return result;
  const sampleCount = timestampsUs.length;
  if (sampleCount < 5 || basebandHz <= 0 || frequencyHz <= 0) return { ...result, status: 'TOO_FEW_SEGMENTS' };
  const trace = cleanTrace({ timestampsUs, values: new Float64Array(sampleCount) });
  if (!trace) return { ...result, status: 'TOO_FEW_SEGMENTS' };
  let runs: AudioRun[] | null;
  try {
    runs = pcmRuns(audio, channel, { startUs: timestampsUs[0], endUs: timestampsUs[sampleCount - 1] + 1e6 / audio.sampleRate });
  } catch (error) {
    if (!(error instanceof RangeError) || error.message !== 'AUDIO_SAMPLE_LIMIT') throw error;
    return { ...result, status: 'TOO_FEW_SEGMENTS' };
  }
  if (!runs) return { ...result, status: 'INVALID_AUDIO' };
  const length = basebandHz < 1 ? 60 : Math.max(24, Math.ceil(2 * trace.sampleRateHz / basebandHz));
  const step = Math.floor(length / 2);
  const periodUs = 1e6 / audio.sampleRate;
  for (let start = 0; start + length <= sampleCount; start += step) {
    const fromUs = timestampsUs[start];
    const toUs = timestampsUs[start + length - 1];
    const run = runs.find((candidate) =>
      candidate.ptsUs <= fromUs + periodUs * 1.1 && candidate.ptsUs + candidate.values.length * periodUs > toUs - periodUs * 1.1,
    );
    if (!run) continue;
    const from = Math.max(0, Math.ceil((fromUs - run.ptsUs) / periodUs - 1e-9));
    const until = Math.min(run.values.length, Math.floor((toUs - run.ptsUs) / periodUs + 1e-9) + 1);
    const selected = run.values.subarray(from, Math.max(from, until));
    if (selected.length < 16 || selected.length < 0.95 * (toUs - fromUs) / periodUs) continue;
    const times = Float64Array.from(selected, (_, i) => run.ptsUs + (from + i) * periodUs);
    const phasor = prepareToneWithNullWeights(times, selected, frequencyHz, result.originPtsUs, hann(selected.length));
    if (!phasor || !Number.isFinite(phasor.real) || !Number.isFinite(phasor.imag)) continue;
    result.segments.push({ startIndex: start, endIndexExclusive: start + length, real: phasor.real, imag: phasor.imag });
  }
  result.audioAmplitudeCv = amplitudeCv(result.segments);
  result.effectiveSegments = effectivelyDisjoint(result.segments);
  result.threshold = screeningThreshold(result.effectiveSegments);
  result.status = result.segments.length >= 5 && result.threshold !== null ? 'READY' : 'TOO_FEW_SEGMENTS';
  return result;
}

export function evaluateWelch(audio: WelchAudio, optical: ArrayLike<Phasor | null>): Association {
  const used: WelchSegment[] = [];
  const observed: Phasor[] = [];
  for (let i = 0; i < audio.segments.length; i++) {
    const value = optical[i];
    if (!value || !Number.isFinite(value.real) || !Number.isFinite(value.imag)) continue;
    used.push(audio.segments[i]);
    observed.push(value);
  }
  const effectiveSegments = effectivelyDisjoint(used);
  const threshold = screeningThreshold(effectiveSegments);
  const result: Association = {
    status: audio.status === 'READY' ? 'TOO_FEW_SEGMENTS' : audio.status,
    gammaSquared: null,
    audioAmplitudeCv: amplitudeCv(used),
    opticalAmplitudeCv: amplitudeCv(observed),
    segments: used.length, effectiveSegments, threshold,
    thresholdInterpretation: 'SCREENING_HEURISTIC',
    interpretation: 'NARROWBAND_ASSOCIATION_SHARED_EXCITATION_POSSIBLE',
  };
  if (audio.status !== 'READY' || used.length < 5 || threshold === null) return result;
  const { audioAmplitudeCv, opticalAmplitudeCv } = result;
  if (audioAmplitudeCv === null || opticalAmplitudeCv === null) return { ...result, status: 'UNMATCHED_MODULATION' };
  if (audioAmplitudeCv < 0.08) return { ...result, status: 'STATIONARY_TONE_FREQUENCY_MATCH_ONLY' };
  if (opticalAmplitudeCv < 0.08) return { ...result, status: 'UNMATCHED_MODULATION' };
  const mean = (values: readonly Phasor[]): Phasor => ({
    real: values.reduce((sum, z) => sum + z.real, 0) / values.length,
    imag: values.reduce((sum, z) => sum + z.imag, 0) / values.length,
  });
  const a0 = mean(used);
  const v0 = mean(observed);
  let crossR = 0;
  let crossI = 0;
  let sqA = 0;
  let sqV = 0;
  for (let i = 0; i < used.length; i++) {
    const aR = used[i].real - a0.real;
    const aI = used[i].imag - a0.imag;
    const vR = observed[i].real - v0.real;
    const vI = observed[i].imag - v0.imag;
    crossR += vR * aR + vI * aI;
    crossI += vI * aR - vR * aI;
    sqA += aR * aR + aI * aI;
    sqV += vR * vR + vI * vI;
  }
  if (sqA * sqV <= 1e-24) return { ...result, status: 'UNMATCHED_MODULATION' };
  return {
    ...result,
    status: 'MODULATED_WELCH_MSC',
    gammaSquared: Math.min(1, (crossR * crossR + crossI * crossI) / (sqA * sqV)),
  };
}

export interface AliasCandidate extends AudioCandidate {
  foldIndex: number;
  foldSign: 1 | -1;
  basebandHz: number;
  stroboscopicLocked: boolean;
  exposureMtf: number | null;
  exactOpticalPower: number | null;
}
export interface AliasResolution {
  status: 'OPTICAL_NOT_DETECTED' | 'NO_AUDIO_OPTICAL_BASEBAND_MATCH' | 'STROBOSCOPIC_DC_LOCK' |
    'EXPOSURE_NULL_PROXIMITY' | 'EXPOSURE_UNKNOWN' | 'AMBIGUOUS_ALIAS_CANDIDATES' | 'OPTICAL_AUDIO_MISMATCH' |
    'INSUFFICIENT_ASSOCIATION' | 'SUB_NYQUIST_RESOLVED' | 'AUDIO_GUIDED_SUPER_NYQUIST_LOCKED' |
    'CONDITIONAL_STATIONARY_TONE_MATCH';
  opticalBasebandHz: number | null;
  conditionalFrequencyHz: number | null;
  selected: AliasCandidate | null;
  candidates: AliasCandidate[];
  association: Association | null;
  fit: ToneFit | null;
}

export function sinc(x: number): number {
  return Math.abs(x) < 1e-8 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

export function resolveAlias(
  trace: SignalTrace, spectrum: SpectrumAnalysis, audio: AcousticInput | null, exposureMs?: number | null, channel = 0,
  preparedSpectrum?: AudioSpectrum,
): AliasResolution {
  const { frequencyHz, sampleRateHz } = spectrum;
  const t = trace.timestampsUs;
  const origin = t[0];
  const duration = (t[t.length - 1] - origin) / 1e6;
  const result: AliasResolution = {
    status: 'OPTICAL_NOT_DETECTED', opticalBasebandHz: frequencyHz, conditionalFrequencyHz: null,
    selected: null, candidates: [], association: null, fit: null,
  };
  if (!sampleRateHz || !(duration > 0)) return result;
  const acoustic = preparedSpectrum ?? audioSpectrum(audio, channel, { startUs: origin, endUs: t[t.length - 1] });
  const hasExposure = exposureMs != null && Number.isFinite(exposureMs) && exposureMs > 0;
  result.candidates = acoustic.candidates.map((candidate) => {
    const foldIndex = Math.round(candidate.frequencyHz / sampleRateHz);
    const diff = candidate.frequencyHz - foldIndex * sampleRateHz;
    return {
      ...candidate, foldIndex, foldSign: diff < 0 ? -1 : 1, basebandHz: Math.abs(diff),
      stroboscopicLocked: Math.abs(diff) < 0.5 / duration,
      exposureMtf: hasExposure ? sinc(candidate.frequencyHz * exposureMs! / 1000) : null,
      exactOpticalPower: null,
    };
  });
  if (frequencyHz == null) {
    if (result.candidates.some((candidate) => candidate.stroboscopicLocked)) result.status = 'STROBOSCOPIC_DC_LOCK';
    return result;
  }
  const matched = result.candidates.filter((candidate) => Math.abs(candidate.basebandHz - frequencyHz) <= 1.5 / duration);
  if (!matched.length) return { ...result, status: 'NO_AUDIO_OPTICAL_BASEBAND_MATCH' };
  if (matched.some((candidate) => candidate.stroboscopicLocked)) return { ...result, status: 'STROBOSCOPIC_DC_LOCK' };
  const nonNull = matched.filter((candidate) => candidate.exposureMtf === null || Math.abs(candidate.exposureMtf) >= 0.15);
  if (!nonNull.length) return { ...result, status: 'EXPOSURE_NULL_PROXIMITY' };
  if (matched.length > 1 && spectrum.uniformGrid) return { ...result, status: 'AMBIGUOUS_ALIAS_CANDIDATES' };
  const fits = nonNull.map((candidate) => {
    const fit = fitTone(trace, candidate.frequencyHz, origin);
    candidate.exactOpticalPower = fit?.power ?? null;
    return { candidate, fit };
  }).sort((a, b) => (b.fit?.power ?? 0) - (a.fit?.power ?? 0));
  const best = fits[0];
  if (!best.fit || best.fit.power < (spectrum.selected?.power ?? 0) * 0.80) {
    return { ...result, status: 'OPTICAL_AUDIO_MISMATCH' };
  }
  if (fits.length > 1 && best.fit.power - (fits[1].fit?.power ?? 0) < 0.10) {
    return { ...result, status: 'AMBIGUOUS_ALIAS_CANDIDATES' };
  }
  const chosen = best.candidate;
  const superNyquist = chosen.frequencyHz > sampleRateHz / 2;
  if (superNyquist && !hasExposure) return { ...result, status: 'EXPOSURE_UNKNOWN' };
  const segments = prepareWelchAudio(t, audio, chosen.frequencyHz, chosen.basebandHz, channel);
  const optical = segments.segments.map(({ startIndex, endIndexExclusive }) => {
    const times: number[] = [];
    const values: number[] = [];
    const weights: number[] = [];
    const window = hann(endIndexExclusive - startIndex);
    for (let i = startIndex; i < endIndexExclusive; i++) {
      if (trace.valid && !trace.valid[i]) continue;
      times.push(t[i]);
      values.push(trace.values[i]);
      weights.push(window[i - startIndex]);
    }
    if (times.length < 0.80 * window.length) return null;
    return prepareToneWithNullWeights(times, values, chosen.frequencyHz, origin, weights);
  });
  const association = evaluateWelch(segments, optical);
  result.association = association;
  if (association.status === 'STATIONARY_TONE_FREQUENCY_MATCH_ONLY' &&
    (association.opticalAmplitudeCv ?? Infinity) < 0.08) {
    return { ...result, status: 'CONDITIONAL_STATIONARY_TONE_MATCH', selected: chosen, fit: best.fit,
      conditionalFrequencyHz: chosen.frequencyHz };
  }
  if (association.status === 'UNMATCHED_MODULATION' || association.status === 'STATIONARY_TONE_FREQUENCY_MATCH_ONLY' ||
    (association.gammaSquared !== null && association.gammaSquared < (association.threshold ?? 1))) {
    return { ...result, status: 'OPTICAL_AUDIO_MISMATCH' };
  }
  if (association.status !== 'MODULATED_WELCH_MSC') return { ...result, status: 'INSUFFICIENT_ASSOCIATION' };
  return {
    ...result, status: superNyquist ? 'AUDIO_GUIDED_SUPER_NYQUIST_LOCKED' : 'SUB_NYQUIST_RESOLVED',
    conditionalFrequencyHz: chosen.frequencyHz, selected: chosen, fit: best.fit,
  };
}
