import type { AnalysisSummary, Comparison, Metric, MetricUnit } from '../contracts.product'
import {
  analysisStatuses, finite, integer, interpretations, items, keys, member, metricKinds, metricReasons,
  metricSemantics, metricUnits, metricValue, outcomes, pair, timingOrigins
} from '../evidence/shape'

export const MAX_PAYLOAD = 1536
const encoder = new TextEncoder()
export const qualityCodes = [
  'TIMING_ASSUMED', 'AUDIO_UNAVAILABLE', 'MOTION_CONFIDENCE_LIMITED', 'CONDITIONAL_FREQUENCY',
  'PHASE_SYSTEMATIC', 'INSUFFICIENT_EVIDENCE'
] as const
export type QualityCode = typeof qualityCodes[number]
export type MetricTuple = readonly [id: string, value: number, unit: MetricUnit]
export type SemanticMetric = readonly [id: string, value: number, unit: MetricUnit, kind: Metric['kind'],
  interpretation: Metric['interpretation'], region: string | null, interval95: Metric['interval95'], systematicDeg: number | null]
type Take = readonly [revision: number, status: AnalysisSummary['status'], timing: AnalysisSummary['timing'], flags: readonly QualityCode[],
  withheld: readonly (typeof metricReasons[number])[]]

export interface SemanticPayload {
  readonly schema: 'sonophase.assist.v2'
  readonly session: string
  readonly takes: readonly Take[]
  readonly metrics: readonly SemanticMetric[]
  readonly comparison: Comparison['outcome'] | null
}

export function analysisQuality(analysis: AnalysisSummary): QualityCode[] {
  const flags: QualityCode[] = []
  if (analysis.timing === 'assumed-period') flags.push('TIMING_ASSUMED')
  if (analysis.limitations.some(value => ['AUDIO_ABSENT', 'AUDIO_UNSUPPORTED', 'AUDIO_WINDOW_UNAVAILABLE'].includes(value))) {
    flags.push('AUDIO_UNAVAILABLE')
  }
  if (analysis.metrics.some(metric => metric.kind === 'frequency' && metric.value === null)) flags.push('MOTION_CONFIDENCE_LIMITED')
  if (analysis.metrics.some(metric => metric.interpretation === 'conditional-audio' && metric.value !== null)) flags.push('CONDITIONAL_FREQUENCY')
  if (analysis.metrics.some(metric => (metric.systematicDeg ?? 0) > 0)) flags.push('PHASE_SYSTEMATIC')
  if (analysis.status !== 'ANALYZED' || !analysis.metrics.some(metric => metric.value !== null)) flags.push('INSUFFICIENT_EVIDENCE')
  return flags
}

const liveAnalyses = (analyses: readonly AnalysisSummary[]) => analyses.slice(0, 2).filter(analysis =>
  integer(analysis.revision, 1) && member(analysis.status, analysisStatuses) && member(analysis.timing, timingOrigins))

function validComparison(comparison: Comparison | null, analyses: readonly AnalysisSummary[]) {
  return comparison && analyses.length === 2 && comparison.beforeRevision === analyses[0].revision &&
    comparison.afterRevision === analyses[1].revision && member(comparison.outcome, outcomes) ? comparison : null
}

/** Context includes only engine-generated codes and values. Local IDs/names never cross the adapter boundary. */
export function semanticMetrics(analyses: readonly AnalysisSummary[], comparison: Comparison | null): SemanticMetric[] {
  const filtered = liveAnalyses(analyses)
  const match = validComparison(comparison, filtered)
  const byTake = filtered.map((analysis, takeIndex) => {
    const regions = new Map<string, string>()
    return analysis.metrics.slice(0, 64).flatMap((metric, index): SemanticMetric[] => {
      const { kind, unit, interpretation, value } = metric
      if (!member(kind, metricKinds) || !member(unit, metricUnits) || !member(interpretation, interpretations) ||
          !metricSemantics(kind, unit, interpretation) || !metricValue(kind, value) || metric.reason !== null || kind === 'frequency-shift') return []
      const id = `t${takeIndex + 1}m${index + 1}`
      const indexKey = typeof metric.region === 'string' ? metric.region : null
      let region: string | null = null
      if (indexKey !== null) {
        region = regions.get(indexKey) ?? `r${regions.size + 1}`
        if (regions.size >= 8 && !regions.has(indexKey)) return []
        regions.set(indexKey, region)
      }
      if ((kind === 'relative-phase') !== (region === null)) return []
      return [[id, value, unit, kind, interpretation, region,
        pair(metric.interval95) ? [metric.interval95[0], metric.interval95[1]] : null,
        kind === 'relative-phase' && finite(metric.systematicDeg, 0) ? metric.systematicDeg : null]]
    })
  })
  const entries: SemanticMetric[] = []
  if (match && match.outcome !== 'INCOMPARABLE' && metricValue('frequency-shift', match.differenceHz)) {
    entries.push(['d', match.differenceHz, 'Hz', 'frequency-shift', 'comparative', null,
      pair(match.interval95Hz) ? [match.interval95Hz[0], match.interval95Hz[1]] : null, null])
  }
  for (let i = 0; i < Math.max(0, ...byTake.map(take => take.length)); i++) {
    for (const take of byTake) if (take[i]) entries.push(take[i])
  }
  return entries
}

export function payloadFor(analyses: readonly AnalysisSummary[], comparison: Comparison | null, session: string): SemanticPayload {
  const filtered = liveAnalyses(analyses)
  const metrics: SemanticMetric[] = []
  const payload: SemanticPayload = {
    schema: 'sonophase.assist.v2', session,
    takes: filtered.map(analysis => [analysis.revision, analysis.status, analysis.timing, analysisQuality(analysis),
      [...new Set(analysis.metrics.flatMap(metric => metric.value === null && member(metric.reason, metricReasons)
        ? [metric.reason] : []))].slice(0, 4)]),
    metrics, comparison: validComparison(comparison, filtered)?.outcome ?? null
  }
  for (const metric of semanticMetrics(filtered, comparison)) {
    metrics.push(metric)
    if (encoder.encode(JSON.stringify(payload)).length > MAX_PAYLOAD) { metrics.pop(); break }
  }
  return payload
}

function validateMetric(value: unknown, takes: number, comparison: SemanticPayload['comparison']): value is SemanticMetric {
  if (!Array.isArray(value) || value.length !== 8) return false
  const [id, estimate, unit, kind, interpretation, region, interval, systematic] = value
  if (typeof id !== 'string' || !(id === 'd' || new RegExp(`^t[1-${takes}]m(?:[1-9]|[1-5][0-9]|6[0-4])$`).test(id)) ||
      !member(unit, metricUnits) || !member(kind, metricKinds) || !member(interpretation, interpretations) ||
      !metricSemantics(kind, unit, interpretation) || !metricValue(kind, estimate) ||
      !(interval === null || pair(interval)) ||
      !(systematic === null || kind === 'relative-phase' && finite(systematic, 0))) return false
  if (id === 'd') return comparison !== null && comparison !== 'INCOMPARABLE' && kind === 'frequency-shift' &&
    region === null && (comparison !== 'DESCRIPTIVE_ONLY' || interval === null)
  return kind === 'relative-phase' ? region === null :
    kind !== 'frequency-shift' && typeof region === 'string' && /^r[1-8]$/.test(region)
}

export function isCanonicalCloudPayload(body: string): boolean {
  if (typeof body !== 'string' || body.length > MAX_PAYLOAD || encoder.encode(body).length > MAX_PAYLOAD) return false
  try {
    const value: unknown = JSON.parse(body)
    if (!keys(value, ['schema', 'session', 'takes', 'metrics', 'comparison']) || value.schema !== 'sonophase.assist.v2' ||
        typeof value.session !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.session) ||
        !member(value.comparison, [null, ...outcomes]) || !items(value.takes, 2, (take): take is Take =>
          Array.isArray(take) && take.length === 5 && integer(take[0], 1) && member(take[1], analysisStatuses) &&
          member(take[2], timingOrigins) && items(take[3], 6, (item): item is QualityCode => member(item, qualityCodes)) &&
          new Set(take[3]).size === take[3].length && items(take[4], 4, (item): item is Take[4][number] => member(item, metricReasons)) &&
          new Set(take[4]).size === take[4].length) || value.takes.length < 1 ||
        new Set(value.takes.map(take => take[0])).size !== value.takes.length ||
        (value.comparison !== null && value.takes.length !== 2)) return false
    const comparison = value.comparison
    const takes = value.takes.length
    return items(value.metrics, 128, (metric): metric is SemanticMetric => validateMetric(metric, takes, comparison)) &&
      new Set(value.metrics.map(metric => metric[0])).size === value.metrics.length && JSON.stringify(value) === body
  } catch { return false }
}

// One exact, single-use request can cross the actual SDK adapter after the assistant verifies consent.
const officialCloud = new WeakSet<object>()
const approvals = new WeakMap<object, string>()
export const registerCloudProvider = (provider: object) => officialCloud.add(provider)
export const isOfficialCloudProvider = (provider: object) => officialCloud.has(provider)
export const grantCloudRequest = (provider: object, payload: string) => approvals.set(provider, payload)
export const cancelCloudRequest = (provider: object) => approvals.delete(provider)
export function consumeCloudRequest(provider: object, payload: string): boolean {
  if (approvals.get(provider) !== payload) return false
  approvals.delete(provider)
  return true
}
