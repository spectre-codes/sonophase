import type { Metric, SecondaryOpticalSummary } from '../contracts.product'
import { analyzeSecondarySpectrum } from '../dsp/spectral/secondary'
import type { RegionAnalysis } from './analyze'
import { projectTrace } from './phase'

export function secondaryUnavailable(
  regionId: string, reason: 'INVALID_TIMING_OR_SUPPORT' | 'REPEATED_FRAMES_DETECTED',
  originPtsUs: number | null, observedCount = 0
): SecondaryOpticalSummary {
  return { regionId, status: 'DISCOVERY_ONLY', reason, originPtsUs, observedCount, discoveredHz: null,
    noToneP: null, primaryOnlyP: null, jointBootstrapRetained: 0, metricIds: null }
}

/** Only the tested two-mode frequency interval is promoted. Single-mode phasor fields remain independent. */
export function estimateSecondaryOptical(region: RegionAnalysis, signal?: AbortSignal) {
  const { modes, noise: _noise, ...assessment } =
    analyzeSecondarySpectrum(projectTrace(region.corrected, region.projection), { signal })
  const { id: regionId } = region
  const metricIds = assessment.status === 'SUPPORTED' && modes
    ? [regionId + '.nested-primary', regionId + '.nested-secondary'] as const : null
  const summary: SecondaryOpticalSummary = { ...assessment, regionId, metricIds }
  const metrics: Metric[] = modes && metricIds ? modes.map((mode, index) => ({
    id: metricIds[index], region: regionId, kind: 'frequency', unit: 'Hz', value: mode.frequencyHz,
    interpretation: 'optical-baseband', reason: null, interval95: mode.nominalJoint95Hz,
    systematicDeg: null, uncertaintyMethod: 'NESTED_JOINT'
  })) : []
  return { summary, metrics }
}
