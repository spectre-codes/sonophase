export interface SignalTrace {
  timestampsUs: ArrayLike<number>;
  values: ArrayLike<number>;
  valid?: ArrayLike<number>;
}

export interface ToneFit {
  frequencyHz: number;
  originPtsUs: number;
  real: number;
  imag: number;
  amplitude: number;
  phaseRadians: number;
  residualRms: number;
  power: number;
  fitted: Float64Array;
  residual: Float64Array;
}

export interface TraceData {
  timestampsUs: Float64Array;
  values: Float64Array;
  sampleRateHz: number;
  durationSeconds: number;
  maxIntervalErrorFraction: number;
  uniformGrid: boolean;
  negativeLagsSupported: boolean;
  maxGapPeriods: number;
}

export function cleanTrace(trace: SignalTrace): TraceData | null {
  const n = trace.timestampsUs.length;
  if (n !== trace.values.length || (trace.valid && trace.valid.length !== n) || n < 4) return null;
  const timestampsUs: number[] = [];
  const values: number[] = [];
  for (let i = 0; i < n; i++) {
    const pts = trace.timestampsUs[i];
    if (!Number.isSafeInteger(pts) || (i && pts <= trace.timestampsUs[i - 1])) return null;
    if (trace.valid && !trace.valid[i]) continue;
    const value = trace.values[i];
    if (!Number.isFinite(value)) return null;
    timestampsUs.push(pts);
    values.push(value);
  }
  if (timestampsUs.length < 4) return null;
  const intervals = timestampsUs.slice(1).map((pts, i) => pts - timestampsUs[i]);
  const sorted = intervals.slice().sort((a, b) => a - b);
  const midpoint = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[midpoint] : (sorted[midpoint - 1] + sorted[midpoint]) / 2;
  const durationUs = timestampsUs.at(-1)! - timestampsUs[0];
  const maxIntervalErrorFraction = intervals.reduce((max, dt) => Math.max(max, Math.abs(dt / median - 1)), 0);
  const uniformGrid = maxIntervalErrorFraction <= 0.05;
  const periodUs = uniformGrid ? durationUs / intervals.length : median;
  return {
    timestampsUs: Float64Array.from(timestampsUs),
    values: Float64Array.from(values),
    sampleRateHz: 1e6 / periodUs,
    durationSeconds: durationUs / 1e6,
    maxIntervalErrorFraction,
    uniformGrid,
    negativeLagsSupported: maxIntervalErrorFraction <= 0.001,
    maxGapPeriods: sorted.at(-1)! / median,
  };
}

export interface TrendBasis {
  intercept: Float64Array;
  linear: Float64Array;
  rootWeight: Float64Array;
}

export interface ToneBasis extends TrendBasis {
  cosine: Float64Array;
  sine: Float64Array;
  cosineNorm: number;
  sineNorm: number;
  sineOnCosine: number;
}

export function dot(left: ArrayLike<number>, right: ArrayLike<number>): number {
  let value = 0;
  for (let i = 0; i < left.length; i++) value += left[i] * right[i];
  return value;
}

export function makeTrendBasis(timestampsUs: ArrayLike<number>, weights?: ArrayLike<number>): TrendBasis | null {
  const n = timestampsUs.length;
  if (n < 4 || (weights && weights.length !== n)) return null;
  const rootWeight = weights ? Float64Array.from(weights, (w) => Math.sqrt(w)) : new Float64Array(n).fill(1);
  const weightNorm = Math.sqrt(dot(rootWeight, rootWeight));
  if (!(weightNorm > 0)) return null;
  const intercept = rootWeight.map((value) => value / weightNorm);
  const duration = timestampsUs[n - 1] - timestampsUs[0];
  if (!(duration > 0)) return null;
  const linear = Float64Array.from(timestampsUs, (pts, i) =>
    ((pts - timestampsUs[0]) / duration - 0.5) * rootWeight[i],
  );
  const offset = dot(linear, intercept);
  for (let i = 0; i < n; i++) linear[i] -= offset * intercept[i];
  const norm = Math.sqrt(dot(linear, linear));
  if (!(norm > 1e-8)) return null;
  for (let i = 0; i < n; i++) linear[i] /= norm;
  return { intercept, linear, rootWeight };
}

export function orthogonalizeTrend(values: Float64Array, trend: TrendBasis): void {
  const a = dot(values, trend.intercept);
  const b = dot(values, trend.linear);
  for (let i = 0; i < values.length; i++) values[i] -= a * trend.intercept[i] + b * trend.linear[i];
}

export function makeToneBasis(
  timestampsUs: ArrayLike<number>,
  frequencyHz: number,
  originPtsUs: number,
  weights?: ArrayLike<number>,
  trend = makeTrendBasis(timestampsUs, weights),
): ToneBasis | null {
  if (!trend || !Number.isFinite(frequencyHz) || frequencyHz <= 0 || !Number.isFinite(originPtsUs)) return null;
  const n = timestampsUs.length;
  const cosine = new Float64Array(n);
  const sine = new Float64Array(n);
  const omegaUs = 2 * Math.PI * frequencyHz / 1e6;
  for (let i = 0; i < n; i++) {
    const phase = omegaUs * (timestampsUs[i] - originPtsUs);
    cosine[i] = Math.cos(phase) * trend.rootWeight[i];
    sine[i] = Math.sin(phase) * trend.rootWeight[i];
  }
  orthogonalizeTrend(cosine, trend);
  orthogonalizeTrend(sine, trend);
  const cosineNorm = Math.sqrt(dot(cosine, cosine));
  if (!(cosineNorm > 1e-4 * Math.sqrt(n))) return null;
  for (let i = 0; i < n; i++) cosine[i] /= cosineNorm;
  const sineOnCosine = dot(sine, cosine);
  for (let i = 0; i < n; i++) sine[i] -= sineOnCosine * cosine[i];
  const sineNorm = Math.sqrt(dot(sine, sine));
  if (!(sineNorm > 1e-4 * Math.sqrt(n))) return null;
  for (let i = 0; i < n; i++) sine[i] /= sineNorm;
  return { ...trend, cosine, sine, cosineNorm, sineNorm, sineOnCosine };
}

export function prepareToneWithNullWeights(
  timestampsUs: ArrayLike<number>,
  values: ArrayLike<number>,
  frequencyHz: number,
  originPtsUs: number,
  weights?: ArrayLike<number>,
): { real: number; imag: number; condition: number } | null {
  const basis = makeToneBasis(timestampsUs, frequencyHz, originPtsUs, weights);
  if (!basis || values.length !== timestampsUs.length) return null;
  let dc = 0;
  let ds = 0;
  for (let i = 0; i < values.length; i++) {
    const weighted = values[i] * basis.rootWeight[i];
    dc += weighted * basis.cosine[i];
    ds += weighted * basis.sine[i];
  }
  const b = ds / basis.sineNorm;
  const a = (dc - b * basis.sineOnCosine) / basis.cosineNorm;
  return { real: a, imag: -b, condition: Math.min(basis.cosineNorm, basis.sineNorm) / Math.sqrt(values.length) };
}

export function fitToneData(
  timestampsUs: Float64Array,
  values: Float64Array,
  frequencyHz: number,
  originPtsUs = timestampsUs[0],
): ToneFit | null {
  const basis = makeToneBasis(timestampsUs, frequencyHz, originPtsUs);
  if (!basis) return null;
  const dc = dot(values, basis.cosine);
  const ds = dot(values, basis.sine);
  const b = ds / basis.sineNorm;
  const a = (dc - b * basis.sineOnCosine) / basis.cosineNorm;
  const offset = dot(values, basis.intercept);
  const slope = dot(values, basis.linear);
  const detrended = values.slice();
  orthogonalizeTrend(detrended, basis);
  const total = dot(detrended, detrended);
  const fitted = values.map((_, i) =>
    offset * basis.intercept[i] + slope * basis.linear[i] + dc * basis.cosine[i] + ds * basis.sine[i],
  );
  const residual = values.map((value, i) => value - fitted[i]);
  return {
    frequencyHz,
    originPtsUs,
    real: a,
    imag: -b,
    amplitude: Math.hypot(a, b),
    phaseRadians: Math.atan2(-b, a),
    residualRms: Math.sqrt(dot(residual, residual) / residual.length),
    power: total ? Math.min(1, (dc * dc + ds * ds) / total) : 0,
    fitted,
    residual,
  };
}

export function fitTone(trace: SignalTrace, frequencyHz: number, originPtsUs?: number): ToneFit | null {
  const data = cleanTrace(trace);
  return data ? fitToneData(data.timestampsUs, data.values, frequencyHz, originPtsUs) : null;
}

export function hann(length: number): Float64Array {
  return Float64Array.from({ length }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (length - 1)));
}
