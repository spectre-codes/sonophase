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
  readonly fieldEligible: boolean
}

export type FieldLayer =
  | 'validMask' | 'renderMask' | 'projectedAmpPx' | 'projectedPhaseRad' | 'amplitudeSigmaPx'
  | 'coherenceMap' | 'coherenceValidMask' | 'coherenceThresholds'
  | 'uxRealPx' | 'uxImagPx' | 'uyRealPx' | 'uyImagPx' | 'directionX' | 'directionY'

export interface FieldTile {
  readonly revision: number
  readonly layer: FieldLayer
  readonly bounds: Rect
  readonly unit: 'analysis-px' | 'rad' | 'ratio' | 'mask' | 'unit-vector'
  readonly values: Uint8Array | Float32Array
}

const fieldUnits: Record<FieldLayer, FieldTile['unit']> = {
  validMask: 'mask', renderMask: 'mask', projectedAmpPx: 'analysis-px', projectedPhaseRad: 'rad',
  amplitudeSigmaPx: 'analysis-px', coherenceMap: 'ratio', coherenceValidMask: 'mask',
  coherenceThresholds: 'ratio', directionX: 'unit-vector', directionY: 'unit-vector',
  uxRealPx: 'analysis-px', uxImagPx: 'analysis-px', uyRealPx: 'analysis-px', uyImagPx: 'analysis-px'
}

export function buildCandidateCatalog(result: SolvedAnalysis, regionId?: string): CandidateInfo[] {
  const candidates: CandidateInfo[] = []
  for (const region of result.regions) {
    if (regionId !== undefined && region.id !== regionId) continue
    const optical = result.summary.metrics.find(metric => metric.id === region.id + '.frequency')
    if (optical?.value != null) candidates.push({ id: optical.id, regionId: region.id, frequencyHz: optical.value,
      mode: 'optical-baseband', status: 'MEASURED', fieldEligible: true })
    const audio = result.summary.metrics.find(metric => metric.id === region.id + '.conditional-frequency')
    if (audio?.value != null) candidates.push({ id: audio.id, regionId: region.id, frequencyHz: audio.value,
      mode: 'conditional-audio', status: 'CONDITIONAL', fieldEligible: true })
    for (const [index, candidate] of region.spectrum.candidates.entries()) {
      if (optical?.value != null && candidate.detected) continue
      candidates.push({ id: region.id + '.discovery.' + index, regionId: region.id,
        frequencyHz: candidate.frequencyHz, mode: 'optical-baseband', status: 'DISCOVERY_ONLY', fieldEligible: false })
    }
  }
  const secondary = result.summary.secondaryOptical
  if (secondary?.metricIds && (regionId === undefined || secondary.regionId === regionId)) {
    for (const id of secondary.metricIds) {
      const metric = result.summary.metrics.find(item => item.id === id)
      if (metric?.value != null) candidates.push({ id, regionId: secondary.regionId, frequencyHz: metric.value,
        mode: 'optical-baseband', status: 'MEASURED', fieldEligible: false })
    }
  }
  return candidates
}

export function copyFieldTile(field: SpatialField, revision: number, layer: FieldLayer, bounds: Rect): FieldTile | null {
  const { x, y, width, height } = bounds
  if (!Object.hasOwn(fieldUnits, layer) || ![x, y, width, height].every(Number.isSafeInteger) ||
      x < 0 || y < 0 || width < 1 || height < 1 || width > 128 || height > 128 ||
      x + width > field.width || y + height > field.height) throw new RangeError('INVALID_FIELD_TILE')
  if (layer === 'directionX' || layer === 'directionY') {
    const axis = layer === 'directionX' ? 0 : 1
    const values = new Float32Array(width * height)
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        values[row * width + column] = field.directionXY[2 * ((y + row) * field.width + x + column) + axis]
      }
    }
    return { revision, layer, bounds: { x, y, width, height }, unit: fieldUnits[layer], values }
  }
  const source = field[layer]
  if (!source) return null
  const values = source instanceof Uint8Array ? new Uint8Array(width * height) : new Float32Array(width * height)
  for (let row = 0; row < height; row++) {
    const start = (y + row) * field.width + x
    values.set(source.subarray(start, start + width), row * width)
  }
  return { revision, layer, bounds: { x, y, width, height }, unit: fieldUnits[layer], values }
}

export interface RegionPlots {
  readonly revision: number
  readonly regionId: string
  readonly timestampsUs: Float64Array
  readonly valid: Uint8Array
  readonly dxPx: Float64Array
  readonly dyPx: Float64Array
  readonly projection: readonly [number, number] | null
  readonly model: {
    readonly candidateId: string
    readonly frequencyHz: number
    readonly interpretation: PhaseMode
    /** Aligned to presentation timestamps. Invalid observations are NaN. */
    readonly fittedPx: Float64Array
  } | null
  readonly spectrum: {
    readonly frequenciesHz: Float64Array
    readonly power: Float64Array
    readonly scale: 'FRACTION_OF_DETRENDED_VARIANCE'
  }
}

export function copyRegionPlots(result: SolvedAnalysis, regionId: string, candidateId?: string): RegionPlots | null {
  const region = result.regions.find(item => item.id === regionId)
  if (!region) return null
  const requested = candidateId ?? regionId + '.frequency'
  const supported = result.summary.metrics.some(metric => metric.id === requested && metric.region === regionId &&
    metric.kind === 'frequency' && metric.value !== null && metric.reason === null)
  const conditional = requested === regionId + '.conditional-frequency'
  const fit = supported ? (conditional ? region.alias.fit :
    requested === regionId + '.frequency' ? region.spectrum.selected : null) : null
  const { timestampsUs, valid, dxPx, dyPx } = region.corrected
  let model: RegionPlots['model'] = null
  if (fit && valid.reduce((count, x) => count + Number(Boolean(x)), 0) === fit.fitted.length) {
    let sample = 0
    model = { candidateId: requested, frequencyHz: fit.frequencyHz,
      interpretation: conditional ? 'conditional-audio' : 'optical-baseband',
      fittedPx: Float64Array.from(valid, x => x ? fit.fitted[sample++] : NaN) }
  }
  return {
    revision: result.summary.revision, regionId, timestampsUs: timestampsUs.slice(), valid: valid.slice(),
    dxPx: dxPx.slice(), dyPx: dyPx.slice(), projection: region.projection ? [...region.projection] : null,
    model, spectrum: { frequenciesHz: region.spectrum.spectrum.frequenciesHz.slice(), power: region.spectrum.spectrum.power.slice(),
      scale: region.spectrum.spectrum.scale }
  }
}
