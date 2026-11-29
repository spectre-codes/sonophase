import type { AnalysisSummary, Comparison } from '../contracts.product'
import { analysisQuality } from './context'

export const suggestions = {
  CHECK_ANALYSIS_TIMING: 'Would confirming the recording timestamps narrow the timing uncertainty?',
  REVIEW_REGION_SUPPORT: 'Would reviewing the tracked region and its usable frames clarify measurement support?',
  REVIEW_FREQUENCY_INTERPRETATION: 'Would reviewing the observed baseband and conditional candidate clarify the frequency interpretation?',
  REVIEW_PHASE_BOUNDS: 'Would comparing the nominal interval with the rolling-shutter bound clarify the phase result?',
  REVIEW_SHARED_EXCITATION: 'The measured association is compatible with shared excitation.',
  REVIEW_COMPARISON_ASSUMPTIONS: 'Would reviewing acquisition independence and matching measurement conventions clarify the comparison?',
  REPORT_LIMITATIONS: 'Include the inference assumptions and remaining evidence limits in the report.'
} as const

export type SuggestionCode = keyof typeof suggestions
export const suggestionCodes = Object.keys(suggestions) as SuggestionCode[]
export interface AnalyticalGuidance {
  readonly origin: 'deterministic'
  readonly code: SuggestionCode
  readonly revision: number | null
  readonly regionId: string | null
  readonly text: string
}

/** Region guidance is derived from a typed measurement failure and refers only to an existing probe. */
export function buildAnalysisGuidance(analyses: readonly AnalysisSummary[], comparison: Comparison | null): AnalyticalGuidance[] {
  const output: AnalyticalGuidance[] = []
  const add = (code: SuggestionCode, revision: number | null, regionId: string | null = null) =>
    output.push({ origin: 'deterministic', code, revision, regionId, text: suggestions[code] })
  for (const analysis of analyses.slice(0, 2)) {
    const flags = analysisQuality(analysis)
    if (flags.includes('TIMING_ASSUMED') || analysis.metrics.some(metric => metric.reason === 'TIMESTAMP_GAPS')) {
      add('CHECK_ANALYSIS_TIMING', analysis.revision)
    }
    for (const region of analysis.settings.regions.filter(region => region.role === 'probe')) {
      if (analysis.metrics.some(metric => metric.region === region.id && metric.kind === 'frequency' && metric.value === null)) {
        add('REVIEW_REGION_SUPPORT', analysis.revision, region.id)
      }
    }
    if (flags.includes('CONDITIONAL_FREQUENCY')) add('REVIEW_FREQUENCY_INTERPRETATION', analysis.revision)
    if (flags.includes('PHASE_SYSTEMATIC')) add('REVIEW_PHASE_BOUNDS', analysis.revision)
    if (analysis.metrics.some(metric => metric.kind === 'association' && metric.value !== null)) add('REVIEW_SHARED_EXCITATION', analysis.revision)
  }
  if (comparison !== null) add('REVIEW_COMPARISON_ASSUMPTIONS', null)
  if (analyses.length > 0) add('REPORT_LIMITATIONS', null)
  return output.slice(0, 40)
}
