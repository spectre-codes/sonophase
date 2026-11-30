import type { RecordingView } from '../index'
import type { ColorFrame, FrameTiming, Slot, WindowSelection } from '../../src/index'
import type { View } from './context'
import { choose, icon, iconButton, node, timecode } from './dom'

type TimelineData = {
  readonly view: View
  readonly clock: Slot
  readonly recordings: readonly (readonly [Slot, RecordingView | null])[]
  readonly window: WindowSelection | null
  thumb(slot: Slot, index: number): Promise<string>
  timing(slot: Slot, index: number): FrameTiming
}

export interface Transport {
  structure(data: TimelineData): void
  update(frame: ColorFrame | null, playing: boolean, rate: number): void
}

export function renderTimeline(host: HTMLElement, actions: {
  seek(index: number): void
  step(count: number): void
  playback(): void
  rate(value: number): void
}): Transport {
  const bar = node('header', 'dock-bar')
  const tab = node('span', 'dock-tab', 'Timeline')
  tab.prepend(icon('media'))
  const controls = node('div', 'transport')
  const start = iconButton('First frame', 'start', () => actions.seek(0))
  const previous = iconButton('Previous frame', 'prev', () => actions.step(-1))
  const play = iconButton('Play', 'play', actions.playback)
  play.classList.add('play-button')
  const next = iconButton('Next frame', 'next', () => actions.step(1))
  const end = iconButton('Last frame', 'end', () => actions.seek(Number(scrub.max)))
  const rates = [['0.125','⅛×'], ['0.25','¼×'], ['0.5','½×'], ['1','1×'], ['2','2×']] as const
  const speed = choose('Playback speed', rates, '1', value => actions.rate(Number(value)))
  controls.append(start, previous, play, next, end, speed)
  const time = node('time', 'dock-time technical', '00:00:00.000')
  const frameText = node('span', 'dock-frame technical', 'Frame —')
  const readings = node('div', 'dock-readings')
  readings.append(time, frameText)
  bar.append(tab, controls, readings)
  const track = node('div', 'track-surface')
  const labels = node('div', 'track-labels')
  const clips = node('div', 'track-content')
  const ruler = node('div', 'time-ruler')
  const rows = node('div', 'track-rows')
  const marker = node('div', 'playhead')
  marker.setAttribute('aria-hidden', 'true')
  const selection = node('div', 'analysis-range')
  selection.setAttribute('aria-hidden', 'true')
  const scrub = node('input', 'timeline-scrubber')
  Object.assign(scrub, { type: 'range', min: '0', max: '0', step: '1', value: '0', disabled: true })
  scrub.setAttribute('aria-label', 'Frame position')
  let pointerTarget = -1
  scrub.addEventListener('input', () => {
    pointerTarget = Number(scrub.value)
    const timing = current && current.timing(current.clock, pointerTarget)
    const recording = current?.recordings.find(([slot]) => slot === current?.clock)?.[1]
    const location = recording && timing ? (timing.ptsUs - recording.firstPtsUs) / Math.max(1, recording.lastPtsUs - recording.firstPtsUs) : 0
    marker.style.left = `${location * 100}%`
  })
  scrub.addEventListener('change', () => {
    actions.seek(Number(scrub.value))
    pointerTarget = -1
  })
  const positionAt = (event: PointerEvent) => {
    const recording = current?.recordings.find(([slot]) => slot === current?.clock)?.[1]
    if (!recording || !current || scrub.disabled) return
    const bounds = clips.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
    const target = recording.firstPtsUs + ratio * (recording.lastPtsUs - recording.firstPtsUs)
    let low = 0
    let high = recording.media.frameCount - 1
    const pts = (index: number) => current!.timing(current!.clock, index).ptsUs
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (pts(middle) < target) low = middle + 1
      else high = middle
    }
    const prev = Math.max(0, low - 1)
    pointerTarget = target - pts(prev) <= pts(low) - target ? prev : low
    scrub.value = String(pointerTarget)
    const span = Math.max(1, recording.lastPtsUs - recording.firstPtsUs)
    marker.style.left = `${100 * (pts(pointerTarget) - recording.firstPtsUs) / span}%`
  }
  clips.addEventListener('pointerdown', event => {
    if (event.button !== 0 || scrub.disabled) return
    clips.setPointerCapture(event.pointerId)
    positionAt(event)
  })
  clips.addEventListener('pointermove', event => {
    if (clips.hasPointerCapture(event.pointerId)) positionAt(event)
  })
  clips.addEventListener('pointerup', event => {
    if (!clips.hasPointerCapture(event.pointerId)) return
    positionAt(event)
    if (pointerTarget >= 0) actions.seek(pointerTarget)
    pointerTarget = -1
  })
  clips.addEventListener('pointercancel', () => { pointerTarget = -1 })
  clips.append(ruler, rows, selection, marker, scrub)
  track.append(labels, clips)
  host.append(bar, track)
  let current: TimelineData | null = null

  return {
    structure(data) {
      current = data
      const recording = data.recordings.find(([slot]) => slot === data.clock)?.[1]
      const count = recording?.media.frameCount ?? 0
      const span = recording ? recording.lastPtsUs - recording.firstPtsUs : 0
      const showTwo = data.view === 'compare' || data.view === 'media'
      host.classList.toggle('two-track', showTwo)
      labels.replaceChildren(node('span', 'track-label-head', 'Source PTS'))
      ruler.replaceChildren()
      rows.replaceChildren()
      const divisions = 12
      for (let index = 0; index <= divisions; index++) {
        const label = node('span', 'time-ruler-label', recording
          ? `${((recording.firstPtsUs + span * index / divisions) / 1_000_000).toFixed(span > 30_000_000 ? 1 : 2)}s`
          : '—')
        label.style.left = `${index / divisions * 100}%`
        if (index === divisions) label.classList.add('last-mark')
        ruler.append(label)
      }
      for (const [slot, media] of data.recordings) {
        if (!showTwo && slot !== data.clock) continue
        const label = node('div', 'track-label')
        label.append(node('span', 'track-letter', slot === 'before' ? 'A' : 'B'),
          node('span', 'track-name', media?.media.label ?? (slot === 'before' ? 'Take A' : 'Take B')))
        labels.append(label)
        const row = node('div', 'track-row')
        row.dataset.take = slot
        row.classList.toggle('active-track', slot === data.clock)
        rows.append(row)
        if (!media) continue
        if (showTwo && span > 0) {
          const ownSpan = media.lastPtsUs - media.firstPtsUs
          row.style.width = `${Math.min(100, Math.max(2, ownSpan / span * 100))}%`
        }
        const tiles = Math.min(showTwo ? 10 : 12, media.media.frameCount)
        for (let tile = 0; tile < tiles; tile++) {
          const index = Math.round(tile / Math.max(1, tiles - 1) * (media.media.frameCount - 1))
          const picture = node('img', 'film-frame')
          picture.alt = ''
          picture.decoding = 'async'
          row.append(picture)
          void data.thumb(slot, index).then(url => {
            if (picture.isConnected) picture.src = url
          }).catch(() => {})
        }
      }
      scrub.max = String(Math.max(0, count - 1))
      scrub.disabled = count < 2
      marker.hidden = count === 0
      for (const control of [start, previous, play, next, end, speed]) control.disabled = count < 2
      const window = data.window
      selection.hidden = !recording || !window || !span
      if (recording && window && span) {
        const left = (data.timing(data.clock, window.startIndex).ptsUs - recording.firstPtsUs) / span
        const right = (data.timing(data.clock, window.endIndex).ptsUs - recording.firstPtsUs) / span
        selection.style.left = `${left * 100}%`
        selection.style.width = `${Math.max(0.3, (right - left) * 100)}%`
      }
    },
    update(frame, playing, rate) {
      time.textContent = frame ? timecode(frame.ptsUs) : '00:00:00.000'
      frameText.textContent = frame ? `Frame ${String(frame.index + 1).padStart(3, '0')} / ${Number(scrub.max) + 1}` : 'Frame —'
      if (play.getAttribute('aria-label') !== (playing ? 'Pause' : 'Play')) {
        const name = playing ? 'Pause' : 'Play'
        play.setAttribute('aria-label', name)
        play.title = name
        play.replaceChildren(icon(playing ? 'pause' : 'play'))
      }
      if (speed.value !== String(rate)) speed.value = String(rate)
      if (pointerTarget !== -1) return
      const recording = current?.recordings.find(([slot]) => slot === current?.clock)?.[1]
      const pct = frame && recording && recording.lastPtsUs > recording.firstPtsUs ?
        (frame.ptsUs - recording.firstPtsUs) / (recording.lastPtsUs - recording.firstPtsUs) * 100 : 0
      marker.style.left = `${Math.min(100, Math.max(0, pct))}%`
      scrub.value = String(frame?.index ?? 0)
      scrub.setAttribute('aria-valuetext', frame ? `Frame ${frame.index + 1}, ${timecode(frame.ptsUs)}` : 'No frame')
    }
  }
}
