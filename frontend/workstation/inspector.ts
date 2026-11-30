import type { AnalysisSummary, Metric, ProcessedFrame, Rect, Slot } from '../../src/index'
import type { Workbench } from './context'
import { button, choose, human, node, numerical, seconds, timecode } from './dom'
import './inspector.css'

export interface InspectorModel {
  window(slot: Slot): { startIndex: number; endIndex: number } | null
  setWindow(slot: Slot, start: number, end: number): void
  setRegion(id: string | undefined): void
  removeRegion(id: string): void
  addRegion(rect: Rect, role: 'probe' | 'anchor'): void
  setGain(gain: number): void
  setOffset(ms: number): void
  compare(independent: boolean, commonAxes: boolean): Promise<void>
  exportVideo(): Promise<void>
  unload(slot: Slot): void
  amplified(): ProcessedFrame | null
}

const mounted = new WeakMap<HTMLElement, AbortController>()
const disclosureStates = new WeakMap<HTMLElement, Map<string, boolean>>()

function collapsible(host: HTMLElement, view: string, content: HTMLElement, defaultOpen: boolean) {
  const heading = content.firstElementChild
  const title = heading?.textContent ?? 'Details'
  heading?.remove()
  const key = view + '/' + title
  let states = disclosureStates.get(host)
  if (!states) {
    states = new Map()
    disclosureStates.set(host, states)
  }
  const section = node('details', 'sn-inspector-disclosure')
  section.open = states.get(key) ?? defaultOpen
  section.append(node('summary', '', title), content)
  section.addEventListener('toggle', () => states.set(key, section.open))
  return section
}

function section(title: string) {
  const area = node('section', 'sn-inspector-section')
  area.append(node('h3', '', title))
  return area
}

function detail(nodeRef: HTMLElement, values: readonly (readonly [string, string | HTMLElement])[]) {
  const list = node('dl', 'sn-inspector-values')
  for (const [key, value] of values) {
    const term = node('dt', '', key)
    const definition = node('dd')
    if (typeof value === 'string') {
      definition.textContent = value
      definition.title = value
    } else definition.append(value)
    list.append(term, definition)
  }
  nodeRef.append(list)
}

function labeled(label: string, input: HTMLElement) {
  const field = node('label', 'sn-inspector-field')
  field.append(node('span', '', label), input)
  return field
}

function paragraph(value: string) {
  return node('p', 'sn-inspector-caption', value)
}

function readable(value: string | undefined | null) {
  return value ? human(value) : '—'
}

function num(value: number, digits = 3) {
  return Number(value.toFixed(digits)).toString()
}

function measurement(metric: Metric) {
  return metric.value === null ? readable(metric.reason) : num(metric.value) + ' ' + metric.unit
}

function interval(bounds: readonly [number, number], unit: string) {
  return bounds.map(value => num(value)).join(' to ') + ' ' + unit
}

function call(ctx: Workbench, run: () => void | Promise<void>) {
  try {
    void Promise.resolve(run()).catch(error => ctx.report(error))
  } catch (error) {
    ctx.report(error)
  }
}

function mediaSection(ctx: Workbench, model: InspectorModel, slot: Slot, signal: AbortSignal) {
  const area = section('Recording')
  const take = ctx.session.media(slot)
  if (!take) {
    area.append(paragraph('No recording loaded in this slot.'), button('Import media', () => ctx.pickMedia(slot), '', 'plus'))
    return area
  }
  const source = take.media
  const nowFrame = node('span')
  const nowTime = node('span')
  const rate = take.averageFps
  const update = () => {
    const frame = ctx.frame(slot)
    nowFrame.textContent = frame ? (frame.index + 1) + ' / ' + source.frameCount : '—'
    nowTime.textContent = frame ? timecode(frame.ptsUs) : '—'
  }
  update()
  document.addEventListener('sonophase:frame', event => {
    if ((event as CustomEvent<{ slot: Slot }>).detail?.slot === slot) update()
  }, { signal })
  const mime = source.container.split(';', 1)[0]
  const format = mime.includes('/') ? mime.split('/').at(-1)?.toUpperCase() : mime
  detail(area, [
    ['File', source.label],
    ['Format', [format, source.videoCodec?.toUpperCase()].filter(Boolean).join(' · ')],
    ['Dimensions', source.sourceSize.width + ' × ' + source.sourceSize.height],
    ['Observed rate', rate === null ? '—' : num(rate, 2) + ' fps avg'],
    ['Duration', seconds(source.durationUs)],
    ['Audio', source.audio.state === 'available'
      ? [source.audio.codec, source.audio.sampleRate ? source.audio.sampleRate + ' Hz' : undefined].filter(Boolean).join(' · ')
        || 'Available'
      : readable(source.audio.state)],
    ['Timing', readable(source.timingOrigin)],
    ['Frame', nowFrame],
    ['Source PTS', nowTime]
  ])
  if (ctx.view === 'inspect') {
    detail(area, [['Zoom', num(ctx.zoom, 2) + '×'], ['Pan', num(ctx.pan.x, 1) + ', ' + num(ctx.pan.y, 1) + ' display px']])
  }
  if (ctx.view === 'media') {
    area.append(button('Unload this recording', () => call(ctx, () => model.unload(slot)), '', 'close'))
  }
  return area
}

function analysisWindow(ctx: Workbench, model: InspectorModel, slot: Slot) {
  const area = section('Analysis window')
  const selected = model.window(slot)
  const recording = ctx.session.media(slot)
  if (!recording || !selected) {
    area.append(paragraph('Load a recording to set the frame range.'))
    return area
  }
  const form = node('form', 'sn-inspector-form')
  const inputRow = node('div', 'sn-inspector-pair')
  const status = paragraph('')
  status.setAttribute('aria-live', 'polite')
  const frameInput = (index: number) => {
    const input = node('input')
    input.type = 'number'
    input.required = true
    input.min = '1'
    input.max = String(recording.media.frameCount)
    input.step = '1'
    input.value = String(index + 1)
    return input
  }
  const start = frameInput(selected.startIndex)
  const end = frameInput(selected.endIndex)
  inputRow.append(labeled('Start frame', start), labeled('End frame', end))
  const set = node('button', '', 'Apply window')
  set.type = 'submit'
  form.append(inputRow, status, set)
  area.append(form)
  const update = () => {
    const span = end.valueAsNumber - start.valueAsNumber + 1
    const issue = Number.isNaN(span) ? 'Enter both frame numbers.' :
      span < 1 ? 'End frame must follow start frame.' : span > 300 ? 'The engine accepts up to 300 frames.' : ''
    end.setCustomValidity(issue)
    status.textContent = issue || span + (span === 1 ? ' frame' : ' frames') + ' · inclusive'
  }
  form.addEventListener('input', update)
  form.addEventListener('submit', event => {
    event.preventDefault()
    update()
    if (form.reportValidity()) call(ctx, () => model.setWindow(slot, start.valueAsNumber - 1, end.valueAsNumber - 1))
  })
  update()
  return area
}

function coordinateEntry(ctx: Workbench, model: InspectorModel) {
  const details = node('details', 'sn-inspector-details')
  details.append(node('summary', '', 'Add region by coordinates'))
  const form = node('form')
  const row = node('div', 'region-coordinate-grid')
  const inputs = ([['X (%)', 15], ['Y (%)', 15], ['Width (%)', 25], ['Height (%)', 25]] as const).map(([name, value]) => {
    const field = node('input')
    field.type = 'number'
    field.value = String(value)
    field.min = name.startsWith('X') || name.startsWith('Y') ? '0' : '0.01'
    field.max = '100'
    field.step = 'any'
    field.required = true
    row.append(labeled(name, field))
    return field
  })
  const role = choose('Region role', [['probe', 'Tracking probe'], ['anchor', 'Stabilization anchor']], 'probe', () => {})
  const apply = node('button', '', 'Add region')
  apply.type = 'submit'
  form.append(row, role, apply)
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!form.reportValidity()) return
    const [x, y, width, height] = inputs.map(field => field.valueAsNumber / 100)
    if (x + width > 1 || y + height > 1) {
      ctx.report(new Error('The region must fit within the oriented source.'))
      return
    }
    model.addRegion({ x, y, width, height }, role.value === 'anchor' ? 'anchor' : 'probe')
  })
  details.append(form)
  return details
}

function probeSection(ctx: Workbench, model: InspectorModel, slot: Slot) {
  const all = ctx.session.probes(slot)
  const area = section('Probe regions')
  if (ctx.session.media(slot)) area.append(coordinateEntry(ctx, model))
  if (!all.length) {
    area.append(paragraph('Drag on the source monitor with the probe or anchor tool.'))
    return area
  }
  const options: [string, string][] = [['', 'Full supported area'], ...all.map((probe): [string, string] =>
    [probe.id, probe.id + ' · ' + human(probe.role)])]
  area.append(labeled('Selected region', choose('Selected region', options, ctx.region ?? '', id => {
    call(ctx, () => model.setRegion(id || undefined))
  })))
  const active = all.find(probe => probe.id === ctx.region)
  if (!active) return area
  const {x, y, width, height} = active.rect
  const ratio = (value: number) => num(100 * value, 1) + '%'
  detail(area, [
    ['Origin X / Y', ratio(x) + ' / ' + ratio(y)],
    ['Width × height', ratio(width) + ' × ' + ratio(height)],
    ['Coordinate space', 'Oriented source']
  ])
  area.append(button('Remove region ' + active.id, () => call(ctx, () => model.removeRegion(active.id)), '', 'close'))
  return area
}

function resultSection(ctx: Workbench, slot: Slot, summary: AnalysisSummary | null) {
  const area = section('Measurement provenance')
  if (!summary) {
    area.append(paragraph('Run an analysis with at least one probe to populate measurements.'))
    return area
  }
  const probe = summary.settings.regions.find(region => region.id === ctx.region && region.role === 'probe') ??
    summary.settings.regions.find(region => region.role === 'probe')
  const selected = probe ? summary.metrics.find(metric => metric.region === probe.id && metric.kind === 'frequency' &&
    metric.interpretation === 'optical-baseband' && metric.id === probe.id + '.frequency') : undefined
  detail(area, [
    ['Status', readable(summary.status)],
    ['Engine revision', String(summary.revision)],
    ['Measured frames', (summary.settings.window.startIndex + 1) + '–' + (summary.settings.window.endIndex + 1)],
    ['Analysis raster', summary.size.width + ' × ' + summary.size.height + ' px'],
    ['Timing', readable(summary.timing)],
    ['Source PTS span', seconds(summary.intervalUs[1] - summary.intervalUs[0])]
  ])
  if (selected && probe) {
    detail(area, [
      ['Probe ' + probe.id, measurement(selected)],
      ['Nominal 95%', selected.interval95 ? interval(selected.interval95, selected.unit) : 'Withheld'],
      ...(selected.uncertaintyMethod ? [['Interval model', readable(selected.uncertaintyMethod)] as const] : [])
    ])
  }
  if (JSON.stringify(summary.settings.regions) !== JSON.stringify(ctx.session.probes(slot))) {
    area.append(paragraph('Probe edits require a fresh analysis.'))
  }
  const limitations = summary.limitations
  if (limitations.length && (ctx.view === 'science' || ctx.view === 'acoustic' || ctx.view === 'evidence')) {
    const disclosures = node('details', 'sn-inspector-details')
    disclosures.append(node('summary', '', 'Measurement limitations'))
    const list = node('ul')
    for (const limitation of limitations) list.append(node('li', '', readable(limitation)))
    disclosures.append(list)
    area.append(disclosures)
  }
  return area
}

function revealSection(ctx: Workbench, model: InspectorModel, slot: Slot, summary: AnalysisSummary | null, signal: AbortSignal) {
  const area = section('Motion reveal')
  const gain = numerical('Requested gain', ctx.gain, 1, 100, .1, value => call(ctx, () => model.setGain(value)))
  area.append(labeled('Requested gain ×', gain))
  const effective = node('span')
  const supported = node('span')
  const status = node('span')
  const update = () => {
    const candidate = model.amplified()
    const original = ctx.frame(slot)
    const frame = candidate?.ptsUs === original?.ptsUs && candidate?.requestedGain === ctx.gain &&
      candidate?.revision === (summary?.revision ?? null) ? candidate : null
    effective.textContent = frame ? num(frame.effectiveGain, 2) + '×' : '—'
    supported.textContent = frame ? num(100 * frame.supportedCoverage, 1) + '%' : '—'
    status.textContent = frame ? frame.reason ? readable(frame.reason) : 'Available' : 'Awaiting preview'
  }
  update()
  document.addEventListener('sonophase:frame', event => {
    if ((event as CustomEvent<{slot: Slot}>).detail?.slot === slot) update()
  }, { signal })
  detail(area, [['Effective gain', effective], ['Render coverage', supported], ['Preview', status]])
  if (summary) {
    const field = ctx.session.engine.getFieldInfo(slot, summary.revision)
    if (field.status === 'AVAILABLE' && field.maxSafeMagnificationGain !== undefined) {
      detail(area, [['Supported gain limit', num(field.maxSafeMagnificationGain, 2) + '×']])
    }
  }
  const exportControl = button('Export clip and timing sidecar', () => call(ctx, () => model.exportVideo()), '', 'down')
  exportControl.disabled = !ctx.session.media(slot) || !model.window(slot) || ctx.snapshot.activeOperation !== null
  area.append(exportControl, paragraph('The viewer reports the applied gain and supported pixels for the current frame.'))
  return area
}

function compareTrace(ctx: Workbench, before: AnalysisSummary, after: AnalysisSummary, region: string) {
  const samples = (['before', 'after'] as const).flatMap((slot, index) => {
    const summary = index === 0 ? before : after
    const media = ctx.session.media(slot)
    if (!media) return []
    const trace = ctx.session.engine.getRegionPlots(slot, summary.revision, region)
    if (!trace) return []
    return [{ origin: media.firstPtsUs + (slot === 'after' ? ctx.offsetUs : 0), trace, width: summary.size.width }]
  })
  if (samples.length !== 2) return null
  const left = samples[0].trace.timestampsUs[0] - samples[0].origin
  const right = samples[0].trace.timestampsUs.at(-1)! - samples[0].origin
  if (!(right > left)) return null
  const limit = samples.reduce((maximum, sample) => sample.trace.dxPx.reduce((top, value, index) =>
    sample.trace.valid[index] && Number.isFinite(value) ? Math.max(top, Math.abs(100 * value / sample.width)) : top, maximum), 0)
  if (!(limit > 0)) return null
  const area = section('Aligned motion traces')
  const canvas = node('canvas', 'comparison-trace')
  canvas.width = 300
  canvas.height = 100
  canvas.setAttribute('aria-label', 'Signed horizontal displacement traces for both recordings at the current alignment')
  canvas.setAttribute('role', 'img')
  const graph = canvas.getContext('2d')
  if (!graph) return null
  const bounds = { x: 40, y: 9, width: 250, height: 64 }
  graph.fillStyle = '#17181a'
  graph.fillRect(0, 0, canvas.width, canvas.height)
  graph.font = '10px monospace'
  graph.strokeStyle = '#45474a'
  graph.fillStyle = '#b7b9bd'
  for (const fraction of [0, .5, 1]) {
    const y = bounds.y + fraction * bounds.height
    graph.beginPath()
    graph.moveTo(bounds.x, y)
    graph.lineTo(bounds.x + bounds.width, y)
    graph.stroke()
    graph.fillText(((1 - 2 * fraction) * limit).toFixed(2), 1, y + 3)
  }
  graph.fillText((left / 1e6).toFixed(2) + ' s', bounds.x, 90)
  graph.fillText((right / 1e6).toFixed(2) + ' s', 250, 90)
  for (const [index, sample] of samples.entries()) {
    graph.strokeStyle = index === 0 ? '#c6dc79' : '#69bed9'
    graph.beginPath()
    let join = false
    for (const [i, pts] of sample.trace.timestampsUs.entries()) {
      const time = pts - sample.origin
      const value = 100 * sample.trace.dxPx[i] / sample.width
      if (time < left || time > right || !sample.trace.valid[i] || !Number.isFinite(value)) { join = false; continue }
      const x = bounds.x + bounds.width * (time - left) / (right - left)
      const y = bounds.y + bounds.height * (1 - value / limit) / 2
      if (join) graph.lineTo(x, y)
      else graph.moveTo(x, y)
      join = true
    }
    graph.stroke()
  }
  area.append(paragraph('Probe ' + region + ' · signed X displacement (% of oriented source width)'),
    canvas, paragraph('Take A in lime · Take B in blue · gaps indicate invalid or missing observations'))
  return area
}

function comparisonSection(ctx: Workbench, model: InspectorModel) {
  const area = section('Linked alignment')
  const offset = numerical('After offset in milliseconds', ctx.offsetUs / 1000, -86_400_000, 86_400_000, 0.001,
    value => call(ctx, () => model.setOffset(value)))
  area.append(labeled('After offset (ms)', offset), paragraph('Positive offsets display a later frame in the after recording.'))

  const status = ctx.snapshot.comparison
  const compare = section('Measurement comparison')
  const independent = node('input')
  independent.type = 'checkbox'
  independent.checked = status?.acquisition === 'independent'
  const declaration = node('label', 'sn-inspector-check')
  declaration.append(independent, node('span', '', 'These recordings were acquired independently'))
  const common = node('input')
  common.type = 'checkbox'
  common.checked = status?.phaseReference === 'common-oriented-axes'
  const axes = node('label', 'sn-inspector-check')
  axes.append(common, node('span', '', 'Both takes use a common oriented phase reference'))
  compare.append(declaration, axes)
  const submit = button('Compute comparison', () => call(ctx, () => model.compare(independent.checked, common.checked)))
  submit.disabled = !ctx.snapshot.before?.analysis || !ctx.snapshot.after?.analysis || ctx.snapshot.activeOperation !== null
  compare.append(submit)
  if (!status) {
    compare.append(paragraph('Analyze a matching probe in both takes to compare measurements.'))
    return [area, compare]
  }
  detail(compare, [
    ['Outcome', readable(status.outcome)],
    ['Frequency status', readable(status.frequencyStatus)],
    ['Difference', status.differenceHz === null ? 'Withheld' : num(status.differenceHz) + ' Hz'],
    ['Nominal 95%', status.interval95Hz ? interval(status.interval95Hz, 'Hz') : 'Withheld'],
    ['Phase status', readable(status.phaseStatus)],
    ['Phase shift', status.phaseDifferenceDeg === null ? 'Withheld' : num(status.phaseDifferenceDeg) + '°'],
    ...(status.phaseIntervalOffsets95Deg ? [['Phase interval offsets', interval(status.phaseIntervalOffsets95Deg, '°')] as const] : []),
    ...(status.phaseSystematicDeg !== null ? [['Readout bound', '±' + num(status.phaseSystematicDeg) + '°'] as const] : [])
  ])
  for (const reason of status.reasons) compare.append(paragraph(readable(reason)))
  const before = ctx.snapshot.before?.analysis
  const after = ctx.snapshot.after?.analysis
  const trace = before && after && status.regionId ? compareTrace(ctx, before, after, status.regionId) : null
  return trace ? [area, compare, trace] : [area, compare]
}

export function renderInspector(ctx: Workbench, model: InspectorModel, host: HTMLElement): void {
  const scroll = host.dataset.inspectorView === ctx.view ? host.querySelector('.sn-inspector-body')?.scrollTop : 0
  host.dataset.inspectorView = ctx.view
  mounted.get(host)?.abort()
  const lifetime = new AbortController()
  mounted.set(host, lifetime)
  const slot = ctx.slot
  const take = ctx.snapshot[slot]
  const summary = take?.analysis ?? null
  const content = node('div', 'sn-inspector')
  const header = node('header', 'sn-inspector-head')
  const label = ctx.view === 'media' ? 'Media inspector' : ctx.view === 'compare' ? 'Comparison inspector' : 'Inspector'
  header.append(node('h2', '', label),
    choose('Active recording', [['before', 'Before'], ['after', 'After']], slot, next => ctx.selectSlot(next)))
  content.append(header)
  const body = node('div', 'sn-inspector-body')
  const operation = ctx.snapshot.activeOperation
  if (operation) {
    const status = section(readable(operation.kind))
    const progress = node('progress')
    progress.max = 1
    progress.value = operation.fraction
    progress.setAttribute('aria-label', readable(operation.stage ?? operation.kind))
    status.append(paragraph(readable(operation.stage ?? 'Working')), progress,
      button('Cancel operation', () => ctx.session.engine.cancelActiveJob()))
    body.append(status)
  }
  if (ctx.view === 'compare') {
    const [alignment, result, trace] = comparisonSection(ctx, model)
    body.append(alignment, result)
    if (trace) body.append(collapsible(host, ctx.view, trace, true))
  }
  if (ctx.view === 'reveal') body.append(revealSection(ctx, model, slot, summary, lifetime.signal))
  body.append(collapsible(host, ctx.view, mediaSection(ctx, model, slot, lifetime.signal),
    ctx.view === 'media' || ctx.view === 'inspect'))
  if (ctx.view !== 'media' && ctx.view !== 'compare' && ctx.view !== 'evidence') {
    body.append(collapsible(host, ctx.view, analysisWindow(ctx, model, slot), ctx.view === 'inspect'),
      collapsible(host, ctx.view, probeSection(ctx, model, slot), ctx.view === 'inspect'))
    const analyze = button('Analyze selected window', () => call(ctx, () => ctx.analyze(slot)), 'sn-inspector-primary')
    analyze.disabled = !take || !ctx.session.probes(slot).some(probe => probe.role === 'probe') || operation !== null
    body.append(analyze)
  }
  if (ctx.view !== 'media' && ctx.view !== 'compare') {
    body.append(collapsible(host, ctx.view, resultSection(ctx, slot, summary), ctx.view !== 'evidence'))
  }
  content.append(body)
  host.replaceChildren(content)
  body.scrollTop = scroll ?? 0
}
