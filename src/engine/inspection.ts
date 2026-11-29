import type { PhaseMode } from '../contracts.product'
import type { Rect } from '../types'
import type { SpatialField } from '../dsp/field'
import type { SolvedAnalysis } from './analyze'

export interface CandidateInfo {
  readonly id: string
  readonly regionId: string
  readonly frequencyHz: number
  readonly mode: PhaseMode
  readonly status: 'MEASURED' | 'CONDITIONAL' | 'DISCOVERY_ONLY'
}

export type FieldLayer =
  | 'validMask' | 'renderMask' | 'projectedAmpPx' | 'projectedPhaseRad' | 'amplitudeSigmaPx'
  | 'coherenceMap' | 'coherenceValidMask' | 'uxRealPx' | 'uxImagPx' | 'uyRealPx' | 'uyImagPx'

export interface FieldTile {
  readonly revision: number
  readonly layer: FieldLayer
  readonly bounds: Rect
  readonly unit: 'analysis-px' | 'rad' | 'ratio' | 'mask'
  readonly values: Uint8Array | Float32Array
}

const fieldUnits: Record<FieldLayer, FieldTile['unit']> = {
  validMask: 'mask', renderMask: 'mask', projectedAmpPx: 'analysis-px', projectedPhaseRad: 'rad',
  amplitudeSigmaPx: 'analysis-px', coherenceMap: 'ratio', coherenceValidMask: 'mask',
  uxRealPx: 'analysis-px', uxImagPx: 'analysis-px', uyRealPx: 'analysis-px', uyImagPx: 'analysis-px'
}

export function buildCandidateCatalog(result: SolvedAnalysis, regionId?: string): CandidateInfo[] {
  const candidates: CandidateInfo[] = []
  for (const region of result.regions) {
    if (regionId !== undefined && region.id !== regionId) continue
    const optical = result.summary.metrics.find(metric => metric.id === region.id + '.frequency')
    if (optical?.value != null) candidates.push({ id: optical.id, regionId: region.id, frequencyHz: optical.value,
      mode: 'optical-baseband', status: 'MEASURED' })
    const audio = result.summary.metrics.find(metric => metric.id === region.id + '.conditional-frequency')
    if (audio?.value != null) candidates.push({ id: audio.id, regionId: region.id, frequencyHz: audio.value,
      mode: 'conditional-audio', status: 'CONDITIONAL' })
    for (const [index, candidate] of region.spectrum.candidates.entries()) {
      if (optical?.value != null && candidate.detected) continue
      candidates.push({ id: region.id + '.discovery.' + index, regionId: region.id,
        frequencyHz: candidate.frequencyHz, mode: 'optical-baseband', status: 'DISCOVERY_ONLY' })
    }
  }
  return candidates
}

export function copyFieldTile(field: SpatialField, revision: number, layer: FieldLayer, bounds: Rect): FieldTile | null {
  const { x, y, width, height } = bounds
  if (!Object.hasOwn(fieldUnits, layer) || ![x, y, width, height].every(Number.isSafeInteger) ||
      x < 0 || y < 0 || width < 1 || height < 1 || width > 128 || height > 128 ||
      x + width > field.width || y + height > field.height) throw new RangeError('INVALID_FIELD_TILE')
  const source = field[layer]
  if (!source) return null
  const values = source instanceof Uint8Array ? new Uint8Array(width * height) : new Float32Array(width * height)
  for (let row = 0; row < height; row++) {
    const start = (y + row) * field.width + x
    values.set(source.subarray(start, start + width), row * width)
  }
  return { revision, layer, bounds: { x, y, width, height }, unit: fieldUnits[layer], values }
}
