import type { AnalysisSettings, AnalysisSummary, FieldLayer, Metric, Slot, UncertaintyMethod } from '../../src/index'
import { loadAudioDisplay, readAcoustic, readField, readOptical } from '../analysis'
import type { Spectrogram } from '../analysis-spectrogram'
import type { Workbench } from './context'
import './science.css'

type Domain = readonly [number, number]
type View = 'science' | 'acoustic'
type AcousticBand = '100' | '320' | 'available'
type Paint = (frame: number | undefined) => void
type MapLayer = FieldLayer | 'direction' | 'source'
type Optics = ReturnType<typeof readOptical>
type AudioDisplay = Awaited<ReturnType<typeof loadAudioDisplay>>

const traceColors = ['#38bdf8', '#f59e0b', '#c084fc']
const intervalModel: Record<UncertaintyMethod, string> = {
  CIRCULAR_BLOCK: 'Circular block',
  EXACT_TIME_OU: 'Exact-time OU',
  NESTED_JOINT: 'Nested joint'
}
const fieldLayers: readonly [MapLayer, string][] = [
  ['source', 'Source only'], ['projectedAmpPx', 'Projected amplitude'], ['projectedPhaseRad', 'Projected phase'],
  ['amplitudeSigmaPx', 'Amplitude standard error'], ['coherenceMap', 'Optical–acoustic coherence'], ['direction', 'Motion direction']
]
const colorStops = [
  [11, 13, 36], [33, 56, 113], [24, 111, 130], [59, 162, 115], [195, 208, 83], [247, 172, 55], [246, 82, 57]
] as const

interface Selection {
  mediaId?: string
  probe?: string
  candidate?: string
  layer: MapLayer
  channel?: number
  band?: AcousticBand
}
const selections: Record<Slot, Selection> = {before: {layer: 'projectedAmpPx'}, after: {layer: 'projectedAmpPx'}}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function reason(value?: string | null) {
  if (!value) return 'Unavailable'
  if (!/^[A-Z0-9_]+$/.test(value)) return value
  const words = value.toLowerCase().replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function fixed(value: number, digits = 3) {
  return (Math.abs(value) >= 1000 || Math.abs(value) > 0 && Math.abs(value) < 0.001)
    ? value.toExponential(2) : Number(value.toFixed(digits)).toString()
}

function panel(title: string, meta = '') {
  const element = make('section', 'sn-science-panel')
  const header = make('header', 'sn-science-panel-head')
  header.append(make('h2', '', title))
  if (meta) header.append(make('span', 'sn-science-meta', meta))
  const body = make('div', 'sn-science-panel-body')
  element.append(header, body)
  return { element, header, body }
}

function note(node: HTMLElement, text: string) {
  node.replaceChildren(make('div', 'sn-science-note', text))
}

function select<T extends string>(label: string, entries: readonly (readonly [T, string])[], value: T | undefined, change: (value: T) => void) {
  const wrapper = make('label', 'sn-science-control')
  wrapper.append(make('span', '', label))
  const control = make('select')
  for (const [id, title] of entries) {
    const option = make('option', '', title)
    option.value = id
    control.append(option)
  }
  if (value !== undefined) control.value = value
  control.addEventListener('change', () => change(control.value as T))
  wrapper.append(control)
  return wrapper
}

function action(title: string, activate: () => void, disabled = false) {
  const control = make('button', 'sn-science-button', title)
  control.type = 'button'
  control.disabled = disabled
  control.addEventListener('click', activate)
  return control
}

function rowList(node: HTMLElement, rows: readonly (readonly [string, string])[]) {
  const list = make('dl', 'sn-science-list')
  for (const [label, value] of rows) {
    list.append(make('dt', '', label), make('dd', '', value))
  }
  node.append(list)
}

function analysisOptions(settings?: AnalysisSettings) {
  if (!settings) return {}
  const { regions, window, ...options } = settings
  return options
}

function measuredValue(metric: Metric) {
  if (metric.value === null) return reason(metric.reason)
  return fixed(metric.value) + (metric.unit === 'deg' ? '°' : ' ' + metric.unit)
}

function uncertaintyLines(metric: Metric, showModel = true): [string, string][] {
  return [
    ['Nominal 95% interval', metric.interval95 ? metric.interval95.map(value => fixed(value)).join(' to ') + (metric.unit === 'deg' ? '°' : ' ' + metric.unit) : 'Withheld'],
    ...(showModel && metric.uncertaintyMethod ? [['Interval model', intervalModel[metric.uncertaintyMethod]] as [string, string]] : []),
    ...(metric.systematicDeg == null ? [] : [['Readout bound', '±' + fixed(metric.systematicDeg) + '°'] as [string, string]])
  ]
}

function result(node: HTMLElement, label: string, value: string, meta?: string) {
  const reading = make('div', 'sn-science-result')
  reading.append(make('span', 'sn-science-result-label', label), make('strong', '', value))
  if (meta) reading.append(make('span', 'sn-science-result-meta', meta))
  node.append(reading)
}

function palette(value: number) {
  const t = Math.max(0, Math.min(1, value)) * (colorStops.length - 1)
  const a = colorStops[Math.floor(t)]
  const b = colorStops[Math.min(colorStops.length - 1, Math.ceil(t))]
  const fraction = t % 1
  return [
    Math.round(a[0] + (b[0] - a[0]) * fraction),
    Math.round(a[1] + (b[1] - a[1]) * fraction),
    Math.round(a[2] + (b[2] - a[2]) * fraction)
  ] as const
}

interface PlotArea {
  g: CanvasRenderingContext2D
  x: (data: number) => number
  y: (data: number) => number
  top: number
  bottom: number
  left: number
  right: number
}

interface ChartSpec {
  x: Domain
  y: Domain
  xlabel: string
  ylabel: string
  xtick?: (value: number) => string
  xAnchor?: number
  xTicks?: readonly number[]
  paint: (area: PlotArea) => void
  seek?: (value: number) => void
}

function axisTicks([min, max]: Domain, divisions: number, anchor = 0) {
  const estimate = (max - min) / divisions
  const base = 10 ** Math.floor(Math.log10(estimate))
  const ratio = estimate / base
  const step = (ratio <= 1.4 ? 1 : ratio <= 2.25 ? 2 : ratio <= 3.5 ? 2.5 : ratio <= 7.5 ? 5 : 10) * base
  const first = Math.ceil((min - anchor) / step - 1e-8)
  const last = Math.floor((max - anchor) / step + 1e-8)
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => (first + index) * step + anchor)
}

function tickLabel(value: number) {
  const magnitude = Math.abs(value)
  return magnitude !== 0 && (magnitude < 0.001 || magnitude >= 10_000)
    ? value.toExponential(1) : String(Number(value.toPrecision(4)))
}

function chartMargins(spec: ChartSpec) {
  return { left: spec.ylabel ? 68 : 23, right: 15, top: spec.ylabel ? 12 : 7, bottom: 33 }
}

function graph(node: HTMLElement, caption: string, spec: ChartSpec, updates: Paint[], resize: ResizeObserver) {
  const chart = make('canvas', 'sn-science-chart')
  const insets = chartMargins(spec)
  chart.setAttribute('aria-label', caption)
  const paint: Paint = (cursor) => {
    const width = chart.clientWidth
    const height = chart.clientHeight
    const compact = Boolean(spec.ylabel) && height < 94
    const top = compact ? 9 : insets.top
    const bottomMargin = compact ? 28 : insets.bottom
    if (width < 97 || height < top + bottomMargin + 8) return
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    if (chart.width !== Math.round(width * ratio) || chart.height !== Math.round(height * ratio)) {
      chart.width = Math.round(width * ratio)
      chart.height = Math.round(height * ratio)
    }
    const g = chart.getContext('2d')
    if (!g) return
    g.setTransform(ratio, 0, 0, ratio, 0, 0)
    g.fillStyle = '#14171c'
    g.fillRect(0, 0, width, height)
    const { left } = insets
    const bottom = height - bottomMargin, right = width - insets.right
    const x = (value: number) => left + (value - spec.x[0]) / (spec.x[1] - spec.x[0]) * (right - left)
    const y = (value: number) => bottom - (value - spec.y[0]) / (spec.y[1] - spec.y[0]) * (bottom - top)
    const area = { g, x, y, top, bottom, left, right }
    g.font = '11px monospace'
    g.lineWidth = 1
    g.fillStyle = '#9aa4b2'
    g.strokeStyle = '#242a33'
    const divisions = Math.max(3, Math.floor((right - left) / 53))
    for (const value of spec.xTicks ?? axisTicks(spec.x, divisions, spec.xAnchor)) {
      const px = x(value)
      const label = (spec.xtick ?? tickLabel)(value)
      const textWidth = g.measureText(label).width
      g.beginPath(); g.moveTo(px, top); g.lineTo(px, bottom); g.stroke()
      g.textAlign = px < textWidth / 2 + 4 ? 'left' : px + textWidth / 2 > width - 4 ? 'right' : 'center'
      g.fillText(label, px, bottom + 14)
    }
    if (spec.ylabel) {
      for (const value of axisTicks(spec.y, Math.max(2, Math.floor((bottom - top) / 26)))) {
        const py = y(value)
        g.strokeStyle = value === 0 && spec.y[0] < 0 ? '#3b4452' : '#242a33'
        g.beginPath(); g.moveTo(left, py); g.lineTo(right, py); g.stroke()
        g.textAlign = 'right'; g.fillText(tickLabel(value), left - 5, py + 3)
      }
      g.save()
      g.font = '600 11px sans-serif'
      if (g.measureText(spec.ylabel).width + 5 <= bottom - top) {
        g.textAlign = 'center'
        g.translate(11, (top + bottom) / 2)
        g.rotate(-Math.PI / 2)
        g.fillText(spec.ylabel, 0, 0)
      } else {
        g.textAlign = 'left'
        g.fillText(spec.ylabel, 6, height - 4)
      }
      g.restore()
    }
    g.font = '600 11px sans-serif'
    g.textAlign = 'center'
    g.fillText(spec.xlabel, (left + right) / 2, height - 4)
    g.save()
    g.beginPath(); g.rect(left, top, right - left, bottom - top); g.clip()
    spec.paint(area)
    if (spec.seek && cursor !== undefined && cursor >= spec.x[0] && cursor <= spec.x[1]) {
      g.strokeStyle = '#c6f135'
      g.lineWidth = 1.5
      g.beginPath(); g.moveTo(x(cursor), top); g.lineTo(x(cursor), bottom); g.stroke()
    }
    g.restore()
    g.strokeStyle = '#323a46'
    g.strokeRect(left, top, right - left, bottom - top)
    if (spec.seek) {
      const position = Math.max(spec.x[0], Math.min(spec.x[1], cursor ?? spec.x[0]))
      chart.setAttribute('aria-valuenow', String(Math.round(position)))
      chart.setAttribute('aria-valuetext', (spec.xtick ?? tickLabel)(position) + ' seconds')
    }
  }
  if (spec.seek) {
    chart.tabIndex = 0
    chart.setAttribute('role', 'slider')
    chart.setAttribute('aria-valuemin', String(spec.x[0]))
    chart.setAttribute('aria-valuemax', String(spec.x[1]))
    chart.addEventListener('pointerdown', event => {
      const { left, right } = insets
      const width = chart.clientWidth - left - right
      const x = Math.max(0, Math.min(1, (event.offsetX - left) / width))
      spec.seek?.(spec.x[0] + x * (spec.x[1] - spec.x[0]))
    })
    chart.addEventListener('keydown', event => {
      const step = (spec.x[1] - spec.x[0]) / 100
      const now = Number(chart.getAttribute('aria-valuenow') ?? spec.x[0])
      const target = event.key === 'Home' ? spec.x[0] : event.key === 'End' ? spec.x[1] :
        event.key === 'ArrowLeft' ? now - step : event.key === 'ArrowRight' ? now + step : null
      if (target === null) return
      event.preventDefault()
      spec.seek?.(Math.max(spec.x[0], Math.min(spec.x[1], target)))
    })
    updates.push(paint)
  } else {
    chart.setAttribute('role', 'img')
  }
  plots.set(chart, paint)
  resize.observe(chart)
  node.append(chart)
  return chart
}

const plots = new WeakMap<HTMLCanvasElement, Paint>()

function trace(area: PlotArea, xs: ArrayLike<number>, ys: ArrayLike<number>, color: string, valid?: Uint8Array, dashed = false) {
  const { g, x, y } = area
  g.strokeStyle = color
  g.lineWidth = 1.45
  g.setLineDash(dashed ? [3, 2] : [])
  g.beginPath()
  let continuous = false
  for (let i = 0; i < xs.length; i++) {
    if (!Number.isFinite(ys[i]) || valid && !valid[i]) {
      continuous = false
      continue
    }
    if (continuous) g.lineTo(x(xs[i]), y(ys[i]))
    else g.moveTo(x(xs[i]), y(ys[i]))
    continuous = true
  }
  g.stroke()
  g.setLineDash([])
}

function maximum(series: ArrayLike<number>, valid?: Uint8Array) {
  let max = 0
  for (let i = 0; i < series.length; i++) {
    if ((!valid || valid[i]) && Number.isFinite(series[i])) max = Math.max(max, Math.abs(series[i]))
  }
  return max
}

function legend(node: HTMLElement, values: readonly (readonly [string, string])[]) {
  const bar = make('div', 'sn-science-legend')
  for (const [label, color] of values) {
    const item = make('span', '', label)
    item.style.setProperty('--plot-color', color)
    bar.append(item)
  }
  node.append(bar)
}

function renderField(ctx: Workbench, slot: Slot, field: Optics['field'], layer: MapLayer, host: HTMLElement, setLegend: (text: string) => void) {
  if (field.status !== 'AVAILABLE' || !field.size || layer === 'source') return null
  const { width, height } = field.size
  const overlay = make('canvas', 'sn-science-field')
  overlay.width = width
  overlay.height = height
  overlay.setAttribute('aria-hidden', 'true')
  const g = overlay.getContext('2d')
  if (!g) return null
  let extent = 0
  const phase = layer === 'projectedPhaseRad'
  const coherence = layer === 'coherenceMap'
  const direction = layer === 'direction'
  const image = g.createImageData(width, height)
  const values = new Float32Array(width * height).fill(NaN)
  let count = 0
  for (let y = 0; y < height; y += 128) {
    for (let x = 0; x < width; x += 128) {
      const bounds = { x, y, width: Math.min(width - x, 128), height: Math.min(height - y, 128) }
      const tile = readField(ctx.session.engine, slot, field.revision, direction ? 'directionX' : layer, bounds)
      if (!tile?.valid) continue
      const vertical = direction ? readField(ctx.session.engine, slot, field.revision, 'directionY', bounds) : null
      for (let row = 0; row < bounds.height; row++) {
        for (let col = 0; col < bounds.width; col++) {
          const local = row * bounds.width + col
          const value = tile.values[local]
          if (!tile.valid[local] || !Number.isFinite(value)) continue
          const sx = x + col
          const sy = y + row
          count++
          if (direction) {
            const dy = vertical?.values[local]
            if (sx % 16 || sy % 16 || dy === undefined || !Number.isFinite(dy)) continue
            const dx = value * 6
            const vy = dy * 6
            g.fillStyle = '#fff99a'
            g.strokeStyle = '#fff99a'
            g.lineWidth = 1.2
            g.beginPath(); g.moveTo(sx - dx, sy - vy); g.lineTo(sx + dx, sy + vy); g.stroke()
            g.beginPath(); g.moveTo(sx + dx, sy + vy)
            g.lineTo(sx + dx * .5 - vy * .4, sy + vy * .5 + dx * .4)
            g.lineTo(sx + dx * .5 + vy * .4, sy + vy * .5 - dx * .4); g.fill()
          } else {
            values[sy * width + sx] = value
            extent = Math.max(extent, Math.abs(value))
          }
        }
      }
    }
  }
  if (!count) {
    setLegend(coherence ? reason(field.coherenceRegime) : 'No valid samples for this layer')
    return null
  }
  const maximum = phase ? Math.PI : coherence ? 1 : extent
  const minimum = phase ? -Math.PI : 0
  if (!direction) {
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i])) continue
      const rgb = palette(maximum === minimum ? 0 : (values[i] - minimum) / (maximum - minimum))
      const pixel = i * 4
      image.data[pixel] = rgb[0]
      image.data[pixel + 1] = rgb[1]
      image.data[pixel + 2] = rgb[2]
      image.data[pixel + 3] = 176
    }
    g.putImageData(image, 0, 0)
  }
  setLegend(direction ? 'Signed unit vectors' :
    phase ? '−π to +π rad' : fixed(minimum) + ' to ' + fixed(maximum) + (coherence ? ' γ²' : ' analysis px'))
  host.append(overlay)
  return overlay
}

function seriesPanel(
  target: ReturnType<typeof panel>, frequencies: ArrayLike<number>, power: ArrayLike<number>, units: string,
  updates: Paint[], resize: ResizeObserver, caption: string
) {
  if (frequencies.length < 2 || frequencies[0] === frequencies[frequencies.length - 1]) {
    note(target.body, 'No spectral bins are available.')
    return
  }
  const low = frequencies[0], high = frequencies[frequencies.length - 1]
  let peak = 0
  for (let index = 1; index < power.length; index++) if (power[index] > power[peak]) peak = index
  const peakHz = frequencies[peak] ?? low
  // Zoom the displayed band when the dominant peak would sit in the first 15% of the axis.
  const upper = (peakHz - low) / (high - low) < 0.15 ? Math.min(high, Math.max(low + 20, peakHz * 4)) : high
  graph(target.body, upper < high ? caption + ' · display band ' + Math.round(low) + '–' + Math.round(upper) + ' Hz' : caption, {
    x: [low, upper],
    y: [0, Math.max(1e-12, maximum(power) * 1.06)],
    xlabel: 'Frequency (Hz)', ylabel: units, paint: area => trace(area, frequencies, power, traceColors[0])
  }, updates, resize)
}

function renderOptical(ctx: Workbench, grid: HTMLElement, slot: Slot, selection: Selection,
  summary: AnalysisSummary | null, updates: Paint[], resize: ResizeObserver
) {
  const recording = ctx.session.media(slot)
  const probes = ctx.session.probes(slot)
  const origin = recording?.firstPtsUs ?? 0
  if (selection.probe && !probes.some(probe => probe.role === 'probe' && probe.id === selection.probe)) {
    selection.probe = undefined
    selection.candidate = undefined
  }
  const sharedProbe = probes.find(probe => probe.role === 'probe' && probe.id === ctx.region)?.id
  const data = summary ? readOptical(ctx.session.engine, slot, summary, selection.probe ?? sharedProbe, selection.candidate) : null
  const selectedProbe = selection.probe ?? data?.regionId ?? sharedProbe ?? probes.find(item => item.role === 'probe')?.id
  const left = panel('Measurement list')
  const source = panel('Source & spatial field')
  const spectrum = panel('Optical frequency spectrum')
  const displacement = panel('Displacement traces')
  const phase = panel('Relative phase')
  left.element.classList.add('sn-science-tree')
  source.element.classList.add('sn-science-source')
  spectrum.element.classList.add('sn-science-spectrum')
  displacement.element.classList.add('sn-science-traces')
  phase.element.classList.add('sn-science-phase')
  const specimenColumn = make('div', 'sn-science-specimen-column')
  specimenColumn.append(left.element, source.element)
  const readingsColumn = make('div', 'sn-science-readings-column')
  readingsColumn.append(spectrum.element, displacement.element, phase.element)
  grid.append(specimenColumn, readingsColumn)

  const tree = make('div', 'sn-science-tree-content')
  const sourceName = make('div', 'sn-science-tree-root', recording?.media.label ?? 'No recording')
  sourceName.title = sourceName.textContent ?? ''
  tree.append(sourceName, make('h3', '', 'Regions'))
  if (!probes.length) tree.append(make('p', '', 'Draw a probe on the source monitor.'))
  for (const probe of probes) {
    const item = action(probe.id + ' · ' + (probe.role === 'probe' ? 'Probe' : 'Anchor'), () => {
      selection.probe = probe.id
      selection.candidate = undefined
      ctx.refresh()
    }, probe.role !== 'probe')
    item.setAttribute('aria-pressed', String(probe.id === selectedProbe))
    tree.append(item)
  }
  const details = make('div', 'sn-science-tree-details')
  details.append(make('h3', '', 'Analysis'))
  if (summary) {
    rowList(details, [
      ['Revision', String(summary.revision)],
      ['Valid frames', (data?.plots ? String(data.usableFrames) : '—') + ' / ' + summary.frameCount],
      ['Tracking', data?.trackingMode ? reason(data.trackingMode) : '—'],
      ['Geometry', summary.size.width + ' × ' + summary.size.height + ' px']
    ])
  } else {
    details.append(make('p', '', 'No measured results.'))
  }

  const bar = make('div', 'sn-science-modebar')
  if (data?.candidates.length) {
    const candidates: readonly [string, string][] = [
      ['', 'Primary mode'], ...data.candidates.map((candidate): [string, string] =>
        [candidate.id, fixed(candidate.frequencyHz) + ' Hz · ' + reason(candidate.status)])
    ]
    bar.append(select('Candidate', candidates, selection.candidate ?? '', value => {
      selection.candidate = value || undefined
      ctx.refresh()
    }))
  }
  bar.append(action('Analyze', () => {
    const candidate = data?.candidate
    void ctx.analyze(slot, {
      ...analysisOptions(summary?.settings),
      spatialRegionId: selectedProbe,
      candidateFrequencyHz: undefined,
      spatialCandidateId: candidate?.fieldEligible ? candidate.id : undefined
    })
  }, !recording || !probes.some(probe => probe.role === 'probe')))
  left.body.append(tree, details, bar)

  const viewport = make('div', 'sn-science-source-wrap')
  viewport.append(ctx.monitor(slot, {label: 'Source recording', interactive: true}))
  const fieldLabel = make('span', 'sn-science-field-label')
  const key = make('i', 'sn-science-palette')
  const fieldControls = make('div', 'sn-science-field-controls')
  fieldControls.append(select('Layer', fieldLayers, selection.layer, layer => {
    selection.layer = layer
    ctx.refresh()
  }))
  const field = data?.field
  if (field?.status === 'AVAILABLE' && field.referenceTimeUs !== undefined && selection.layer !== 'source') {
    const ptsUs = field.referenceTimeUs
    fieldControls.append(action('Reference frame', () => { void ctx.seekTime(ptsUs, slot) }))
  }
  if (selection.layer !== 'source' && selection.layer !== 'direction') fieldControls.append(key)
  fieldControls.append(fieldLabel)
  source.body.append(viewport, fieldControls)
  if (!field || field.status !== 'AVAILABLE') {
    fieldLabel.textContent = field ? reason(field.reason) : 'Analyze a probe to measure a field.'
    key.hidden = true
  } else if (selection.layer !== 'source') {
    const stage = viewport.querySelector<HTMLElement>('.monitor-stage') ?? viewport
    const overlay = renderField(ctx, slot, field, selection.layer, stage, text => { fieldLabel.textContent = text })
    if (overlay) {
      const scale = fieldLabel.textContent + ' · ' + fixed(field.frequencyHz) + ' Hz'
      const update: Paint = ptsUs => {
        overlay.style.transform = 'translate(' + ctx.pan.x + 'px, ' + ctx.pan.y + 'px) scale(' + ctx.zoom + ')'
        overlay.hidden = ptsUs !== field.referenceTimeUs
        fieldLabel.textContent = overlay.hidden ? 'Field shown at its reference frame' : scale
        key.hidden = overlay.hidden
      }
      update(ctx.frame(slot)?.ptsUs)
      updates.push(update)
    } else {
      key.hidden = true
    }
  }

  const series = data?.plots
  if (series) {
    seriesPanel(spectrum, series.spectrum.frequenciesHz, series.spectrum.power, 'Variance fraction', updates, resize,
      'Optical spectrum for probe ' + data.regionId + ' in fractional detrended variance')
    const frequency = summary?.metrics.find(metric => metric.id === (data.candidate?.id ?? data.regionId + '.frequency'))
    if (frequency) {
      const interpretation = frequency.interpretation === 'conditional-audio' ? 'Conditional audio' : 'Optical baseband'
      result(spectrum.body, data.regionId + ' · ' + interpretation, measuredValue(frequency))
      if (frequency.value !== null) {
        const uncertainty = make('div', 'sn-science-spectrum-foot')
        for (const [label, value] of uncertaintyLines(frequency)) {
          const reading = make('span', '', label === 'Nominal 95% interval' ? 'Nominal 95% ' + value : value)
          reading.title = label
          uncertainty.append(reading)
        }
        spectrum.body.append(uncertainty)
      }
    } else if (data.candidate?.status === 'DISCOVERY_ONLY') {
      result(spectrum.body, 'Discovery only', fixed(data.candidate.frequencyHz) + ' Hz')
    }
    const domain: Domain = [series.timestampsUs[0], series.timestampsUs.at(-1) ?? series.timestampsUs[0]]
    const max = 1.08 * Math.max(.01, maximum(series.dxPx, series.valid), maximum(series.dyPx, series.valid),
      series.model ? maximum(series.model.fittedPx, series.valid) : 0)
    if (domain[1] > domain[0]) {
      graph(displacement.body, 'Signed image-plane displacement for probe ' + data.regionId, {
        x: domain, y: [-max, max], xlabel: 'Source time (s)', ylabel: 'Analysis px', xAnchor: origin,
        xtick: time => ((time - origin) / 1e6).toFixed(2),
        seek: ptsUs => { void ctx.seekTime(Math.round(ptsUs), slot) },
        paint: area => {
          trace(area, series.timestampsUs, series.dxPx, traceColors[0], series.valid)
          trace(area, series.timestampsUs, series.dyPx, traceColors[1], series.valid)
          if (series.model) trace(area, series.timestampsUs, series.model.fittedPx, traceColors[2], series.valid, true)
        }
      }, updates, resize)
      legend(displacement.body, [['X observed', traceColors[0]], ['Y observed', traceColors[1]],
        ...(series.model ? [['Projected fit', traceColors[2]] as const] : [])])
    } else {
      note(displacement.body, 'The analysis window has no distinct timestamps.')
    }
  } else {
    const why = summary && summary.status !== 'ANALYZED' ? reason(summary.status) : 'Analyze a probe to calculate measurements.'
    note(spectrum.body, why)
    note(displacement.body, why)
  }

  const phaseSelection = make('div', 'sn-science-phase-controls')
  const probesOnly = probes.filter(item => item.role === 'probe')
  const p = data?.phase
  const m = data?.phaseMetric ?? null
  const previous = p?.pair
  const target = selection.probe ?? (probesOnly.some(item => item.id === previous?.targetRegionId) ? previous?.targetRegionId : selectedProbe)
  if (probesOnly.length >= 2 && target) {
    const options = probesOnly.filter(item => item.id !== target).map(item => [item.id, item.id] as const)
    let reference = options.find(([id]) => previous?.referenceRegionId === id)?.[0] ?? options[0][0]
    let mode: 'optical-baseband' | 'conditional-audio' = previous?.mode ?? 'optical-baseband'
    const measure = action('Measure', () => {
      void ctx.analyze(slot, { ...analysisOptions(summary?.settings), phasePair: { referenceRegionId: reference, targetRegionId: target, mode } })
    })
    measure.setAttribute('aria-label', 'Measure pair')
    phaseSelection.append(
      make('span', '', 'Target ' + target),
      select('Ref.', options, reference, value => { reference = value }),
      select('Mode', [['optical-baseband', 'Optical'], ['conditional-audio', 'Conditional']], mode, value => { mode = value }),
      measure
    )
  }
  if (m?.value != null && p) {
    const pair = p.pair.targetRegionId + ' − ' + p.pair.referenceRegionId
    result(phase.body, pair, measuredValue(m), m.uncertaintyMethod ? intervalModel[m.uncertaintyMethod] : undefined)
    rowList(phase.body, uncertaintyLines(m, false))
    const interval = m.interval95
    const value = m.value
    const bound = m.systematicDeg
    const low = Math.min(-180, interval?.[0] ?? value, bound === null ? value : value - bound)
    const high = Math.max(180, interval?.[1] ?? value, bound === null ? value : value + bound)
    const chart = graph(phase.body, 'Relative phase in degrees. Blue: nominal 95% interval. Orange: rolling-shutter readout bound.', {
      x: [low, high], y: [0, 1], xlabel: 'Phase (°)', ylabel: '',
      xTicks: low === -180 && high === 180 ? [-180, -90, 0, 90, 180] : undefined,
      paint: ({g, x, y}) => {
        const whisker = ([left, right]: Domain, level: number, color: string) => {
          g.strokeStyle = color
          g.lineWidth = 2
          g.beginPath()
          g.moveTo(x(left), y(level))
          g.lineTo(x(right), y(level))
          for (const edge of [left, right]) {
            g.moveTo(x(edge), y(level) - 3)
            g.lineTo(x(edge), y(level) + 3)
          }
          g.stroke()
        }
        if (bound !== null) whisker([value - bound, value + bound], .26, traceColors[1])
        if (interval) whisker(interval, .7, traceColors[0])
        g.fillStyle = traceColors[0]
        g.beginPath(); g.arc(x(value), y(.7), 3, 0, 2 * Math.PI); g.fill()
      }
    }, updates, resize)
    chart.classList.add('sn-science-phase-chart')
  } else {
    if (p) result(phase.body, p.pair.targetRegionId + ' − ' + p.pair.referenceRegionId, 'Withheld')
    phase.body.append(make('div', 'sn-science-note', p ? reason(p.reason) : 'Select two measured probes to estimate relative phase.'))
  }
  if (phaseSelection.childElementCount) phase.body.append(phaseSelection)
}

function spectrogramImage(data: Spectrogram, rowCount: number) {
  const canvas = document.createElement('canvas')
  canvas.width = data.timestampsUs.length
  canvas.height = rowCount
  const g = canvas.getContext('2d')
  if (!g) return null
  const pixels = g.createImageData(canvas.width, canvas.height)
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const value = data.levelDbfs[x * data.frequencyHz.length + rowCount - 1 - y]
      const rgb = Number.isNaN(value) ? [29, 41, 55] : palette((value + 90) / 90)
      const pixel = (y * canvas.width + x) * 4
      pixels.data[pixel] = rgb[0]
      pixels.data[pixel + 1] = rgb[1]
      pixels.data[pixel + 2] = rgb[2]
      pixels.data[pixel + 3] = 255
    }
  }
  g.putImageData(pixels, 0, 0)
  return canvas
}

function renderAudioPlots(ctx: Workbench, slot: Slot, origin: number,
  waveform: ReturnType<typeof panel>, spectrogram: ReturnType<typeof panel>, data: AudioDisplay,
  selection: Selection, displayControls: HTMLElement, updates: Paint[], resize: ResizeObserver
) {
  const source = data.waveform
  if (source.status !== 'AVAILABLE') {
    note(waveform.body, reason(source.status))
    note(spectrogram.body, reason(source.status))
    return
  }
  waveform.body.replaceChildren()
  spectrogram.body.replaceChildren()
  const domain = data.intervalUs
  const timeSpec = {
    x: domain, xAnchor: origin, xlabel: 'Source time (s)', xtick: (time: number) => ((time - origin) / 1e6).toFixed(2),
    seek: (ptsUs: number) => { void ctx.seekTime(Math.round(ptsUs), slot) }
  }
  const peak = source.bins.reduce((max, bin) => Math.max(max, Math.abs(bin.min ?? 0), Math.abs(bin.max ?? 0)), 0)
  const amplitude = peak ? Math.max(.1, Math.ceil(peak * 11) / 10) : 1
  graph(waveform.body, 'Native audio waveform in normalized PCM amplitude', {
    ...timeSpec, y: [-amplitude, amplitude], ylabel: 'Normalized PCM',
    paint: ({g, x, y}) => {
      g.strokeStyle = traceColors[0]
      g.lineWidth = 1.2
      g.beginPath()
      for (const bin of source.bins) {
        if (bin.min === null || bin.max === null) continue
        const horizontal = x((bin.startUs + bin.endUs) / 2)
        g.moveTo(horizontal, y(bin.min))
        g.lineTo(horizontal, y(bin.max))
        if (bin.min === bin.max) g.lineTo(horizontal + 1, y(bin.max))
      }
      g.stroke()
    }
  }, updates, resize)
  const stft = data.spectrogram
  if (!stft || stft.frequencyHz.length < 2 || !stft.valid.some(Boolean)) {
    note(spectrogram.body, 'No contiguous native PCM window supports the spectrogram.')
    return
  }
  const rowsFor = (band: AcousticBand) => {
    if (band === 'available') return stft.frequencyHz.length
    const firstOutside = stft.frequencyHz.findIndex(frequency => frequency > Number(band))
    return firstOutside === -1 ? stft.frequencyHz.length : firstOutside
  }
  const options: readonly (readonly [AcousticBand, string])[] = [
    ['100', '100 Hz'], ['320', '320 Hz'], ['available', 'Available band']
  ]
  const availableOptions = options.filter(([band]) => rowsFor(band) >= 2)
  const defaultBand = availableOptions.some(([band]) => band === '320') ? '320' : 'available'
  const initialBand = availableOptions.find(([band]) => band === selection.band)?.[0] ?? defaultBand
  const frequencyFor = (band: AcousticBand) => stft.frequencyHz[rowsFor(band) - 1]
  let image = spectrogramImage(stft, rowsFor(initialBand))
  if (!image) {
    note(spectrogram.body, 'The spectrogram could not be drawn.')
    return
  }
  const spec: ChartSpec = {
    ...timeSpec, y: [0, frequencyFor(initialBand)], ylabel: 'Frequency (Hz)',
    paint: ({g, left, right, top, bottom}) => {
      if (!image) return
      g.imageSmoothingEnabled = false
      const halfBin = (bottom - top) / (image.height - 1) / 2
      g.drawImage(image, left, top - halfBin, right - left, bottom - top + 2 * halfBin)
    }
  }
  const chart = graph(spectrogram.body,
    'Native PCM spectrogram with time in seconds, frequency in hertz, and amplitude in dBFS', spec, updates, resize)
  const bandCaption = (band: AcousticBand) => '0–' + fixed(frequencyFor(band), 1) + ' Hz'
  const bandReadout = make('span', '', bandCaption(initialBand))
  displayControls.append(select('Upper frequency', availableOptions, initialBand, band => {
    const next = spectrogramImage(stft, rowsFor(band))
    if (!next) return
    selection.band = band
    image = next
    spec.y = [0, frequencyFor(band)]
    bandReadout.textContent = bandCaption(band)
    plots.get(chart)?.(ctx.frame(slot)?.ptsUs)
  }))
  const key = make('div', 'sn-science-colorbar')
  key.append(make('span', '', '−90'), make('i', 'sn-science-palette'), make('span', '', '0 dBFS'),
    bandReadout, make('span', '', stft.windowSamples + ' samples · Hann'))
  spectrogram.body.append(key)
  if (data.intervalUs[1] !== data.requestedIntervalUs[1]) {
    waveform.body.append(make('div', 'sn-science-caption', 'Preview limited to the displayed interval.'))
  }
}

function renderAcousticView(ctx: Workbench, grid: HTMLElement, slot: Slot, selection: Selection,
  summary: AnalysisSummary | null, updates: Paint[], resize: ResizeObserver, signal: AbortSignal
) {
  const recording = ctx.session.media(slot)
  const waveform = panel('Waveform')
  const spectrogram = panel('Spectrogram')
  const spectrum = panel('Acoustic spectrum')
  const association = panel('Optical–acoustic association')
  const settings = panel('Signal controls')
  settings.element.classList.add('sn-science-signal-panel')
  const controls = make('div', 'sn-science-acoustic-controls')
  const displayControls = make('div', 'sn-science-acoustic-controls')
  const analysisControls = make('div', 'sn-science-acoustic-controls')
  settings.body.append(controls, displayControls, analysisControls)
  waveform.element.classList.add('sn-science-waveform')
  spectrogram.element.classList.add('sn-science-spectrogram')
  spectrum.element.classList.add('sn-science-acoustic-spectrum')
  association.element.classList.add('sn-science-association')
  grid.append(settings.element, waveform.element, spectrogram.element, spectrum.element, association.element)
  if (!recording) {
    controls.append(make('span', '', 'Import a recording to inspect its native audio.'))
    for (const pane of [waveform, spectrogram, spectrum, association]) note(pane.body, 'No recording loaded.')
    return
  }
  const channels = recording.media.audio.channels ?? 1
  const channel = Math.min(selection.channel ?? summary?.settings.audioChannel ?? 0, channels - 1)
  const origin = recording.firstPtsUs
  const data = summary ? readAcoustic(ctx.session.engine, slot, summary, selection.probe) : null
  const latest = summary?.settings
  controls.append(
    make('h3', '', 'Native audio'),
    select('Channel', Array.from({ length: channels }, (_, index) => [String(index), String(index + 1)] as const), String(channel), value => {
      selection.channel = Number(value)
      ctx.refresh()
    }),
    make('span', 'sn-science-meta', recording.media.audio.state === 'available'
      ? [recording.media.audio.codec, recording.media.audio.sampleRate ? recording.media.audio.sampleRate + ' Hz' : null].filter(Boolean).join(' · ')
      : reason(recording.media.audio.state))
  )
  const exposure = make('input')
  const exposureLabel = make('label', 'sn-science-control')
  exposure.type = 'number'
  exposure.min = '0.001'
  exposure.step = 'any'
  exposure.value = latest?.exposureMs?.toString() ?? ''
  exposure.placeholder = 'Unknown'
  exposureLabel.append(make('span', '', 'Exposure (ms)'), exposure)
  analysisControls.append(make('h3', '', 'Cross-modal'), exposureLabel, action('Analyze channel', () => {
    if (!exposure.reportValidity()) return
    const options: Partial<Omit<AnalysisSettings, 'regions' | 'window'>> = {
      ...analysisOptions(latest), audioChannel: channel, exposureMs: exposure.value ? exposure.valueAsNumber : undefined
    }
    void ctx.analyze(slot, options)
  }, recording.media.audio.state !== 'available' || !ctx.session.probes(slot).some(item => item.role === 'probe')))

  if (data?.spectrum?.status === 'AVAILABLE' && data.spectrum.channel === channel) {
    seriesPanel(spectrum, data.spectrum.frequencyHz, data.spectrum.power, 'PCM amplitude²', updates, resize,
      'Engine acoustic spectrum for channel ' + (channel + 1))
  } else {
    const message = data?.spectrum && data.spectrum.channel === channel
      ? reason(data.spectrum.status) : 'Analyze this channel to calculate its native spectrum.'
    note(spectrum.body, message)
  }
  if (data?.alias && (latest?.audioChannel ?? 0) === channel) {
    const conditional = data.conditionalMetric
    result(association.body, 'Conditional frequency', conditional?.value != null ? measuredValue(conditional) : 'Withheld')
    rowList(association.body, [
      ['Status', reason(data.alias.status)],
      ['Optical baseband', data.alias.opticalBasebandHz == null ? 'Withheld' : fixed(data.alias.opticalBasebandHz) + ' Hz'],
      ['Association', data.association ? reason(data.association.status) : 'Withheld'],
      ['Coherence γ²', data.association?.gammaSquared == null ? 'Withheld' : fixed(data.association.gammaSquared)],
      ['Effective segments', data.association ? fixed(data.association.effectiveSegments) : '—']
    ])
    if (data.association?.gammaSquared != null && data.association.threshold != null) {
      association.body.append(make('div', 'sn-science-caption', 'Screening threshold γ² ' + fixed(data.association.threshold)))
    }
    association.body.append(make('div', 'sn-science-caption', 'Association can reflect shared excitation.'))
  } else {
    note(association.body, 'Analyze a probe in this channel to assess optical–acoustic association.')
  }

  displayControls.append(make('h3', '', 'Spectrogram'))
  note(waveform.body, 'Reading native PCM…')
  note(spectrogram.body, 'Reading native PCM…')
  const startUs = summary?.intervalUs[0] ?? origin
  const endIndex = latest?.window.endIndex ?? recording.media.frameCount - 1
  const end = ctx.session.engine.getFrameTiming(slot, endIndex)
  const endUs = Math.max(startUs + 1, end.ptsUs + Math.max(1, end.durationUs))
  void loadAudioDisplay(ctx.session.engine, slot, {startUs, endUs, channel, bins: 500}, signal).then(data => {
    if (!signal.aborted) renderAudioPlots(ctx, slot, origin, waveform, spectrogram, data, selection, displayControls, updates, resize)
  }).catch(error => {
    if (signal.aborted) return
    note(waveform.body, 'Native audio could not be read for this interval.')
    note(spectrogram.body, 'Native audio could not be read for this interval.')
    ctx.report(error)
  })
}

export function renderScience(ctx: Workbench, host: HTMLElement, mode: View) {
  const slot = ctx.slot
  const snapshot = ctx.snapshot[slot]
  const summary = snapshot?.analysis ?? null
  const selection = selections[slot]
  if (selection.mediaId !== snapshot?.mediaId) {
    Object.assign(selection, { mediaId: snapshot?.mediaId, probe: undefined, candidate: undefined, channel: undefined, band: undefined })
  }
  const grid = make('div', 'sn-science-grid sn-science-grid-' + mode)
  const updates: Paint[] = []
  const lifetime = new AbortController()
  const resize = new ResizeObserver(entries => {
    for (const entry of entries) {
      plots.get(entry.target as HTMLCanvasElement)?.(ctx.frame(slot)?.ptsUs)
    }
  })
  if (mode === 'science') renderOptical(ctx, grid, slot, selection, summary, updates, resize)
  else renderAcousticView(ctx, grid, slot, selection, summary, updates, resize, lifetime.signal)
  host.append(grid)
  const updateCursor = (event: Event) => {
    if ((event as CustomEvent<{ slot: Slot }>).detail?.slot !== slot) return
    const ptsUs = ctx.frame(slot)?.ptsUs
    for (const update of updates) update(ptsUs)
  }
  document.addEventListener('sonophase:frame', updateCursor, { signal: lifetime.signal })
  return () => {
    lifetime.abort()
    resize.disconnect()
  }
}
