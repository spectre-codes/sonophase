import { rollingShutterForPoints, type RollingShutterResult } from './calibration.js';

export interface NodalContour {
  pointsNorm: Array<{ xNorm: number; yNorm: number }>;
  flankingLobePhaseDiffDeg: number;
  minFlankingAmplitudePx: number;
}

interface NodalField {
  width: number;
  height: number;
  projectedAmpPx: Float32Array;
  amplitudeSigmaPx: Float32Array;
  validMask: Uint8Array;
  uxRealPx: Float32Array;
  uxImagPx: Float32Array;
  uyRealPx: Float32Array;
  uyImagPx: Float32Array;
}

interface Flanks {
  phaseDeg: number;
  minAmplitude: number;
}

function flanksFor(
  field: NodalField, x: number, y: number, dx: number, dy: number,
  readout: RollingShutterResult, frequencyHz: number,
): Flanks | null {
  const { width, height, validMask, projectedAmpPx, amplitudeSigmaPx, uxRealPx, uxImagPx, uyRealPx, uyImagPx } = field;
  const center = y * width + x;
  const step = dx + dy * width;
  const centerAmplitude = projectedAmpPx[center];
  if (!(validMask[center - step] && validMask[center + step]) ||
      centerAmplitude > projectedAmpPx[center - step] || centerAmplitude > projectedAmpPx[center + step]) return null;
  for (let distance = 2; distance <= 4; distance++) {
    const aPoint = { x: x - dx * distance, y: y - dy * distance };
    const bPoint = { x: x + dx * distance, y: y + dy * distance };
    if (aPoint.x < 0 || aPoint.y < 0 || bPoint.x >= width || bPoint.y >= height) return null;
    const a = center - step * distance;
    const b = center + step * distance;
    if (!(validMask[a] && validMask[b])) return null;
    const minAmplitude = Math.min(projectedAmpPx[a], projectedAmpPx[b]);
    if (centerAmplitude > 0.35 * minAmplitude ||
        projectedAmpPx[a] <= Math.max(0.015, 3 * amplitudeSigmaPx[a]) ||
        projectedAmpPx[b] <= Math.max(0.015, 3 * amplitudeSigmaPx[b])) continue;
    const uReal = uxRealPx[a] * uxRealPx[b] + uxImagPx[a] * uxImagPx[b];
    const uImag = uxRealPx[a] * uxImagPx[b] - uxImagPx[a] * uxRealPx[b];
    const vReal = uyRealPx[a] * uyRealPx[b] + uyImagPx[a] * uyImagPx[b];
    const vImag = uyRealPx[a] * uyImagPx[b] - uyImagPx[a] * uyRealPx[b];
    const eA = uxRealPx[a] ** 2 + uxImagPx[a] ** 2 + uyRealPx[a] ** 2 + uyImagPx[a] ** 2;
    const eB = uxRealPx[b] ** 2 + uxImagPx[b] ** 2 + uyRealPx[b] ** 2 + uyImagPx[b] ** 2;
    if (Math.hypot(uReal + vReal, uImag + vImag) < 0.85 * Math.sqrt(eA * eB)) continue;
    const correction = rollingShutterForPoints(readout, aPoint, bPoint, frequencyHz, width, height).correctionDeg;
    const difference = Math.atan2(uImag + vImag, uReal + vReal) - correction * Math.PI / 180;
    const phaseDeg = Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference)) * 180 / Math.PI);
    if (phaseDeg >= 145) return { phaseDeg, minAmplitude };
  }
  return null;
}

/** Trace connected paths through supported amplitude minima with significant opposing flanks. */
export function traceNodalContours(
  field: NodalField, readout: RollingShutterResult, frequencyHz: number, signal?: AbortSignal,
): NodalContour[] {
  const { width, height, validMask } = field;
  const candidates = new Map<number, Flanks>();
  for (let y = 1; y < height - 1; y++) {
    signal?.throwIfAborted();
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      if (!validMask[p]) continue;
      const a = flanksFor(field, x, y, 1, 0, readout, frequencyHz);
      const b = flanksFor(field, x, y, 0, 1, readout, frequencyHz);
      const flanks = a && b ? (a.minAmplitude >= b.minAmplitude ? a : b) : a ?? b;
      if (flanks) candidates.set(p, flanks);
    }
  }
  const paths: NodalContour[] = [];
  for (const start of candidates.keys()) {
    const pointsNorm: NodalContour['pointsNorm'] = [];
    let phaseSum = 0;
    let minAmplitude = Infinity;
    let p: number | undefined = start;
    while (p !== undefined) {
      const current: number = p;
      const flank = candidates.get(current)!;
      candidates.delete(current);
      const x = current % width;
      const y = Math.floor(current / width);
      pointsNorm.push({ xNorm: (x + 0.5) / width, yNorm: (y + 0.5) / height });
      phaseSum += flank.phaseDeg;
      minAmplitude = Math.min(minAmplitude, flank.minAmplitude);
      p = [current - 1, current + 1, current - width, current + width,
        current - width - 1, current - width + 1, current + width - 1, current + width + 1]
        .find(next => candidates.has(next));
    }
    if (pointsNorm.length >= 3) {
      paths.push({ pointsNorm, flankingLobePhaseDiffDeg: phaseSum / pointsNorm.length, minFlankingAmplitudePx: minAmplitude });
    }
  }
  return paths;
}
