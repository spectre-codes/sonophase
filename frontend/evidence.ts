import type { AiConsent, AnalysisSummary, Metric, Slot, SonophaseEngine, VideoExportOptions } from '../src/index'
import { semanticMetrics } from '../src/ai/context'

export interface EvidenceReference {
  readonly slot: Slot
  readonly revision: number
  readonly mediaId: string
  readonly window: AnalysisSummary['settings']['window']
  readonly intervalUs: AnalysisSummary['intervalUs']
  readonly metric: Metric | null
  readonly regionId: string | null
}

export interface EvidenceCitation {
  readonly id: string
  readonly value: number
  readonly unit: Metric['unit']
  readonly references: readonly EvidenceReference[]
}

/** Return citations only when the assistant result and current analyses still agree. */
export function evidenceView(engine: SonophaseEngine) {
  const snapshot = engine.getSnapshot()
  const analyses = (['before', 'after'] as const).flatMap(slot => {
    const summary = snapshot[slot]?.analysis
    return summary ? [{ slot, summary }] : []
  })
  const result = snapshot.ai
  if (!result || result.revisions.length !== analyses.length ||
      result.revisions.some((revision, index) => revision !== analyses[index].summary.revision)) {
    return { result: null, claims: [], guidance: [] }
  }

  const available = new Map(semanticMetrics(analyses.map(entry => entry.summary), snapshot.comparison)
    .map(metric => [metric[0], metric]))
  const reference = (slot: Slot, summary: AnalysisSummary, metric: Metric | null, regionId: string | null): EvidenceReference => ({
    slot, revision: summary.revision, mediaId: summary.mediaId, window: summary.settings.window,
    intervalUs: summary.intervalUs, metric, regionId
  })
  const citation = (item: { id: string; value: number; unit: Metric['unit'] }): EvidenceCitation => {
    const semantic = available.get(item.id)
    if (!semantic || semantic[1] !== item.value || semantic[2] !== item.unit) return { ...item, references: [] }
    if (item.id === 'd') {
      const comparison = snapshot.comparison
      return { ...item, references: comparison ? analyses.map(({ slot, summary }) =>
        reference(slot, summary, null, comparison.regionId ?? null)) : [] }
    }
    const match = /^t([1-2])m([1-9]\d*)$/.exec(item.id)
    const entry = match ? analyses[Number(match[1]) - 1] : undefined
    const metric = entry && match ? entry.summary.metrics[Number(match[2]) - 1] : undefined
    return { ...item, references: entry && metric ? [reference(entry.slot, entry.summary, metric, metric.region)] : [] }
  }
  return {
    result,
    claims: result.claims.map(claim => ({ ...claim, evidence: claim.evidence.map(citation) })),
    guidance: (result.guidance ?? []).map(item => {
      const entry = analyses.find(candidate => candidate.summary.revision === item.revision)
      const regionId = entry?.summary.settings.regions.some(region => region.id === item.regionId) ? item.regionId : null
      return { ...item, reference: entry ? reference(entry.slot, entry.summary, null, regionId) : null }
    })
  }
}

export function assistantPreview(engine: SonophaseEngine) {
  return engine.previewCloud()
}

export function requestAssistance(engine: SonophaseEngine, route: 'deterministic' | 'local' | 'cloud',
  options?: { consent?: AiConsent; frame?: Blob }) {
  return engine.assist(route, options)
}

export interface DownloadData {
  readonly filename: string
  readonly blob: Blob
}

export function evidenceDownload(engine: SonophaseEngine, format: 'json' | 'csv' | 'markdown'): DownloadData {
  const details = {
    json: { extension: 'json', type: 'application/json' },
    csv: { extension: 'csv', type: 'text/csv' },
    markdown: { extension: 'md', type: 'text/markdown' }
  }[format]
  return { filename: `sonophase-evidence.${details.extension}`,
    blob: new Blob([engine.exportEvidence(format)], { type: `${details.type};charset=utf-8` }) }
}

/** Keep the timing and measurement sidecar alongside the encoded video. */
export async function videoDownloads(engine: SonophaseEngine, slot: Slot, gain: number,
  options: VideoExportOptions & { readonly regionId?: string }): Promise<readonly [DownloadData, DownloadData]> {
  const output = await engine.exportVideo(slot, gain, options)
  const name = `sonophase-${slot}`
  return [
    { filename: `${name}.${options.container}`, blob: output.blob },
    { filename: `${name}.sidecar.json`, blob: new Blob([JSON.stringify(output.sidecar, null, 2) + '\n'],
      { type: 'application/json;charset=utf-8' }) }
  ]
}
