import { FrontendSession, evidenceDownload, requestAssistance, videoDownloads, type DownloadData } from '../index'
import { createWorkstationSession } from './firebase-bootstrap'
import type { ColorFrame, EngineEvent, Point, ProcessedFrame, Rect, Region, RegionPlots, Slot, WindowSelection } from '../../src/index'
import { views, type AnalysisOptions, type MonitorOptions, type View, type Workbench } from './context'
import { button, choose, human, icon, iconButton, node, timecode } from './dom'
import { renderEvidence } from './evidence-screen'
import { renderInspector } from './inspector'
import { createMonitor, pixelDifference } from './monitors'
import { renderScience } from './science'
import { renderTimeline, type Transport } from './timeline'
import { renderMedia } from './visual-media'
import beforeSample from './demo/synthetic-before.webm?url'
import afterSample from './demo/synthetic-after.webm?url'
import beforeDemo from './demo/submission-before.webm?url'
import afterDemo from './demo/submission-after.webm?url'
import './workstation.css'

const slots = ['before', 'after'] as const
const slotLabels = [['before', 'Take A'], ['after', 'Take B']] as const
const viewRoute = (): View => views.find(([id]) => '#' + id === location.hash)?.[0] ?? 'media'
const calibrationProbes: readonly Rect[] = [
  { x: 0.16, y: 0.12, width: 0.44, height: 0.29 },
  { x: 0.16, y: 0.59, width: 0.44, height: 0.27 }
]
const demonstrationProbes: readonly Rect[] = [
  { x: 0.25, y: 0.22, width: 0.44, height: 0.12 },
  { x: 0.25, y: 0.59, width: 0.44, height: 0.12 }
]


class Workstation implements Workbench {
  readonly session = createWorkstationSession()
  view: View = viewRoute()
  slot: Slot = 'before'
  gain = 6
  region: string | undefined
  offsetUs = 0
  zoom = 1
  pan: Point = { x: 0, y: 0 }
  #showVectors = true
  #vectorCache: { revision: number; slot: Slot; probes: readonly { region: Region; plots: RegionPlots }[];
    width: number; height: number } | null = null
  #tool: 'probe' | 'anchor' | 'pan' = 'probe'
  #frames: Record<Slot, ColorFrame | null> = { before: null, after: null }
  #windows: Partial<Record<Slot, WindowSelection>> = {}
  #thumbs = new Map<string, Promise<string>>()
  #sourceGenerations: Record<Slot, number> = { before: 0, after: 0 }
  #monitors: ReturnType<typeof createMonitor>[] = []
  #revealSource: ColorFrame | null = null
  #amplified: ProcessedFrame | null = null
  #linkedBefore: ColorFrame | null = null
  #linkedAfter: ColorFrame | null = null
  #difference: ColorFrame | null = null
  #resultsRequest: AbortController | null = null
  #resultsPending = false
  #resultsDirty = false
  #resultsVersion = 0
  #cleanup: void | (() => void) = undefined
  #targetSlot: Slot = 'before'
  #playing = false
  #rate = 1
  #loop = 0
  #task = ''
  #status = ''
  #sample: false | 'demonstration' | 'calibration' = false
  #occupied = false
  #evidenceMetadata = false

  readonly #file = node('input')
  readonly #statusLine = node('div', 'status-message')
  readonly #operation = node('div', 'operation-status')
  readonly #cancel = iconButton('Cancel operation', 'close', () => this.session.engine.cancelActiveJob())
  readonly #nav = node('nav', 'sidebar')
  readonly #top = node('header', 'topbar')
  readonly #center = node('main', 'central')
  readonly #inspect = node('aside', 'inspector')
  readonly #timeline = node('section', 'dock')
  readonly #footer = node('footer', 'statusbar')
  readonly #dialogs = node('div')
  readonly #transport: Transport

  constructor(readonly root: HTMLElement) {
    root.className = 'workstation'
    this.#nav.setAttribute('aria-label', 'Workspaces')
    this.#center.id = 'workspace'
    this.#inspect.setAttribute('aria-label', 'Inspector')
    this.#inspect.id = 'workstation-inspector'
    this.#timeline.setAttribute('aria-label', 'Timeline')
    this.#statusLine.setAttribute('role', 'status')
    this.#statusLine.setAttribute('aria-live', 'polite')
    this.#operation.setAttribute('aria-live', 'polite')
    this.#file.type = 'file'
    this.#file.accept = 'video/*,image/*,.mp4,.mov,.webm,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif'
    this.#file.multiple = true
    this.#file.hidden = true
    this.#file.setAttribute('aria-label', 'Local recording files')
    this.#file.addEventListener('change', () => {
      const files = Array.from(this.#file.files ?? [])
      this.#file.value = ''
      this.#accept(files, this.#targetSlot)
    })
    const skip = node('a', 'skip-link', 'Skip to workspace')
    skip.href = '#workspace'
    skip.addEventListener('click', event => {
      event.preventDefault()
      this.#center.tabIndex = -1
      this.#center.focus()
    })
    root.append(skip, this.#top, this.#nav, this.#center, this.#inspect, this.#timeline, this.#footer, this.#file, this.#dialogs)
    this.#transport = renderTimeline(this.#timeline, {
      seek: index => { void this.seek(index, this.#clockSlot()) },
      step: count => { void this.step(count) },
      playback: () => { this.#togglePlayback() },
      rate: value => { this.#setRate(value) }
    })
    root.addEventListener('dragover', event => {
      if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      root.classList.add('drop-active')
    })
    root.addEventListener('dragleave', event => {
      if (!root.contains(event.relatedTarget as Node | null)) root.classList.remove('drop-active')
    })
    root.addEventListener('drop', event => {
      if (!event.dataTransfer?.files.length) return
      event.preventDefault()
      root.classList.remove('drop-active')
      const target = (event.target as HTMLElement).closest<HTMLElement>('[data-import-slot]')?.dataset.importSlot
      this.#accept(Array.from(event.dataTransfer.files), target === 'before' || target === 'after' ? target : this.slot)
    })
    document.addEventListener('keydown', event => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
          (event.target as HTMLElement).closest('input,select,textarea,button,summary,a,[contenteditable],dialog')) return
      const actions: Record<string, () => void> = {
        ' ': () => this.#togglePlayback(), ArrowLeft: () => { void this.step(-1) }, ArrowRight: () => { void this.step(1) },
        Home: () => { void this.seek(0, this.#clockSlot()) },
        End: () => { const media = this.session.media(this.#clockSlot()); if (media) void this.seek(media.media.frameCount - 1, this.#clockSlot()) }
      }
      if (actions[event.key]) {
        event.preventDefault()
        actions[event.key]()
      }
    })
    window.addEventListener('hashchange', () => this.#setView(viewRoute()))
    this.session.engine.subscribe(event => this.#engineEvent(event))
    this.refresh()
  }

  get snapshot() { return this.session.engine.getSnapshot() }

  frame(slot: Slot) {
    if (this.view === 'compare') return slot === 'after' ? this.#linkedAfter : this.#linkedBefore ?? this.#frames.before
    if (this.view === 'reveal' && this.slot === slot) return this.#revealSource ?? this.#frames[slot]
    return this.#frames[slot]
  }

  #clockSlot(): Slot { return this.view === 'compare' && this.session.media('before') ? 'before' : this.slot }

  #engineEvent(event: EngineEvent) {
    if (event.type === 'operation' || event.type === 'progress' || event.type === 'cancelled') this.#showStatus()
  }

  #showStatus() {
    const op = this.snapshot.activeOperation
    const progress = op?.stage ? `${human(op.stage)} · ${Math.round(op.fraction * 100)}%` : this.#task
    this.#operation.textContent = progress || (this.#sample ? 'Simulated media & audio' : 'Local session')
    this.#operation.classList.toggle('is-running', Boolean(op || this.#task))
    this.#cancel.hidden = !op
    this.#statusLine.textContent = this.#status || 'Ready'
    this.root.querySelectorAll<HTMLButtonElement>('button[data-busy]').forEach(element => {
      element.disabled = Boolean(op || this.#occupied || element.dataset.unavailable)
    })
  }

  report(error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    this.#status = error instanceof Error ? human(error.message) : String(error)
    this.#showStatus()
  }

  #update(slot: Slot, frame: ColorFrame) {
    this.#frames[slot] = frame
    this.#redraw()
    document.dispatchEvent(new CustomEvent('sonophase:frame', { detail: { slot, index: frame.index } }))
    this.#queueDerived()
  }

  #redraw() {
    this.#monitors.forEach(item => item.paint())
    const slot = this.#clockSlot()
    this.#transport.update(this.#frames[slot], this.#playing, this.#rate)
    const reading = this.root.querySelector('[data-current-pts]')
    if (reading) reading.textContent = this.#frames[slot] ? timecode(this.#frames[slot].ptsUs) : '00:00:00.000'
  }

  #invalidateDerived() {
    this.#resultsVersion++
    this.#resultsRequest?.abort()
    this.#revealSource = null
    this.#amplified = null
    this.#linkedBefore = null
    this.#linkedAfter = null
    this.#difference = null
  }

  #queueDerived() {
    if (this.view !== 'reveal' && this.view !== 'compare') return
    this.#resultsDirty = true
    if (this.#resultsPending) return
    void this.#derive()
  }

  async #derive() {
    this.#resultsPending = true
    try {
      while (this.#resultsDirty) {
        this.#resultsDirty = false
        const version = this.#resultsVersion
        const controller = new AbortController()
        this.#resultsRequest = controller
        const { view, slot, region, gain, offsetUs } = this
        try {
          if (view === 'reveal') {
            const frame = this.#frames[slot]
            const summary = this.snapshot[slot]?.analysis
            const selected = summary?.settings.regions.some(item => item.id === region && item.role === 'probe') ? region : undefined
            const amplified = frame ? await this.session.reveal(slot, frame.index, gain, selected, controller.signal, frame) : null
            if (version === this.#resultsVersion) {
              this.#revealSource = amplified?.original ?? null
              this.#amplified = amplified?.amplified ?? null
            }
          } else if (view === 'compare') {
            const first = this.#frames.before
            const beforeMedia = this.session.media('before')
            const afterMedia = this.session.media('after')
            if (first && beforeMedia && afterMedia) {
              const relativeUs = first.ptsUs - beforeMedia.firstPtsUs
              const timing = this.session.engine.linkedTime(relativeUs, offsetUs)
              const after = timing.after?.index === this.#linkedAfter?.index ? this.#linkedAfter :
                timing.after ? await this.session.engine.frame('after', timing.after.index, controller.signal) : null
              if (version === this.#resultsVersion) {
                this.#linkedBefore = first
                this.#linkedAfter = after
                this.#difference = pixelDifference(first, after)
              }
            } else if (version === this.#resultsVersion) this.#linkedAfter = this.#frames.after
          }
          if (version !== this.#resultsVersion) continue
          this.#redraw()
          const active = this.#frames[slot]
          if (active && (view === 'reveal' || view === 'compare')) {
            document.dispatchEvent(new CustomEvent('sonophase:frame', { detail: { slot, index: active.index } }))
          }
        } catch (error) {
          if (version === this.#resultsVersion) this.report(error)
        }
      }
    } finally {
      this.#resultsPending = false
      this.#resultsRequest = null
    }
  }

  #measuredVectors(slot: Slot, frame: ColorFrame) {
    if (!this.#showVectors) return []
    if (this.#vectorCache?.slot !== slot || this.#vectorCache.revision !== this.#amplified?.revision) {
      const summary = this.session.engine.getAnalysisSummary(slot)
      if (!summary) return []
      const probes = summary.settings.regions.flatMap(region => {
        if (region.role !== 'probe') return []
        const plots = this.session.engine.getRegionPlots(slot, summary.revision, region.id)
        return plots ? [{ region, plots }] : []
      })
      this.#vectorCache = { revision: summary.revision, slot, probes, width: summary.size.width, height: summary.size.height }
    }
    const { probes, width, height } = this.#vectorCache
    return probes.flatMap(({ region, plots }) => {
      const index = plots.timestampsUs.indexOf(frame.ptsUs)
      const dx = plots.dxPx[index] / width
      const dy = plots.dyPx[index] / height
      return index >= 0 && plots.valid[index] && Number.isFinite(dx) && Number.isFinite(dy) ? [{ region, dx, dy }] : []
    })
  }

  monitor(slot: Slot, options: MonitorOptions = {}) {
    const item = createMonitor(slot, options, {
      frame: () => options.kind === 'amplified' ? this.#amplified : options.kind === 'difference' ? this.#difference : this.frame(slot),
      probes: () => this.session.probes(slot),
      selection: () => this.slot === slot ? this.region : undefined,
      gainReadout: options.gainReadout ? () => {
        const frame = this.#amplified
        const format = (gain: number) => Number(gain.toFixed(2)) + '×'
        return frame ? `${format(frame.effectiveGain)} effective · ${format(frame.requestedGain)} requested` : `${format(this.gain)} requested`
      } : undefined,
      displacement: this.view === 'reveal' && options.kind === 'source' ? frame => this.#measuredVectors(slot, frame) : undefined,
      geometry: () => ({ zoom: this.zoom, pan: this.pan }),
      tool: () => this.#tool,
      movePan: delta => {
        this.pan = { x: this.pan.x + delta.x, y: this.pan.y + delta.y }
        this.#redraw()
        const frame = this.frame(slot)
        if (frame) document.dispatchEvent(new CustomEvent('sonophase:frame', { detail: { slot, index: frame.index } }))
      },
      setRegion: (rect, role) => this.#addRegion(slot, rect, role),
      selectRegion: id => { this.slot = slot; this.selectRegion(id) },
      placeholder: () => options.kind === 'amplified' ? 'A source frame is required' :
        options.kind === 'difference' ? 'Two aligned frames of equal size are required' :
          this.view === 'compare' && this.session.media(slot) ? 'Outside the aligned recording interval' : 'No source loaded'
    })
    item.monitor.dataset.importSlot = slot
    this.#monitors.push(item)
    return item.monitor
  }

  async seek(index: number, slot = this.slot) {
    if (!this.session.media(slot)) return
    this.#stopPlayback()
    try { this.#update(slot, await this.session.seek(slot, index)) } catch (error) { this.report(error) }
  }

  async seekTime(ptsUs: number, slot = this.slot) {
    if (!this.session.media(slot)) return
    this.#stopPlayback()
    try { this.#update(slot, await this.session.seekTime(slot, ptsUs)) } catch (error) { this.report(error) }
  }

  async step(by: number) {
    const slot = this.#clockSlot()
    if (!this.session.media(slot)) return
    this.#stopPlayback()
    try { this.#update(slot, await this.session.step(slot, by)) } catch (error) { this.report(error) }
  }

  #stopPlayback() {
    if (!this.#playing) return
    this.#playing = false
    this.#loop++
    const slot = this.#clockSlot()
    if (this.session.media(slot)) this.session.pause(slot)
    this.#redraw()
  }

  #togglePlayback() {
    if (this.#playing) { this.#stopPlayback(); return }
    const slot = this.#clockSlot()
    const recording = this.session.media(slot)
    if (!recording || recording.media.frameCount < 2 || this.#occupied) return
    const go = async () => {
      if (this.#frames[slot]?.index === recording.media.frameCount - 1) await this.seek(0, slot)
      this.session.startPlayback(slot, this.#rate)
      this.#playing = true
      const loop = ++this.#loop
      this.#redraw()
      const tick = (stamp: number) => {
        if (loop !== this.#loop) return
        void this.session.tick(slot, stamp).then(preview => {
          if (loop !== this.#loop) return
          if (preview.frame) this.#update(slot, preview.frame)
          if (preview.playback.playing) requestAnimationFrame(tick)
          else this.#stopPlayback()
        }).catch(error => { this.#stopPlayback(); this.report(error) })
      }
      requestAnimationFrame(tick)
    }
    void go().catch(error => this.report(error))
  }

  #setRate(rate: number) {
    this.#rate = rate
    if (this.#playing) this.session.startPlayback(this.#clockSlot(), rate)
    this.#redraw()
  }

  selectSlot(slot: Slot) {
    if (slot === this.slot) return
    this.#stopPlayback()
    this.slot = slot
    this.region = this.session.probes(slot).find(item => item.role === 'probe')?.id
    this.#invalidateDerived()
    this.refresh()
  }

  #addRegion(slot: Slot, rect: Rect, role: 'probe' | 'anchor') {
    try {
      const regions = this.session.probes(slot)
      const id = role === 'anchor' ? 'Anchor' : 'ABCDEFGH'.split('').find(key => !regions.some(region => region.id === key))
      if (!id) throw new Error('This recording already has eight probes.')
      this.session.setProbe(slot, { id, role, rect })
      this.slot = slot
      this.selectRegion(id)
    } catch (error) { this.report(error) }
  }

  selectRegion(region: string | undefined) {
    this.region = region
    this.#invalidateDerived()
    this.refresh()
  }

  navigate(view: View) {
    if (location.hash !== '#' + view) history.pushState(null, '', '#' + view)
    this.#setView(view)
  }

  #setView(view: View) {
    if (this.view === view) return
    this.#stopPlayback()
    this.#invalidateDerived()
    this.view = view
    this.refresh()
  }

  pickMedia(slot = this.slot) {
    this.#targetSlot = slot
    this.#file.click()
  }

  #accept(files: File[], slot: Slot) {
    if (!files.length) return
    if (files.length > 1 && files.every(file => file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name))) {
      this.#sequenceDialog(files, slot)
      return
    }
    if (files.length > 2) { this.report(new Error('Import up to two recordings, or an ordered image sequence.')); return }
    void this.#run('Importing media', async () => {
      this.#sample = false
      for (const [index, file] of files.entries()) {
        const target = index === 0 ? slot : slot === 'before' ? 'after' : 'before'
        await this.session.importFile(target, file)
        await this.#sourceChanged(target, false)
      }
      this.slot = slot
      this.region = undefined
      this.#status = files.length === 1 ? 'Recording imported' : 'Two recordings imported'
    })
  }

  #sequenceDialog(files: File[], slot: Slot) {
    const dialog = node('dialog', 'sequence-dialog')
    const form = node('form')
    form.append(node('h2', '', 'Import image sequence'),
      node('p', '', `${files.length} images in selection order · ${files[0].name} to ${files.at(-1)?.name}`))
    const period = node('input')
    Object.assign(period, { type: 'number', min: '1', step: '1', value: '33333', required: true })
    const timestamps = node('textarea')
    timestamps.placeholder = '0, 33333, 66666'
    timestamps.rows = 3
    const mode = choose('Sequence timing', [['assumed', 'Assumed frame period'], ['explicit', 'Explicit timestamps']] as const, 'assumed', value => {
      periodLabel.hidden = value !== 'assumed'
      period.required = value === 'assumed'
      timestampLabel.hidden = value !== 'explicit'
      timestamps.required = value === 'explicit'
    })
    const periodLabel = node('label', '', 'Frame period (µs)')
    periodLabel.append(period)
    const timestampLabel = node('label', '', 'Presentation timestamps (µs), comma-separated')
    timestampLabel.hidden = true
    timestampLabel.append(timestamps)
    const controls = node('div', 'dialog-actions')
    const submit = node('button', 'primary', 'Import sequence')
    submit.type = 'submit'
    controls.append(button('Cancel', () => dialog.close()), submit)
    form.append(mode, periodLabel, timestampLabel, controls)
    form.addEventListener('submit', event => {
      event.preventDefault()
      const timing = mode.value === 'explicit'
        ? { timestampsUs: timestamps.value.split(',').map(part => part.trim() ? Number(part.trim()) : NaN) }
        : { framePeriodUs: period.valueAsNumber }
      dialog.close()
      void this.#run('Importing image sequence', async () => {
        this.#sample = false
        await this.session.importSequence(slot, files, timing, { label: 'Image sequence · ' + files[0].name })
        await this.#sourceChanged(slot, false)
        this.slot = slot
        this.region = undefined
        this.#status = 'Sequence imported'
      })
    })
    dialog.append(form)
    dialog.addEventListener('close', () => dialog.remove(), { once: true })
    this.#dialogs.append(dialog)
    dialog.showModal()
  }

  async #sourceChanged(slot: Slot, midpoint: boolean) {
    this.#invalidateDerived()
    this.#sourceGenerations[slot]++
    this.#releaseThumbnails(slot)
    const recording = this.session.media(slot)
    this.#windows[slot] = recording ? { startIndex: 0, endIndex: Math.min(recording.media.frameCount - 1, 299) } : undefined
    this.#frames[slot] = null
    if (recording) {
      const index = midpoint ? Math.floor((recording.media.frameCount - 1) * 0.36) : 0
      this.#update(slot, await this.session.seek(slot, index))
    }
  }

  #releaseThumbnails(slot: Slot) {
    for (const [id, result] of this.#thumbs) {
      if (!id.startsWith(slot + '/')) continue
      void result.then(URL.revokeObjectURL).catch(() => {})
      this.#thumbs.delete(id)
    }
  }

  thumbnail(slot: Slot, index: number) {
    const key = `${slot}/${this.#sourceGenerations[slot]}/${index}`
    let result = this.#thumbs.get(key)
    if (!result) {
      result = this.session.thumbnail(slot, index).then(blob => URL.createObjectURL(blob)).catch(error => {
        this.#thumbs.delete(key)
        throw error
      })
      this.#thumbs.set(key, result)
    }
    return result
  }

  async #run(title: string, work: () => Promise<void>) {
    if (this.#occupied || this.snapshot.activeOperation) return
    this.#stopPlayback()
    this.#occupied = true
    this.#task = title
    this.#status = ''
    this.#showStatus()
    try { await work() } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') this.#status = 'Operation canceled'
      else this.report(error)
    } finally {
      this.#task = ''
      this.#occupied = false
      this.refresh()
    }
  }

  async loadDemo(kind: 'demonstration' | 'calibration' = 'demonstration') {
    const calibration = kind === 'calibration'
    const title = calibration ? 'Calibration' : 'Specimen'
    const clips = calibration ? [beforeSample, afterSample] : [beforeDemo, afterDemo]
    const probes = calibration ? calibrationProbes : demonstrationProbes
    await this.#run('Loading simulated ' + kind, async () => {
      const media = await Promise.all(clips.map(async url => {
        const response = await fetch(url)
        if (!response.ok) throw new Error('The bundled simulated recording could not be loaded.')
        return response.blob()
      }))
      this.#sample = kind
      this.region = undefined
      this.offsetUs = 0
      this.zoom = 1
      this.pan = { x: 0, y: 0 }
      this.gain = calibration ? 6 : 8
      for (const [index, slot] of slots.entries()) {
        await this.session.importFile(slot, media[index], { label: title + (index === 0 ? ' A' : ' B') + ' · Simulated' })
        await this.#sourceChanged(slot, true)
        probes.forEach((rect, probe) => this.session.setProbe(slot, { id: probe === 0 ? 'A' : 'B', role: 'probe', rect }))
        await this.#analyze(slot)
      }
      this.slot = 'before'
      this.region = 'A'
      const result = this.session.compare('A')
      await requestAssistance(this.session.engine, 'deterministic')
      const status = calibration ? 'Synthetic calibration loaded.' : 'Simulated demonstration loaded.'
      this.#status = status + (result.outcome === 'INCOMPARABLE' ? ' Comparison is unavailable.' : ' Audio was synthesized.')
    })
  }

  async #analyze(slot: Slot, options: AnalysisOptions = {}) {
    const window = this.#windows[slot]
    if (!window) throw new Error('Import a recording first.')
    const probes = this.session.probes(slot).filter(item => item.role === 'probe')
    if (!probes.length && this.session.media(slot)?.media.kind !== 'image') throw new Error('Draw at least one tracking probe on the source.')
    const selected = probes.find(item => item.id === this.region)?.id ?? probes[0]?.id
    await this.session.analyze(slot, { window, spatialRegionId: selected, ...options })
    this.#invalidateDerived()
  }

  async analyze(slot = this.slot, options: AnalysisOptions = {}) {
    await this.#run('Analyzing recording', async () => {
      await this.#analyze(slot, options)
      this.#status = 'Analysis ready'
    })
  }

  async restoreHistory(id: string) {
    await this.#run('Restoring analysis', async () => {
      const summary = await this.session.engine.restore(this.slot, id)
      for (const existing of this.session.probes(this.slot)) this.session.removeProbe(this.slot, existing.id)
      for (const region of summary.settings.regions) this.session.setProbe(this.slot, region)
      this.#windows[this.slot] = summary.settings.window
      this.region = summary.settings.regions.find(item => item.role === 'probe')?.id
      this.#invalidateDerived()
      this.#status = 'Analysis restored'
    })
  }

  download(data: DownloadData) {
    const url = URL.createObjectURL(data.blob)
    const link = node('a')
    link.href = url
    link.download = data.filename
    this.root.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  async #openVideoExport() {
    const slot = this.slot
    const selection = this.#windows[slot]
    if (!selection) { this.report(new Error('Select an export window first.')); return }
    try {
      const capabilities = await this.session.engine.exportCapabilities(slot)
      const modes = capabilities.flatMap(capability => {
        const modes: { label: string; codec: typeof capability.codec; container: typeof capability.container; audio: 'silent' | 'preserve' }[] = []
        const format = capability.container.toUpperCase() + ' / ' + capability.codec.toUpperCase()
        if (capability.silent.supported) modes.push({ label: format + ' · silent', codec: capability.codec, container: capability.container, audio: 'silent' })
        if (capability.preserve.supported) modes.push({ label: format + ' · preserve audio', codec: capability.codec, container: capability.container, audio: 'preserve' })
        return modes
      })
      if (!modes.length) throw new Error('This browser does not provide a supported encoder for the recording.')
      const format = choose('Export format', modes.map(({ label }, index) => [String(index), label]), '0', () => {})
      const encode = button('Encode clip', () => {
        const { codec, container, audio } = modes[Number(format.value)]
        dialog.close()
        void this.#run('Encoding video', async () => {
          const regionId = this.snapshot[slot]?.analysis?.settings.regions.find(region => region.id === this.region && region.role === 'probe')?.id
          const exports = await videoDownloads(this.session.engine, slot, this.gain, { ...selection, codec, container, audio, regionId })
          const results = this.#dialog('Encoded clip')
          results.append(node('p', '', 'Save the clip and its timing sidecar together.'))
          const actions = node('div', 'dialog-actions')
          actions.append(button('Download video', () => this.download(exports[0]), 'primary', 'down'),
            button('Download sidecar', () => this.download(exports[1]), '', 'down'), button('Close', () => results.close()))
          results.append(actions)
          results.showModal()
          this.#status = 'Video and timing sidecar ready'
        })
      }, 'primary')
      const dialog = this.#dialog('Export observed frames')
      dialog.append(node('p', '', `Frames ${selection.startIndex + 1}–${selection.endIndex + 1} · requested gain ${this.gain}×`), format)
      const actions = node('div', 'dialog-actions')
      actions.append(button('Cancel', () => dialog.close()), encode)
      dialog.append(actions)
      dialog.showModal()
    } catch (error) { this.report(error) }
  }

  #dialog(title: string) {
    const dialog = node('dialog', 'sequence-dialog')
    const heading = node('h2', '', title)
    heading.id = 'workstation-dialog-title'
    dialog.setAttribute('aria-labelledby', heading.id)
    dialog.append(heading)
    dialog.addEventListener('close', () => dialog.remove(), { once: true })
    this.#dialogs.append(dialog)
    return dialog
  }

  #topBar() {
    const mark = node('div', 'brand')
    mark.append(icon('logo'), node('span', '', 'SONOPHASE'))
    const path = node('div', 'project-path')
    path.append(node('span', 'project-kind', 'WORKSTATION'), node('span', 'path-rule'),
      node('span', 'project-name', this.#sample === 'demonstration' ? 'Mechanical specimen demonstration' :
        this.#sample === 'calibration' ? 'Calibration session' : 'Local session'))
    const actions = node('div', 'window-actions')
    const sample = button('Load sample session', () => { void this.loadDemo() }, 'compact')
    sample.dataset.busy = 'true'
    const ingest = button('Import media', () => this.pickMedia(), 'primary', 'plus')
    ingest.dataset.busy = 'true'
    actions.append(this.#operation, this.#cancel, sample, ingest)
    this.#top.replaceChildren(mark, path, actions)
  }

  #navigation() {
    const label = node('div', 'side-label', 'Workspace')
    label.prepend(icon('inspect'))
    const items = node('div', 'side-views')
    for (const [id, title] of views) {
      const element = button(title, () => this.navigate(id), 'workspace-tab', id)
      element.dataset.view = id
      if (id === this.view) element.setAttribute('aria-current', 'page')
      items.append(element)
    }
    const sources = node('div', 'side-recordings')
    sources.append(node('div', 'side-label', 'Recordings'))
    for (const [slot, label] of slotLabels) {
      const info = this.session.media(slot)
      const element = button('', () => {
        if (this.slot === slot && !info) this.pickMedia(slot)
        else this.selectSlot(slot)
      }, 'source-switch')
      element.dataset.importSlot = slot
      element.setAttribute('aria-pressed', String(slot === this.slot))
      element.title = info?.media.label ?? 'Choose recording for ' + label
      element.setAttribute('aria-label', label + (info ? ', ' + info.media.label : ', unassigned'))
      const preview = node('span', 'source-image')
      if (info) {
        const image = node('img')
        image.alt = ''
        image.decoding = 'async'
        preview.append(image)
        void this.thumbnail(slot, 0).then(url => { if (image.isConnected) image.src = url }).catch(() => {})
      } else preview.append(icon('media'))
      const text = node('span', 'source-label')
      text.append(node('strong', '', label), node('small', '', info?.media.label ?? 'Unassigned'))
      element.append(preview, text)
      sources.append(element)
    }
    this.#nav.replaceChildren(label, items, sources)
  }

  #workspaceTools() {
    const strip = node('div', 'workspace-tools')
    const title = node('h1', '', views.find(([id]) => id === this.view)?.[1] ?? 'Media Import')
    const options = node('div', 'viewer-tools')
    const showTools = this.view !== 'acoustic' && this.view !== 'evidence'
    if (showTools) {
      for (const [tool, mark, name] of [['probe', 'square', 'Draw probe'], ['anchor', 'anchor', 'Draw stabilization anchor'], ['pan', 'pan', 'Pan viewport']] as const) {
        const part = iconButton(name, mark, () => {
          this.#tool = tool
          for (const item of options.querySelectorAll('button[data-tool]')) item.setAttribute('aria-pressed', String((item as HTMLElement).dataset.tool === tool))
          this.#center.dataset.tool = tool
        })
        part.dataset.tool = tool
        part.setAttribute('aria-pressed', String(this.#tool === tool))
        options.append(part)
      }
      const zoom = choose('Viewport zoom', [['1','Fit'], ['1.5','150%'], ['2','200%'], ['3','300%'], ['4','400%']] as const,
        String(this.zoom) as '1'|'1.5'|'2'|'3'|'4', value => {
          this.zoom = Number(value)
          this.pan = { x: 0, y: 0 }
          this.#redraw()
          const frame = this.frame(this.slot)
          if (frame) document.dispatchEvent(new CustomEvent('sonophase:frame', { detail: { slot: this.slot, index: frame.index } }))
        })
      options.append(zoom)
    }
    if (this.view === 'reveal') {
      const vectors = button('Measured arrows ×12', () => {
        this.#showVectors = !this.#showVectors
        vectors.setAttribute('aria-pressed', String(this.#showVectors))
        this.#redraw()
      }, 'vector-toggle')
      vectors.setAttribute('aria-pressed', String(this.#showVectors))
      vectors.title = 'Observed displacement vectors scaled twelve times for visibility'
      options.append(vectors)
    }
    if (this.view === 'evidence') {
      const metadata = button('Metadata', () => {
        this.#evidenceMetadata = !this.#evidenceMetadata
        metadata.setAttribute('aria-expanded', String(this.#evidenceMetadata))
        this.root.dataset.evidenceMetadata = String(this.#evidenceMetadata)
      }, 'compact')
      metadata.setAttribute('aria-controls', this.#inspect.id)
      metadata.setAttribute('aria-expanded', String(this.#evidenceMetadata))
      options.append(metadata)
    }
    const active = node('span', 'current-coordinate technical')
    active.dataset.currentPts = ''
    options.append(active)
    strip.append(title, options)
    return strip
  }

  refresh() {
    this.#cleanup?.()
    this.#monitors.forEach(item => item.cleanup())
    this.#monitors = []
    this.root.dataset.view = this.view
    this.root.dataset.evidenceMetadata = String(this.#evidenceMetadata)
    this.#topBar()
    this.#navigation()
    const host = node('div', 'screen-host')
    host.dataset.screen = this.view
    this.#center.dataset.tool = this.#tool
    this.#center.replaceChildren(this.#workspaceTools(), host)
    if (this.view === 'science' || this.view === 'acoustic') this.#cleanup = renderScience(this, host, this.view)
    else if (this.view === 'evidence') this.#cleanup = renderEvidence(this, host)
    else this.#cleanup = renderMedia(this, host, this.view)
    renderInspector(this, {
      window: slot => this.#windows[slot] ?? null,
      setWindow: (slot, startIndex, endIndex) => {
        const count = this.session.media(slot)?.media.frameCount ?? 0
        if (startIndex < 0 || endIndex >= count || endIndex < startIndex || endIndex - startIndex >= 300) {
          this.report(new Error('Select between 1 and 300 observed frames inside the recording.'))
          return
        }
        this.#windows[slot] = { startIndex, endIndex }
        this.refresh()
      },
      setRegion: id => this.selectRegion(id),
      addRegion: (rect, role) => this.#addRegion(this.slot, rect, role),
      removeRegion: id => {
        this.session.removeProbe(this.slot, id)
        if (id === this.region) this.region = undefined
        this.refresh()
      },
      setGain: gain => { this.gain = gain; this.#invalidateDerived(); this.refresh() },
      setOffset: milliseconds => { this.offsetUs = Math.round(milliseconds * 1000); this.#invalidateDerived(); this.refresh() },
      compare: (independent, commonAxes) => this.#run('Comparing measurements', async () => {
        const shared = this.session.probes('before').find(region => region.role === 'probe' &&
          this.session.probes('after').some(second => second.id === region.id && second.role === 'probe'))
        const id = this.region ?? shared?.id
        if (!id) throw new Error('Select a probe analyzed in both recordings.')
        this.session.compare(id, { acquisition: independent ? 'independent' : 'unknown',
          phaseReference: commonAxes ? 'common-oriented-axes' : 'unverified' })
        this.#status = 'Comparison updated'
      }),
      exportVideo: () => this.#openVideoExport(),
      unload: slot => {
        this.#stopPlayback()
        this.session.unload(slot)
        this.#sample = false
        if (this.slot === slot) this.region = undefined
        void this.#sourceChanged(slot, false).finally(() => this.refresh()).catch(error => this.report(error))
      },
      amplified: () => this.#amplified
    }, this.#inspect)
    const clock = this.#clockSlot()
    this.#transport.structure({
      view: this.view, clock, recordings: slots.map(slot => [slot, this.session.media(slot)]),
      window: this.#windows[clock] ?? null,
      thumb: (slot, index) => this.thumbnail(slot, index),
      timing: (slot, index) => this.session.engine.getFrameTiming(slot, index)
    })
    const build = node('span', 'status-version', 'ENGINE 0.3.0')
    const footerTools = node('div', 'footer-tools')
    const exportEvidence = button('Export evidence', () => {
      try { this.download(evidenceDownload(this.session.engine, 'json')) } catch (error) { this.report(error) }
    }, 'footer-button', 'down')
    exportEvidence.disabled = !this.snapshot.before?.analysis && !this.snapshot.after?.analysis
    footerTools.append(exportEvidence, build)
    this.#footer.replaceChildren(this.#statusLine, footerTools)
    this.#showStatus()
    this.#redraw()
    this.#queueDerived()
  }
}

const root = document.querySelector<HTMLElement>('#app')
if (root) new Workstation(root)
