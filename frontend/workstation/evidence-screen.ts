import type { Slot } from '../../src/index'
import { assistantPreview, evidenceDownload, evidenceView, requestAssistance, type EvidenceCitation, type EvidenceReference } from '../evidence'
import type { Workbench } from './context'
import './evidence-screen.css'

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function button(text: string, action: () => void, disabled = false): HTMLButtonElement {
  const node = element('button', 'ev-button', text)
  node.type = 'button'
  node.disabled = disabled
  node.addEventListener('click', action)
  return node
}

function section(title: string): HTMLElement {
  const panel = element('section', 'ev-section')
  panel.append(element('h3', 'ev-section-title', title))
  return panel
}

function time(us: number): string { return `${(us / 1_000_000).toFixed(3)} s` }

function describeCitation(citation: EvidenceCitation, comparison: Workbench['snapshot']['comparison']) {
  const [source] = citation.references
  if (!source) return null
  const value = citation.value.toPrecision(5) + ' ' + citation.unit
  const metric = source.metric
  const take = source.slot === 'before' ? 'Take A' : 'Take B'
  const probe = source.regionId ? take + ', probe ' + source.regionId : take
  if (citation.id === 'd' && comparison) {
    const difference = Math.abs(citation.value).toPrecision(4) + ' ' + citation.unit
    const qualifier = comparison.frequencyStatus === 'DESCRIPTIVE_ONLY' ? 'Descriptive comparison. ' : ''
    return qualifier + 'Probe ' + (source.regionId ?? '—') + ' frequency in Take B is ' +
      (citation.value === 0 ? 'equal to Take A at the displayed precision.' :
        difference + (citation.value > 0 ? ' higher' : ' lower') + ' than in Take A.')
  }
  switch (metric?.kind) {
    case 'frequency':
      return probe + (metric.interpretation === 'conditional-audio' ? ' has a conditional optical–acoustic estimate of ' :
        ' has a supported optical frequency of ') + value + '.'
    case 'peak-component': return probe + ' has a fitted peak displacement component of ' + value + '.'
    case 'relative-phase': return take + ' has a measured relative phase of ' + value + '. The nominal interval and readout bound are in the table.'
    case 'association': return probe + ' reports optical–acoustic association of ' + value + '.'
    default: return probe + ' reports ' + value + ' in the selected measurement window.'
  }
}

export function renderEvidence(ctx: Workbench, host: HTMLElement): void {
  const engine = ctx.session.engine
  const view = evidenceView(engine)
  const analyses = (['before', 'after'] as const).flatMap(slot => {
    const summary = ctx.snapshot[slot]?.analysis
    return summary ? [{ slot, summary }] : []
  })
  const run = (operation: () => Promise<unknown>) => {
    void operation().then(() => ctx.refresh()).catch(error => ctx.report(error))
  }
  const navigate = (reference: EvidenceReference) => {
    ctx.selectSlot(reference.slot)
    if (reference.regionId) ctx.selectRegion(reference.regionId)
    void Promise.resolve(ctx.seekTime(reference.intervalUs[0], reference.slot))
      .then(() => ctx.navigate('science')).catch(error => ctx.report(error))
  }

  const root = element('div', 'ev-workspace')
  const sources = element('aside', 'ev-column ev-sources')
  const sourcesHeader = element('div', 'ev-column-heading')
  sourcesHeader.append(element('h2', '', 'Sources'), element('span', 'ev-count', String(analyses.length)))
  sources.append(sourcesHeader)
  if (!analyses.length) {
    sources.append(element('p', 'ev-muted ev-pad', 'Analyze a recording to add measurements to this evidence workspace.'))
  }
  for (const { slot, summary } of analyses) {
    const source = button('', () => { ctx.selectSlot(slot); ctx.navigate('science') })
    source.classList.add('ev-source')
    source.append(element('strong', '', ctx.session.media(slot)?.media.label ?? (slot === 'before' ? 'Before' : 'After')),
      element('span', '', `Revision ${summary.revision} · ${summary.frameCount} frames`),
      element('span', '', `${time(summary.intervalUs[0])} – ${time(summary.intervalUs[1])}`))
    sources.append(source)
  }
  const history = section('Saved analyses')
  const historyList = element('div', 'ev-history')
  historyList.append(element('p', 'ev-muted', 'Loading history…'))
  history.append(button('Save current analysis', () => run(() => engine.saveHistory(ctx.slot)), !ctx.snapshot[ctx.slot]?.analysis), historyList)
  sources.append(history)
  void engine.listHistory().then(entries => {
    if (!historyList.isConnected) return
    historyList.replaceChildren()
    if (!entries.length) historyList.append(element('p', 'ev-muted', 'No saved analyses'))
    for (const entry of entries) {
      const row = element('div', 'ev-history-item')
      row.append(element('span', '', `Revision ${entry.analysis.revision} · ${new Date(entry.savedAt).toLocaleString()}`))
      row.append(button('Restore', () => { void ctx.restoreHistory(entry.id) }),
        button('Delete', () => {
          if (window.confirm('Delete this saved analysis?')) run(() => engine.deleteHistory(entry.id))
        }))
      historyList.append(row)
    }
  }).catch(error => { historyList.textContent = 'History unavailable'; ctx.report(error) })

  const main = element('main', 'ev-column ev-main')
  const titlebar = element('div', 'ev-main-heading')
  const titles = element('div')
  titles.append(element('div', 'ev-eyebrow', 'EVIDENCE WORKSPACE'), element('h2', '', 'Analysis & evidence'))
  const exportActions = element('div', 'ev-actions')
  for (const format of ['json', 'csv', 'markdown'] as const) {
    exportActions.append(button(format === 'markdown' ? 'Markdown' : format.toUpperCase(), () => {
      try { ctx.download(evidenceDownload(engine, format)) } catch (error) { ctx.report(error) }
    }, !analyses.length))
  }
  titlebar.append(titles, exportActions)
  main.append(titlebar)
  const report = element('div', 'ev-report')
  report.append(element('div', 'ev-report-label', 'MEASUREMENT RECORD'))
  if (!analyses.length) {
    const empty = section('Start with a recording')
    empty.append(element('p', 'ev-muted', 'Import a recording, define a probe and run analysis to create evidence.'),
      button('Open inspection', () => ctx.navigate('inspect')))
    report.append(empty)
  }
  for (const { slot, summary } of analyses) {
    const block = section(`${slot === 'before' ? 'Before' : 'After'} · revision ${summary.revision}`)
    block.append(element('p', 'ev-provenance', `${summary.frameCount} frames · ${time(summary.intervalUs[0])} – ${time(summary.intervalUs[1])} · ${summary.timing}`))
    const table = element('table', 'ev-metrics')
    const header = element('tr')
    for (const name of ['Measurement', 'Probe', 'Value', 'Interval / reason']) header.append(element('th', '', name))
    table.append(header)
    for (const metric of summary.metrics) {
      const row = element('tr')
      row.append(element('td', '', metric.kind), element('td', '', metric.region ?? '—'),
        element('td', 'ev-value', metric.value === null ? 'Withheld' : `${metric.value.toPrecision(5)} ${metric.unit}`),
        element('td', '', metric.interval95 ? `[${metric.interval95[0].toPrecision(4)}, ${metric.interval95[1].toPrecision(4)}] ${metric.unit}${metric.systematicDeg !== null ? ` · ±${metric.systematicDeg.toPrecision(3)}° bound` : ''}` : metric.reason ?? '—'))
      table.append(row)
    }
    if (summary.metrics.length) block.append(table)
    else block.append(element('p', 'ev-muted', `Measurements unavailable · ${summary.status}`))
    for (const limitation of summary.limitations) block.append(element('p', 'ev-limitation', limitation))
    block.append(button('View measurement', () => navigate({ slot, revision: summary.revision, mediaId: summary.mediaId,
      window: summary.settings.window, intervalUs: summary.intervalUs, metric: null, regionId: null })))
    report.append(block)
  }
  if (ctx.snapshot.comparison) {
    const compare = section('Comparison')
    compare.append(element('p', 'ev-provenance', ctx.snapshot.comparison.outcome))
    if (ctx.snapshot.comparison.differenceHz !== null) compare.append(element('p', '', `Frequency difference ${ctx.snapshot.comparison.differenceHz.toPrecision(5)} Hz`))
    for (const reason of ctx.snapshot.comparison.reasons) compare.append(element('p', 'ev-limitation', reason))
    report.append(compare)
  }
  main.append(report)

  const intelligence = element('aside', 'ev-column ev-intelligence')
  const aiHeader = element('div', 'ev-column-heading')
  aiHeader.append(element('h2', '', 'Intelligence'), element('span', 'ev-count', 'CONTEXT'))
  intelligence.append(aiHeader)
  const tools = section('Analysis assistance')
  tools.append(element('p', 'ev-muted', 'Model suggestions are interpretations. Measured values and their uncertainty come from the analysis engine.'))
  const availability = engine.getAssistantAvailability()
  const actions = element('div', 'ev-assist-actions')
  actions.append(button('Generate evidence summary', () => run(() => requestAssistance(engine, 'deterministic')), !analyses.length),
    button('Ask local model', () => run(() => requestAssistance(engine, 'local')), !analyses.length || availability.local === 'UNCONFIGURED'))
  const cloudButton = button('Review cloud request', () => {
    void assistantPreview(engine).then(preview => {
      const dialog = element('dialog', 'ev-dialog')
      const heading = element('h3', '', 'Review cloud evidence')
      const pre = element('pre', 'ev-payload', preview.json)
      const detail = element('p', 'ev-muted', `${preview.bytes} bytes · SHA-256 ${preview.sha256}`)
      const controls = element('div', 'ev-actions')
      controls.append(button('Cancel', () => dialog.close()), button('Allow this request', () => {
        dialog.close()
        run(() => requestAssistance(engine, 'cloud', { consent: { sha256: preview.sha256, allow: true } }))
      }))
      dialog.append(heading, detail, pre, controls)
      dialog.addEventListener('close', () => dialog.remove())
      document.body.append(dialog)
      dialog.showModal()
    }).catch(error => ctx.report(error))
  }, !analyses.length || availability.cloud !== 'AUTHORIZATION_AND_CONSENT_REQUIRED')
  actions.append(cloudButton)
  const native = (globalThis as typeof globalThis & {
    LanguageModel?: { availability(options: object): Promise<string> }
  }).LanguageModel
  const localState = availability.local === 'RUNTIME_CHECK_REQUIRED'
    ? native ? 'Checking browser model availability…' : 'This browser does not expose the LanguageModel API.'
    : `Local model ${availability.local.toLowerCase().replaceAll('_', ' ')}.`
  const cloudState = availability.cloud === 'UNCONFIGURED'
    ? 'Cloud model is not configured. An authorized Firebase project, sign-in, App Check and model are required.'
    : `Cloud model ${availability.cloud.toLowerCase().replaceAll('_', ' ')}.`
  const localStatus = element('p', 'ev-provider-state', localState)
  tools.append(actions, localStatus, element('p', 'ev-provider-state', cloudState))
  if (native && availability.local === 'RUNTIME_CHECK_REQUIRED') {
    void native.availability({ expectedInputs: [{ type: 'text' }] }).then(status => {
      localStatus.textContent = status === 'available' ?
        'Browser model available at this origin. The isolated execution route is checked on request.' :
        'Browser model status · ' + status + '.'
    }).catch(() => { localStatus.textContent = 'Browser model availability could not be read. The local route can be checked on request.' })
  }
  intelligence.append(tools)
  if (view.result) {
    const result = section('Findings')
    const status = view.result.status === 'VALIDATED'
      ? `Validated ${view.result.source === 'on_device' ? 'on-device' : 'cloud'} response`
      : view.result.status === 'DETERMINISTIC' ? 'Deterministic summary'
        : view.result.status === 'CONTRACT_ONLY' ? 'Test provider response' : 'Deterministic fallback'
    result.append(element('p', 'ev-result-status', status),
      element('p', 'ev-status', `Requested ${view.result.requested} · ${view.result.status} · ${view.result.implementation}${view.result.model ? ` · ${view.result.model}` : ''}${view.result.source ? ` · ${view.result.source}` : ''}`))
    if (view.result.reason) result.append(element('p', 'ev-limitation', `Reason: ${view.result.reason}`))
    for (const claim of view.claims) {
      const row = element('div', 'ev-finding')
      const grounded = claim.evidence.flatMap(citation => describeCitation(citation, ctx.snapshot.comparison) ?? [])
      const finding = claim.suggestion ?? (grounded.length ? grounded.join(' ') :
        'The current measurement record does not contain a supported value for this finding.')
      row.append(element('strong', '', claim.template.toLowerCase()), element('p', '', finding))
      for (const citation of claim.evidence) {
        if (!citation.references.length) {
          row.append(element('span', 'ev-status', `${citation.id} · source unavailable`))
        }
        for (const reference of citation.references) {
          const cite = button(`${citation.id} · ${reference.slot} · ${citation.value.toPrecision(5)} ${citation.unit}`,
            () => navigate(reference))
          cite.classList.add('ev-citation')
          row.append(cite)
        }
      }
      result.append(row)
    }
    intelligence.append(result)
    if (view.guidance.length) {
      const guidance = section('Deterministic guidance')
      for (const item of view.guidance) {
        const line = element('div', 'ev-finding')
        line.append(element('p', '', item.text))
        if (item.reference) line.append(button('View source', () => navigate(item.reference!)))
        guidance.append(line)
      }
      intelligence.append(guidance)
    }
  } else intelligence.append(element('p', 'ev-muted ev-pad', 'Generate a summary to inspect grounded findings.'))
  root.append(sources, main, intelligence)
  host.replaceChildren(root)
}
