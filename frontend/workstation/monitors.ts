import { viewportRegion } from '../index'
import type { ColorFrame, Point, Rect, Region, Slot, ViewerGeometry } from '../../src/index'
import type { MonitorOptions } from './context'
import { icon, node, timecode } from './dom'

type MonitorFrame = ColorFrame | null
const probeColors = ['#e9a24d', '#5dc1e0', '#c9dd77', '#dca2e8', '#f7897c', '#74d6ac', '#f3d479', '#9ca7ff']
interface Display {
  frame(): MonitorFrame
  probes(): readonly Region[]
  selection(): string | undefined
  gainReadout?(): string
  displacement?(frame: ColorFrame): readonly { region: Region; dx: number; dy: number }[]
  geometry(): { zoom: number; pan: Point }
  tool(): 'probe' | 'anchor' | 'pan'
  movePan(delta: Point): void
  setRegion(rect: Rect, role: 'probe' | 'anchor'): void
  selectRegion(id: string): void
  placeholder(): string
}

export function createMonitor(slot: Slot, options: MonitorOptions, display: Display) {
  const monitor = node('section', 'monitor')
  monitor.dataset.kind = options.kind ?? 'source'
  monitor.dataset.slot = slot
  const header = node('header', 'monitor-header')
  const reading = node('span', 'technical')
  const gainReading = display.gainReadout ? node('span', 'monitor-gain technical') : null
  header.append(node('span', 'monitor-label', options.label ?? 'Source'))
  if (gainReading) header.append(gainReading)
  header.append(reading)
  const stage = node('div', 'monitor-stage')
  const canvas = node('canvas', 'monitor-pixels')
  canvas.setAttribute('aria-label', options.label ?? 'Source recording')
  const placeholderText = node('span')
  const empty = node('div', 'monitor-empty')
  empty.append(icon(options.kind === 'difference' ? 'compare' : 'media'), placeholderText)
  stage.append(canvas, empty)
  monitor.append(header, stage)
  const surface = document.createElement('canvas')
  const sourceCtx = surface.getContext('2d')
  const ctx = canvas.getContext('2d')
  let previous: MonitorFrame = null
  let drag: { start: Point; end: Point; pan: boolean } | null = null

  const geometry = (frame: ColorFrame): ViewerGeometry => ({
    viewport: { width: stage.clientWidth, height: stage.clientHeight },
    source: frame, analysis: frame, ...display.geometry()
  })

  const paint = () => {
    const frame = display.frame()
    const w = stage.clientWidth
    const h = stage.clientHeight
    if (!ctx || !sourceCtx || !w || !h) return
    empty.hidden = frame !== null
    if (!frame) placeholderText.textContent = display.placeholder()
    reading.textContent = frame ? timecode(frame.ptsUs) : '—'
    stage.dataset.frame = frame ? String(frame.index) : ''
    if (gainReading && display.gainReadout) gainReading.textContent = display.gainReadout()
    const dpr = Math.min(devicePixelRatio, 2)
    const cw = Math.round(w * dpr)
    const ch = Math.round(h * dpr)
    if (cw !== canvas.width || ch !== canvas.height) {
      canvas.width = cw
      canvas.height = ch
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!frame) return
    if (previous !== frame) {
      if (surface.width !== frame.width || surface.height !== frame.height) {
        surface.width = frame.width
        surface.height = frame.height
      }
      sourceCtx.putImageData(new ImageData(frame.rgba as Uint8ClampedArray<ArrayBuffer>, frame.width, frame.height), 0, 0)
      previous = frame
    }
    const { zoom, pan } = display.geometry()
    const scale = Math.min(w / frame.width, h / frame.height) * zoom
    const width = frame.width * scale
    const height = frame.height * scale
    const x = (w - width) / 2 + pan.x
    const y = (h - height) / 2 + pan.y
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(surface, x, y, width, height)
    if (options.interactive) {
      ctx.font = 'bold 12px monospace'
      for (const [index, region] of display.probes().entries()) {
        const color = region.role === 'anchor' ? '#ced2d8' : probeColors[index % probeColors.length]
        const rx = x + width * region.rect.x
        const ry = y + height * region.rect.y
        const rw = width * region.rect.width
        const rh = height * region.rect.height
        const active = region.id === display.selection()
        ctx.strokeStyle = '#131416c9'
        ctx.lineWidth = active ? 4 : 3
        ctx.strokeRect(rx, ry, rw, rh)
        ctx.strokeStyle = color
        ctx.lineWidth = active ? 2 : 1
        ctx.strokeRect(rx, ry, rw, rh)
        const labelWidth = ctx.measureText(region.id).width + 9
        ctx.fillStyle = color
        ctx.fillRect(rx - 1, Math.max(0, ry - 16), labelWidth, 15)
        ctx.fillStyle = '#141615'
        ctx.fillText(region.id, rx + 3, Math.max(11, ry - 5))
      }
    }
    const vectors = display.displacement?.(frame) ?? []
    for (const { region, dx, dy } of vectors) {
      const cx = x + width * (region.rect.x + region.rect.width / 2)
      const cy = y + height * (region.rect.y + region.rect.height / 2)
      const tipX = cx + 12 * width * dx
      const tipY = cy + 12 * height * dy
      const angle = Math.atan2(tipY - cy, tipX - cx)
      ctx.strokeStyle = '#e3f3aa'
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.arc(cx, cy, 2.2, 0, 2 * Math.PI)
      ctx.moveTo(cx, cy)
      ctx.lineTo(tipX, tipY)
      if (Math.hypot(tipX - cx, tipY - cy) > 5) {
        ctx.lineTo(tipX - 6 * Math.cos(angle - .5), tipY - 6 * Math.sin(angle - .5))
        ctx.moveTo(tipX, tipY)
        ctx.lineTo(tipX - 6 * Math.cos(angle + .5), tipY - 6 * Math.sin(angle + .5))
      }
      ctx.stroke()
    }
    if (options.kind === 'difference') {
      ctx.strokeStyle = '#a0afbb55'
      ctx.lineWidth = 1
      ctx.beginPath()
      for (let i = 1; i < 10; i++) {
        ctx.moveTo(x + i * width / 10, y)
        ctx.lineTo(x + i * width / 10, y + height)
      }
      for (let i = 1; i < 6; i++) {
        ctx.moveTo(x, y + i * height / 6)
        ctx.lineTo(x + width, y + i * height / 6)
      }
      ctx.stroke()
    }
    if (drag && !drag.pan) {
      ctx.strokeStyle = display.tool() === 'anchor' ? '#ced2d8' : '#c5dd73'
      ctx.setLineDash([5, 4])
      ctx.strokeRect(drag.start.x, drag.start.y, drag.end.x - drag.start.x, drag.end.y - drag.start.y)
      ctx.setLineDash([])
    }
  }

  if (options.interactive) {
    stage.classList.add('monitor-interactive')
    const local = (event: PointerEvent) => {
      const bounds = stage.getBoundingClientRect()
      return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    }
    stage.addEventListener('pointerdown', event => {
      if (!display.frame() || event.button !== 0) return
      const point = local(event)
      drag = { start: point, end: point, pan: display.tool() === 'pan' }
      stage.setPointerCapture(event.pointerId)
    })
    stage.addEventListener('pointermove', event => {
      if (!drag) return
      const point = local(event)
      if (drag.pan) display.movePan({ x: point.x - drag.end.x, y: point.y - drag.end.y })
      drag.end = point
      paint()
    })
    stage.addEventListener('pointerup', event => {
      if (!drag) return
      const frame = display.frame()
      const { start, pan } = drag
      const end = local(event)
      drag = null
      if (frame && !pan) {
        const moved = Math.hypot(start.x - end.x, start.y - end.y)
        if (moved >= 5) {
          const region = viewportRegion(geometry(frame), start, end)
          if (region) display.setRegion(region, display.tool() === 'anchor' ? 'anchor' : 'probe')
        } else {
          const point = viewportRegion(geometry(frame), start, { x: start.x + 0.1, y: start.y + 0.1 })
          if (point) {
            const hit = display.probes().find(({ rect }) => point.x >= rect.x && point.x <= rect.x + rect.width &&
              point.y >= rect.y && point.y <= rect.y + rect.height)
            if (hit) display.selectRegion(hit.id)
          }
        }
      }
      paint()
    })
    stage.addEventListener('pointercancel', () => { drag = null; paint() })
  }
  const observer = new ResizeObserver(paint)
  observer.observe(stage)
  return { monitor, paint, cleanup: () => observer.disconnect() }
}

export function pixelDifference(before: ColorFrame | null, after: ColorFrame | null): ColorFrame | null {
  if (!before || !after || before.width !== after.width || before.height !== after.height) return null
  const rgba = new Uint8ClampedArray(before.rgba.length)
  for (let index = 0; index < rgba.length; index += 4) {
    const red = Math.abs(before.rgba[index] - after.rgba[index])
    const green = Math.abs(before.rgba[index + 1] - after.rgba[index + 1])
    const blue = Math.abs(before.rgba[index + 2] - after.rgba[index + 2])
    const delta = 18 + 4 * (0.2126 * red + 0.7152 * green + 0.0722 * blue)
    rgba[index] = rgba[index + 1] = rgba[index + 2] = delta
    rgba[index + 3] = 255
  }
  return { ...before, rgba }
}
