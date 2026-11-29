import { ENGINE_VERSION, PRODUCT_CONTRACT, type AnalysisSummary, type Comparison } from '../contracts.product'
import type { AiResult } from '../ai/assistant'
import type { TrackingMode } from '../dsp/tracking'

export interface TraceEvidence {
  readonly regionId: string
  readonly timestampsUs: readonly number[]
  readonly rawDxPx: readonly (number | null)[]
  readonly rawDyPx: readonly (number | null)[]
  readonly dxPx: readonly (number | null)[]
  readonly dyPx: readonly (number | null)[]
  readonly valid: readonly number[]
  readonly reasons: readonly (string | null)[]
  readonly frequenciesHz: readonly number[]
  readonly spectralPowerFraction: readonly number[]
  readonly trackingMode: TrackingMode
  readonly projectionAxis: readonly [number, number] | null
  readonly falseAlarmP: number | null
  readonly candidates: readonly { readonly frequencyHz: number; readonly power: number; readonly detected: boolean }[]
  readonly acousticStatus: string
}

export interface FieldEvidence {
  readonly width: number
  readonly height: number
  readonly frequencyHz: number
  readonly interpretation: 'observed-baseband' | 'conditional-audio-model'
  readonly supportedCoverage: number
  readonly rollingShutterMode: string
  readonly rollingShutterDeskewApplied: boolean
  /** Alternating invalid/valid row-major lengths beginning with the invalid count. */
  readonly validMaskRunLengths: readonly number[]
  readonly renderMaskRunLengths: readonly number[]
}

export function encodeMask(mask: Uint8Array): number[] {
  const runs = [0]
  let valid = false
  for (const value of mask) {
    if (Boolean(value) !== valid) { runs.push(0); valid = !valid }
    runs[runs.length - 1]++
  }
  return runs
}

export interface ExportEvidence {
  readonly schema: 'sonophase.evidence.product.v1'
  readonly engine: typeof ENGINE_VERSION
  readonly createdAt: string
  readonly analyses: readonly { readonly summary: AnalysisSummary; readonly traces: readonly TraceEvidence[]; readonly field: FieldEvidence | null }[]
  readonly comparison: Comparison | null
  readonly ai: AiResult | null
}

export function makeEvidence(analyses: ExportEvidence['analyses'], comparison: Comparison | null, ai: AiResult | null): ExportEvidence {
  const report: ExportEvidence = {
    schema: 'sonophase.evidence.product.v1', engine: ENGINE_VERSION, createdAt: new Date().toISOString(),
    analyses, comparison, ai
  }
  if (!isExportEvidence(report)) throw new TypeError('INVALID_EVIDENCE_EXPORT')
  return report
}

export function isAnalysisSummary(value: unknown): value is AnalysisSummary {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<AnalysisSummary>
  return item.contract === PRODUCT_CONTRACT && item.version === ENGINE_VERSION &&
    typeof item.mediaId === 'string' && /^sha256:[a-f0-9]{64}$/.test(item.mediaId) &&
    Number.isSafeInteger(item.revision) && [ 'ANALYZED', 'STATIC_ONLY', 'INSUFFICIENT_FRAMES' ].some(status => status === item.status) &&
    !!item.settings && Array.isArray(item.settings.regions) && item.settings.regions.length <= 9 &&
    !!item.size && [item.size.width, item.size.height].every(x => Number.isSafeInteger(x) && x > 0) &&
    Number.isSafeInteger(item.frameCount) && Number(item.frameCount) >= 1 && Number(item.frameCount) <= 300 &&
    Array.isArray(item.intervalUs) && item.intervalUs.length === 2 && item.intervalUs.every(Number.isSafeInteger) &&
    Array.isArray(item.limitations) && item.limitations.every(reason => typeof reason === 'string') &&
    Array.isArray(item.metrics) && item.metrics.every(metric =>
      metric && typeof metric.id === 'string' && ['Hz', 'deg', 'analysis-px', 'ratio'].includes(metric.unit) &&
      (metric.value === null || Number.isFinite(metric.value)) &&
      (metric.interval95 === null || (Array.isArray(metric.interval95) && metric.interval95.length === 2 && metric.interval95.every(Number.isFinite))))
}

function isTrace(value: unknown): value is TraceEvidence {
  if (!value || typeof value !== 'object') return false
  const data = value as Partial<TraceEvidence>
  return typeof data.regionId === 'string' && Array.isArray(data.timestampsUs) && data.timestampsUs.length <= 300 &&
    data.timestampsUs.every(Number.isSafeInteger) &&
    [data.dxPx, data.dyPx, data.rawDxPx, data.rawDyPx].every(array =>
      Array.isArray(array) && array.length === data.timestampsUs?.length && array.every(x => x === null || Number.isFinite(x))) &&
    Array.isArray(data.valid) && data.valid.length === data.timestampsUs.length && data.valid.every(x => x === 0 || x === 1) &&
    Array.isArray(data.reasons) && data.reasons.length === data.timestampsUs.length && data.reasons.every(x => x === null || typeof x === 'string') &&
    Array.isArray(data.frequenciesHz) && Array.isArray(data.spectralPowerFraction) &&
    data.frequenciesHz.length === data.spectralPowerFraction.length &&
    data.frequenciesHz.every(Number.isFinite) && data.spectralPowerFraction.every(Number.isFinite) &&
    ['2D_FULL', '1D_APERTURE_NORMAL', 'INVALID'].some(mode => mode === data.trackingMode) &&
    (data.falseAlarmP === null || typeof data.falseAlarmP === 'number' && data.falseAlarmP >= 0 && data.falseAlarmP <= 1) &&
    Array.isArray(data.candidates) && data.candidates.length <= 6 &&
    data.candidates.every(candidate => candidate && Number.isFinite(candidate.frequencyHz) &&
      Number.isFinite(candidate.power) && typeof candidate.detected === 'boolean')
}

function isField(value: unknown): value is FieldEvidence | null {
  if (value === null) return true
  if (!value || typeof value !== 'object') return false
  const data = value as Partial<FieldEvidence>
  const area = Number(data.width) * Number(data.height)
  if (!Number.isSafeInteger(area) || area < 1 || area > 480 * 270 || !Number.isFinite(data.frequencyHz)) return false
  return [data.validMaskRunLengths, data.renderMaskRunLengths].every(runs =>
    Array.isArray(runs) && runs.length > 0 && runs.length <= area + 1 &&
    runs.every((length, i) => Number.isSafeInteger(length) && length >= (i > 0 ? 1 : 0)) &&
    runs.reduce((total, length) => total + length, 0) === area)
}

export function isExportEvidence(value: unknown): value is ExportEvidence {
  if (!value || typeof value !== 'object') return false
  const data = value as Partial<ExportEvidence>
  return data.schema === 'sonophase.evidence.product.v1' && data.engine === ENGINE_VERSION &&
    typeof data.createdAt === 'string' && Number.isFinite(Date.parse(data.createdAt)) &&
    Array.isArray(data.analyses) && data.analyses.length <= 2 &&
    data.analyses.every(entry => entry && isAnalysisSummary(entry.summary) && Array.isArray(entry.traces) &&
      entry.traces.length <= 8 && entry.traces.every(isTrace) && isField(entry.field)) &&
    Object.hasOwn(data, 'comparison') && Object.hasOwn(data, 'ai')
}

export function evidenceJson(evidence: ExportEvidence): string {
  return JSON.stringify(evidence, null, 2) + '\n'
}

export function evidenceCsv(evidence: ExportEvidence): string {
  const row = (fields: readonly (string | number | null)[]) => fields.map(value => {
    if (value === null) return ''
    if (typeof value === 'number') return String(value)
    const text = /^[=+\-@\t\r]/.test(value) ? "'" + value : value
    return '"' + text.replaceAll('"', '""') + '"'
  }).join(',')
  const rows = [row(['media_id', 'revision', 'region_id', 'record', 'quantity', 'coordinate',
    'coordinate_unit', 'value', 'unit', 'valid', 'reason', 'interval95_low', 'interval95_high', 'systematic_deg'])]
  for (const { summary, traces } of evidence.analyses) {
    const prefix = [summary.mediaId, summary.revision] as const
    for (const metric of summary.metrics) {
      rows.push(row([...prefix, metric.region, 'metric', metric.kind, null, null, metric.value, metric.unit,
        Number(metric.value !== null), metric.reason, metric.interval95?.[0] ?? null, metric.interval95?.[1] ?? null, metric.systematicDeg]))
    }
    for (const trace of traces) {
      for (const [index, pts] of trace.timestampsUs.entries()) {
        for (const [kind, values] of [
          ['x', trace.dxPx], ['y', trace.dyPx], ['raw_x', trace.rawDxPx], ['raw_y', trace.rawDyPx]
        ] as const) {
          rows.push(row([...prefix, trace.regionId, 'trace', kind, pts, 'us', values[index], 'analysis-px',
            Number(values[index] !== null), trace.reasons[index], null, null, null]))
        }
      }
      trace.frequenciesHz.forEach((frequency, index) =>
        rows.push(row([...prefix, trace.regionId, 'spectrum', 'fraction_of_detrended_variance', frequency, 'Hz',
          trace.spectralPowerFraction[index], 'ratio', 1, null, null, null, null])))
    }
  }
  return rows.join('\r\n') + '\r\n'
}

export function evidenceMarkdown(evidence: ExportEvidence): string {
  const lines = ['# Sonophase analysis', '', `Engine ${evidence.engine}. Exported ${evidence.createdAt}.`]
  for (const { summary } of evidence.analyses) {
    lines.push('', `## Take revision ${summary.revision}`, '',
      `Media content ID \`${summary.mediaId}\`.`,
      `Analyzed ${summary.frameCount} frames over ${summary.intervalUs[0]} to ${summary.intervalUs[1]} µs (${summary.timing}).`, '')
    for (const metric of summary.metrics) {
      const measured = metric.value === null ? `withheld (${metric.reason ?? 'insufficient evidence'})` : `${metric.value} ${metric.unit}`
      const interval = metric.interval95 ? ` with nominal 95% interval [${metric.interval95.join(', ')}] ${metric.unit}` : ''
      const systematic = metric.systematicDeg === null ? '' : ` with additional rolling-shutter bound ±${metric.systematicDeg} deg`
      lines.push(`- \`${metric.id}\` ${metric.kind}, ${metric.interpretation}, ${measured}${interval}${systematic}.`)
    }
    if (summary.limitations.length) lines.push('', ...summary.limitations.map(reason => `- ${reason}`))
  }
  if (evidence.comparison) lines.push('', '## Comparison', '', evidence.comparison.outcome,
    ...evidence.comparison.reasons.map(reason => `- ${reason}`))
  if (evidence.ai) lines.push('', '## Assisted interpretation', '',
    `Status ${evidence.ai.status}. ${evidence.ai.implementation}.`,
    ...evidence.ai.claims.flatMap(claim => claim.suggestion ? [`- ${claim.template} — ${claim.suggestion}`] : []))
  return lines.join('\n') + '\n'
}
