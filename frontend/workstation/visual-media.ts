import type { Slot } from '../../src/index'
import type { Workbench } from './context'
import { timecode } from './dom'
import './visual-media.css'

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function action(label: string, handler: () => void, className = '') {
  const button = element('button', `media-action ${className}`, label)
  button.type = 'button'
  button.addEventListener('click', handler)
  return button
}

function sourceName(ctx: Workbench, slot: Slot) {
  return ctx.session.media(slot)?.media.label ?? (slot === 'before' ? 'Source 1' : 'Source 2')
}

function monitorSection(ctx: Workbench, slot: Slot, title: string, kind: 'source' | 'amplified' | 'difference', interactive = false) {
  const section = element('section', 'media-monitor-panel')
  section.append(ctx.monitor(slot, { kind, label: title, interactive, gainReadout: kind === 'amplified' }))
  return section
}

function renderBin(ctx: Workbench, host: HTMLElement) {
  const bin = element('section', 'media-bin')
  const header = element('div', 'media-bin-heading')
  header.append(element('span', 'media-bin-title', 'Media pool'), element('span', 'media-bin-path', 'Local recordings'))
  const tools = element('div', 'media-bin-tools')
  tools.append(action('+ Import', () => ctx.pickMedia(ctx.slot)), action('Load calibration fixtures', () => { void ctx.loadDemo('calibration') }))
  header.append(tools)
  const content = element('div', 'media-bin-content')
  const tree = element('div', 'media-bin-tree')
  tree.setAttribute('aria-label', 'Media library')
  tree.append(element('div', 'media-tree-active', '▾  Recordings'), element('div', 'media-tree-item', 'Local media'))
  const grid = element('div', 'media-bin-grid')
  let active = true
  for (const slot of ['before', 'after'] as const) {
    const recording = ctx.session.media(slot)
    if (!recording) continue
    const tile = element('button', `media-bin-tile${ctx.slot === slot ? ' is-selected' : ''}`)
    tile.type = 'button'
    tile.title = `Select ${recording.media.label}`
    tile.setAttribute('aria-pressed', String(ctx.slot === slot))
    const preview = element('div', 'media-bin-thumbnail')
    const image = element('img', 'media-bin-image')
    image.alt = ''
    preview.append(image)
    const caption = element('span', 'media-bin-caption', recording.media.label)
    const meta = element('span', 'media-bin-meta', `${recording.media.sourceSize.width} × ${recording.media.sourceSize.height}  ·  ${recording.media.frameCount} frames`)
    tile.append(preview, caption, meta)
    tile.addEventListener('click', () => ctx.selectSlot(slot))
    grid.append(tile)
    void ctx.thumbnail(slot, 0).then(url => { if (active) image.src = url }).catch(error => { if (active) ctx.report(error) })
  }
  if (!grid.childElementCount) {
    const empty = element('div', 'media-bin-empty', 'Import a recording to inspect its frames and metadata.')
    grid.append(empty)
  }
  content.append(tree, grid)
  bin.append(header, content)
  host.append(bin)
  return () => { active = false }
}

function inspectionBrowser(ctx: Workbench) {
  const browser = element('aside', 'media-source-browser')
  browser.setAttribute('aria-label', 'Source browser')
  browser.append(element('div', 'media-source-browser-title', 'Media pool'))
  const group = element('div', 'media-source-group', '▾  Recordings')
  browser.append(group)
  for (const slot of ['before', 'after'] as const) {
    const source = ctx.session.media(slot)
    const button = action('', () => source ? ctx.selectSlot(slot) : ctx.pickMedia(slot),
      `media-source-row${slot === ctx.slot ? ' is-active' : ''}`)
    button.setAttribute('aria-pressed', String(slot === ctx.slot))
    button.append(element('span', 'media-source-key', slot === 'before' ? 'A' : 'B'))
    const description = element('span', 'media-source-description')
    description.append(element('strong', '', slot === 'before' ? 'Take A' : 'Take B'),
      element('small', '', source?.media.label ?? 'Import recording'))
    button.append(description)
    browser.append(button)
  }
  return browser
}

function comparisonClock(ctx: Workbench) {
  const deck = element('section', 'media-compare-deck')
  deck.setAttribute('aria-label', 'Linked source timing')
  const sourceTimes = element('div', 'media-compare-times technical')
  const first = element('span')
  const second = element('span')
  sourceTimes.append(first, second)
  const current = element('time', 'media-compare-pts technical')
  const frame = element('div', 'media-compare-frame')
  const reference = element('span', '', 'A · Presentation time')
  const index = element('span', 'technical')
  frame.append(reference, index)
  deck.append(sourceTimes, current, frame)
  function update() {
    const a = ctx.frame('before')
    const b = ctx.frame('after')
    first.textContent = 'A  ' + (a ? timecode(a.ptsUs) : '—')
    second.textContent = 'B  ' + (b ? timecode(b.ptsUs) : '—')
    current.textContent = a ? timecode(a.ptsUs) : '—'
    index.textContent = a ? 'Frame ' + String(a.index + 1).padStart(3, '0') : 'No frame'
  }
  update()
  document.addEventListener('sonophase:frame', update)
  return { deck, cleanup: () => document.removeEventListener('sonophase:frame', update) }
}

export function renderMedia(ctx: Workbench, host: HTMLElement, mode: 'media' | 'inspect' | 'reveal' | 'compare'): void | (() => void) {
  host.classList.add('media-workspace')
  if (mode === 'media') {
    const monitor = element('div', 'media-primary-monitor')
    monitor.append(monitorSection(ctx, ctx.slot, 'Source monitor', 'source', true))
    host.append(monitor)
    return renderBin(ctx, host)
  }

  if (mode === 'inspect') {
    const head = element('div', 'media-workspace-heading')
    head.append(element('span', '', 'Source inspection'), element('span', 'media-heading-subtle', 'Frame-accurate source monitor'))
    const controls = element('div', 'media-view-controls')
    controls.append(action('Source 1', () => ctx.selectSlot('before'), ctx.slot === 'before' ? 'is-active' : ''),
      action('Source 2', () => ctx.selectSlot('after'), ctx.slot === 'after' ? 'is-active' : ''))
    head.append(controls)
    const content = element('div', 'media-inspection-content')
    const monitor = element('div', 'media-inspection-monitor')
    monitor.append(monitorSection(ctx, ctx.slot, sourceName(ctx, ctx.slot), 'source', true))
    content.append(inspectionBrowser(ctx), monitor)
    host.append(head, content)
    return
  }

  if (mode === 'reveal') {
    const head = element('div', 'media-workspace-heading')
    head.append(element('span', '', 'Source comparison'), element('span', 'media-heading-subtle', 'Synchronized to the same observed frame'))
    const pair = element('div', 'media-paired-monitors')
    pair.append(monitorSection(ctx, ctx.slot, 'Original · 1×', 'source', true),
      monitorSection(ctx, ctx.slot, 'Amplified', 'amplified'))
    host.append(head, pair)
    return
  }

  const head = element('div', 'media-workspace-heading')
  head.append(element('span', '', 'Comparison'), element('span', 'media-heading-subtle', `Source alignment  ${ctx.offsetUs / 1000} ms`))
  const pair = element('div', 'media-comparison-monitors')
  pair.append(monitorSection(ctx, 'before', 'Source 1', 'source', true),
    monitorSection(ctx, 'before', 'Difference · contrast ×4', 'difference'),
    monitorSection(ctx, 'after', 'Source 2', 'source', true))
  const clock = comparisonClock(ctx)
  host.append(head, pair, clock.deck)
  return clock.cleanup
}
