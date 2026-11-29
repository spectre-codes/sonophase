import type { StabilizationResult } from '../stabilization/index.js';
import type { OpticalBatch } from '../tracking/index.js';

/** Linear coefficient operators from a weighted, reorthogonalized QR design. */
function design(
  timestampsUs: Float64Array, start: number, end: number, originUs: number, fHz: number, hann: boolean,
): { operators: Float64Array[]; noiseGain: number; sumWeight: number } | null {
  const n = end - start;
  if (n < 8) return null;
  const span = timestampsUs[end - 1] - timestampsUs[start];
  if (!(span > 0)) return null;
  const columns = Array.from({ length: 4 }, () => new Float64Array(n));
  const sqrtWeight = new Float64Array(n);
  let sumWeight = 0;
  for (let j = 0; j < n; j++) {
    const t = timestampsUs[start + j];
    const phase = 2 * Math.PI * 1e-6 * fHz * (t - originUs);
    const weight = hann ? 0.5 * (1 - Math.cos(2 * Math.PI * j / (n - 1))) : 1;
    sumWeight += weight;
    const root = Math.sqrt(weight);
    sqrtWeight[j] = root;
    columns[0][j] = root;
    columns[1][j] = root * ((t - timestampsUs[start]) / span - 0.5);
    columns[2][j] = root * Math.cos(phase);
    columns[3][j] = root * Math.sin(phase);
  }
  const upper = Array.from({ length: 4 }, () => new Float64Array(4));
  for (let col = 0; col < 4; col++) {
    const vector = columns[col];
    for (let pass = 0; pass < 2; pass++) {
      for (let prior = 0; prior < col; prior++) {
        let dot = 0;
        for (let i = 0; i < n; i++) dot += columns[prior][i] * vector[i];
        upper[prior][col] += dot;
        for (let i = 0; i < n; i++) vector[i] -= dot * columns[prior][i];
      }
    }
    const norm = Math.sqrt(vector.reduce((sum, value) => sum + value ** 2, 0));
    if (norm < Math.sqrt(sumWeight) * 1e-3) return null;
    upper[col][col] = norm;
    for (let i = 0; i < n; i++) vector[i] /= norm;
  }
  const operators = Array.from({ length: 4 }, () => new Float64Array(n));
  let realEnergy = 0;
  let imagEnergy = 0;
  for (let i = 0; i < n; i++) {
    for (let k = 3; k >= 0; k--) {
      let value = columns[k][i] * sqrtWeight[i];
      for (let j = k + 1; j < 4; j++) value -= upper[k][j] * operators[j][i];
      operators[k][i] = value / upper[k][k];
    }
    realEnergy += operators[2][i] ** 2;
    imagEnergy += operators[3][i] ** 2;
  }
  return { operators, noiseGain: Math.max(realEnergy, imagEnergy), sumWeight };
}

export interface TemporalField {
  mean: Float64Array;
  real: Float64Array;
  imag: Float64Array;
  coefficientVariance: Float64Array;
  valid: Uint8Array;
}

export function makeTemporalWorkspace(count: number) {
  const array = () => new Float64Array(count);
  return { mean: array(), trend: array(), real: array(), sine: array(), coefficientVariance: array(),
    valid: new Uint8Array(count), projection: [array(), array(), array(), array()] };
}

export function regressPixels(
  batch: OpticalBatch, frequencyHz: number, originUs: number, start: number, end: number,
  hann: boolean, stabilization?: StabilizationResult, signal?: AbortSignal,
  workspace = makeTemporalWorkspace(batch.width * batch.height),
): TemporalField | null {
  const { width, height, lumaPixels, timestampsUs } = batch;
  const basis = design(timestampsUs, start, end, originUs, frequencyHz, hann);
  if (!basis) return null;
  const count = width * height;
  const { mean, trend, real, sine, coefficientVariance, valid, projection } = workspace;
  for (const layer of [mean, trend, real, sine, coefficientVariance, ...projection]) layer.fill(0);
  valid.fill(1);
  const span = timestampsUs[end - 1] - timestampsUs[start];
  const [offsetOperator, trendOperator, realOperator, sineOperator] = basis.operators;
  for (let j = 0; j < end - start; j++) {
    signal?.throwIfAborted();
    const i = start + j;
    const offset = i * count;
    const dx = stabilization?.mode === 'CORRECTED' ? stabilization.dxPx[i] : 0;
    const dy = stabilization?.mode === 'CORRECTED' ? stabilization.dyPx[i] : 0;
    const floorX = Math.floor(dx);
    const floorY = Math.floor(dy);
    const tx = dx - floorX;
    const ty = dy - floorY;
    const w = hann ? 0.5 * (1 - Math.cos(2 * Math.PI * j / (end - start - 1))) : 1;
    const time = timestampsUs[i];
    const t = (time - timestampsUs[start]) / span - 0.5;
    const angle = 2 * Math.PI * 1e-6 * frequencyHz * (time - originUs);
    const wc = w * Math.cos(angle);
    const ws = w * Math.sin(angle);
    const co = offsetOperator[j];
    const ct = trendOperator[j];
    const cr = realOperator[j];
    const cs = sineOperator[j];
    for (let y = 0; y < height; y++) {
      const sy = y + floorY;
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        if (!valid[p]) continue;
        const sx = x + floorX;
        let value = lumaPixels[offset + p];
        if (dx || dy) {
          if (sy < 0 || sx < 0 || sy + Number(ty > 0) >= height || sx + Number(tx > 0) >= width) {
            valid[p] = 0;
            continue;
          }
          const a = offset + sy * width + sx;
          const b = a + Number(ty > 0) * width;
          const xStep = Number(tx > 0);
          const top = lumaPixels[a] + tx * (lumaPixels[a + xStep] - lumaPixels[a]);
          const bottom = lumaPixels[b] + tx * (lumaPixels[b + xStep] - lumaPixels[b]);
          value = top + ty * (bottom - top);
        }
        mean[p] += co * value;
        trend[p] += ct * value;
        real[p] += cr * value;
        sine[p] += cs * value;
        coefficientVariance[p] += w * value ** 2;
        projection[0][p] += w * value;
        projection[1][p] += w * t * value;
        projection[2][p] += wc * value;
        projection[3][p] += ws * value;
      }
    }
  }
  for (let p = 0; p < count; p++) {
    const explained = mean[p] * projection[0][p] + trend[p] * projection[1][p] +
      real[p] * projection[2][p] + sine[p] * projection[3][p];
    const residualVariance = Math.max(0, coefficientVariance[p] - explained) / Math.max(1, basis.sumWeight - 4);
    coefficientVariance[p] = residualVariance * basis.noiseGain;
    sine[p] = -sine[p];
  }
  return { mean, real, imag: sine, coefficientVariance, valid };
}
