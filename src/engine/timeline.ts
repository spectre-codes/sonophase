import type { FrameTiming, Timeline } from '../types'

export type SeekPolicy = 'nearest' | 'before' | 'after'
export type FrameQueryPolicy = SeekPolicy | 'exact'
export interface PlaybackState {
  readonly index: number
  readonly ptsUs: number
  readonly rate: number
  readonly playing: boolean
}

export function findFrame(timeline: Timeline, ptsUs: number, policy: SeekPolicy = 'nearest'): FrameTiming {
  const { frames } = timeline
  if (!frames.length || !Number.isFinite(ptsUs) || !['nearest', 'before', 'after'].includes(policy)) throw new RangeError('INVALID_TIME')
  let low = 0
  let high = frames.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (frames[mid].ptsUs < ptsUs) low = mid + 1
    else high = mid
  }
  const next = frames[Math.min(low, frames.length - 1)]
  if (low === 0 || next.ptsUs === ptsUs || policy === 'after') return next
  const previous = frames[low - 1]
  if (policy === 'before' || ptsUs - previous.ptsUs <= next.ptsUs - ptsUs) return previous
  return next
}

export function queryFrame(timeline: Timeline, ptsUs: number, policy: FrameQueryPolicy = 'exact'): FrameTiming | null {
  const frame = findFrame(timeline, ptsUs, policy === 'exact' ? 'nearest' : policy)
  return policy === 'exact' && frame.ptsUs !== ptsUs ? null : frame
}

export interface LinkedTime {
  readonly relativeUs: number
  readonly before: FrameTiming | null
  readonly after: FrameTiming | null
}

export function linkedTime(before: Timeline, after: Timeline, relativeUs: number, afterOffsetUs = 0): LinkedTime {
  if (![relativeUs, afterOffsetUs].every(Number.isSafeInteger)) throw new RangeError('INVALID_ALIGNMENT')
  const lookup = (timeline: Timeline, offsetUs: number): FrameTiming | null => {
    const first = timeline.frames.at(0)
    const last = timeline.frames.at(-1)
    if (!first || !last) return null
    const ptsUs = first.ptsUs + relativeUs + offsetUs
    if (ptsUs < first.ptsUs || ptsUs >= last.ptsUs + Math.max(1, last.durationUs)) return null
    return findFrame(timeline, ptsUs, 'before')
  }
  return { relativeUs, before: lookup(before, 0), after: lookup(after, afterOffsetUs) }
}
