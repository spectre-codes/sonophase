import { trackRegion, type OpticalBatch, type PixelBounds, type TrackTrace } from '../tracking/index.js';

interface StabilizationBase {
  usableFrames: number;
  maxHalfDisagreementPx: number | null;
  rmsHalfDisagreementPx: number | null;
}

export type StabilizationResult = StabilizationBase & (
  | { mode: 'OFF'; dxPx: null; dyPx: null; rejectionReason: null }
  | { mode: 'CORRECTED'; dxPx: Float64Array; dyPx: Float64Array; rejectionReason: null }
  | { mode: 'REJECTED'; dxPx: null; dyPx: null; rejectionReason:
    'STATIC_ANCHOR_CONTAMINATED' | 'ANCHOR_OVERLAPS_PROBE' | 'LOW_TEXTURE_CONTRAST' | 'ANCHOR_TRACKING_FAILED';
    failedFrame: number | null }
);

function overlaps(a: PixelBounds, b: PixelBounds): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Independent halves must agree on both components throughout the requested window. */
export function stabilizeAnchor(
  batch: OpticalBatch, bounds: PixelBounds | null, probeBounds: readonly PixelBounds[] = [], signal?: AbortSignal,
): StabilizationResult {
  const empty = { dxPx: null, dyPx: null, maxHalfDisagreementPx: null, rmsHalfDisagreementPx: null, usableFrames: 0 } as const;
  if (!bounds) return { ...empty, mode: 'OFF', rejectionReason: null };
  if (probeBounds.some(probe => overlaps(bounds, probe))) {
    return { ...empty, mode: 'REJECTED', rejectionReason: 'ANCHOR_OVERLAPS_PROBE', failedFrame: null };
  }
  const split = bounds.width >= bounds.height;
  const half = Math.floor((split ? bounds.width : bounds.height) / 2);
  const a = split ? { ...bounds, width: half } : { ...bounds, height: half };
  const b = split ? { ...bounds, x: bounds.x + half, width: bounds.width - half } :
    { ...bounds, y: bounds.y + half, height: bounds.height - half };
  const first = trackRegion(batch, a, signal);
  const second = trackRegion(batch, b, signal);
  if (first.trackingMode !== '2D_FULL' || second.trackingMode !== '2D_FULL') {
    return { ...empty, mode: 'REJECTED', rejectionReason: 'LOW_TEXTURE_CONTRAST', failedFrame: 0 };
  }
  const count = batch.timestampsUs.length;
  const dxPx = new Float64Array(count);
  const dyPx = new Float64Array(count);
  let maxHalfDisagreementPx = 0;
  let sumSquared = 0;
  for (let i = 0; i < count; i++) {
    if (!first.valid[i] || !second.valid[i]) {
      return { ...empty, mode: 'REJECTED', rejectionReason: 'ANCHOR_TRACKING_FAILED', failedFrame: i, usableFrames: i };
    }
    const distance = Math.hypot(first.dxPx[i] - second.dxPx[i], first.dyPx[i] - second.dyPx[i]);
    maxHalfDisagreementPx = Math.max(maxHalfDisagreementPx, distance);
    sumSquared += distance ** 2;
    if (distance > 0.15) {
      return {
        ...empty, mode: 'REJECTED', rejectionReason: 'STATIC_ANCHOR_CONTAMINATED', failedFrame: i,
        maxHalfDisagreementPx, rmsHalfDisagreementPx: Math.sqrt(sumSquared / (i + 1)), usableFrames: i,
      };
    }
    dxPx[i] = (first.dxPx[i] + second.dxPx[i]) / 2;
    dyPx[i] = (first.dyPx[i] + second.dyPx[i]) / 2;
  }
  return {
    mode: 'CORRECTED', dxPx, dyPx, maxHalfDisagreementPx,
    rmsHalfDisagreementPx: Math.sqrt(sumSquared / count), usableFrames: count, rejectionReason: null,
  };
}

/** Preserve raw observations and keep an aperture correction inside the observed normal. */
export function correctTrace(trace: TrackTrace, stabilization: StabilizationResult): TrackTrace {
  if (stabilization.mode !== 'CORRECTED') return trace;
  if (trace.dxPx.length !== stabilization.dxPx.length) throw new RangeError('Anchor and probe windows differ');
  const dxPx = trace.dxPx.slice();
  const dyPx = trace.dyPx.slice();
  const axis = trace.trackingMode === '1D_APERTURE_NORMAL' ? trace.principalAxisUnit : null;
  for (let i = 0; i < trace.valid.length; i++) {
    if (!trace.valid[i]) continue;
    const x = stabilization.dxPx[i];
    const y = stabilization.dyPx[i];
    if (axis) {
      const normal = x * axis[0] + y * axis[1];
      dxPx[i] -= normal * axis[0];
      dyPx[i] -= normal * axis[1];
    } else {
      dxPx[i] -= x;
      dyPx[i] -= y;
    }
  }
  return { ...trace, dxPx, dyPx };
}
