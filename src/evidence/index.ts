import { ENGINE_VERSION, type EngineVersion, type AnalysisSummary, type Comparison } from '../contracts.product'
import type { AiResult } from '../ai/assistant'
import type { TrackingMode } from '../dsp/tracking'
import { isAiResult, isAnalysisSummary, isComparison, isField, isTrace, isoDate } from './validate'
import { items, keys, safeCheck } from './shape'
export { isAnalysisSummary } from './validate'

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
  /** Present on new evidence. Legacy fields use the archived frequency and interpretation. */
  readonly candidateId?: string
  readonly referenceTimeUs?: number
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
  readonly schema: 'sonophase.evidence.product.v1' | 'sonophase.evidence.product.v2'
  readonly engine: EngineVersion
  readonly createdAt: string
  readonly analyses: readonly { readonly summary: AnalysisSummary; readonly traces: readonly TraceEvidence[]; readonly field: FieldEvidence | null }[]
  readonly comparison: Comparison | null
  readonly ai: AiResult | null
}

export function makeEvidence(analyses: ExportEvidence['analyses'], comparison: Comparison | null, ai: AiResult | null): ExportEvidence {
  const report: ExportEvidence = {
    schema: 'sonophase.evidence.product.v2', engine: ENGINE_VERSION, createdAt: new Date().toISOString(),
    analyses, comparison, ai
  }
  if (!isExportEvidence(report)) throw new TypeError('INVALID_EVIDENCE_EXPORT')
  return report
}

function archivedReport(value: unknown): value is ExportEvidence {
  if (!keys(value, ['schema', 'engine', 'createdAt', 'analyses', 'comparison', 'ai']) || !isoDate(value.createdAt)) return false
  const legacy = value.schema === 'sonophase.evidence.product.v1' && value.engine === '0.1.0'
  if (!legacy && (value.schema !== 'sonophase.evidence.product.v2' || (value.engine !== '0.2.0' && value.engine !== ENGINE_VERSION))) return false
  if (!items(value.analyses, 2, (entry): entry is ExportEvidence['analyses'][number] => {
    if (!keys(entry, ['summary', 'traces', 'field']) || !isAnalysisSummary(entry.summary) ||
        entry.summary.version !== value.engine) return false
    const summary = entry.summary
    if (!items(entry.traces, 8, (trace): trace is TraceEvidence => isTrace(trace, summary)) ||
        !isField(entry.field, summary)) return false
    const probes = summary.settings.regions.filter(region => region.role === 'probe')
    if (summary.status !== 'ANALYZED') return !entry.traces.length && entry.field === null
    return entry.traces.length === probes.length &&
      entry.traces.every((trace, index) => trace.regionId === probes[index].id)
  })) return false
  const summaries = value.analyses.map(entry => entry.summary)
  if (new Set(summaries.map(item => item.revision)).size !== summaries.length ||
      !isComparison(value.comparison, summaries, legacy)) return false
  return isAiResult(value.ai, summaries, value.comparison, legacy)
}

export function isExportEvidence(value: unknown): value is ExportEvidence {
  return safeCheck(value, archivedReport)
}

/** Inspect archive data without attaching its claims as a live result. Source schema/version remain unchanged. */
export function parseEvidence(json: string): ExportEvidence {
  if (typeof json !== 'string' || json.length > 4_500_000) throw new TypeError('INVALID_EVIDENCE_IMPORT')
  let value: unknown
  try { value = JSON.parse(json) } catch { throw new TypeError('INVALID_EVIDENCE_IMPORT') }
  if (!isExportEvidence(value)) throw new TypeError('INVALID_EVIDENCE_IMPORT')
  return value
}

export function evidenceJson(evidence: ExportEvidence): string {
  if (!isExportEvidence(evidence)) throw new TypeError('INVALID_EVIDENCE_EXPORT')
  return JSON.stringify(evidence, null, evidence.schema === 'sonophase.evidence.product.v1' ? 2 : undefined) + '\n'
}

export function evidenceCsv(evidence: ExportEvidence): string {
  if (!isExportEvidence(evidence)) throw new TypeError('INVALID_EVIDENCE_EXPORT')
  const row = (fields: readonly (string | number | null)[]) => fields.map(value => {
    if (value === null) return ''
    if (typeof value === 'number') return String(value)
    const text = /^\s*[=+\-@\t\r]/.test(value) ? "'" + value : value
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
  if (!isExportEvidence(evidence)) throw new TypeError('INVALID_EVIDENCE_EXPORT')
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
    if (summary.secondaryOptical) {
      const secondary = summary.secondaryOptical
      const freqs = secondary.discoveredHz
        ? ` (discovered ${secondary.discoveredHz.map(hz => hz.toFixed(3)).join(', ')} Hz)`
        : ''
      const detail = secondary.status === 'SUPPORTED'
        ? `SUPPORTED (noToneP=${secondary.noToneP}, primaryOnlyP=${secondary.primaryOnlyP}; spectral recurrence only, independent physical cause unidentified)`
        : `DISCOVERY_ONLY (${secondary.reason ?? 'unverified'})`
      lines.push(`- Secondary optical check on \`${secondary.regionId}\`${freqs}: ${detail}.`)
    }
    if (summary.limitations.length) lines.push('', ...summary.limitations.map(reason => `- ${reason}`))
  }
  if (evidence.comparison) lines.push('', '## Comparison', '', evidence.comparison.outcome,
    ...evidence.comparison.reasons.map(reason => `- ${reason}`))
  if (evidence.ai) lines.push('', '## Assisted interpretation', '',
    `Status ${evidence.ai.status}. ${evidence.ai.implementation}.`,
    ...evidence.ai.claims.flatMap(claim => claim.suggestion ? [`- ${claim.template} — ${claim.suggestion}`] : []),
    ...(evidence.ai.guidance ?? []).map(item => `- Deterministic guidance · ${item.text}`))
  return lines.join('\n') + '\n'
}
