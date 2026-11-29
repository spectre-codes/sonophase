import { expect, it } from 'vitest'
import { normalizedRegionToPixels, viewerTransform } from '../src/engine/geometry'
import { findFrame, linkedTime } from '../src/engine/timeline'
import type { Timeline } from '../src/types'

const variable: Timeline = { origin: 'explicit', frames: [
  { index: 0, ptsUs: 300_000, durationUs: 26_000 },
  { index: 1, ptsUs: 326_000, durationUs: 53_000 },
  { index: 2, ptsUs: 379_000, durationUs: 26_000 }
] }

it('preserves the source coordinate frame through crop, letterbox, zoom and pan', () => {
  const source = { width: 200, height: 110 }
  const transform = viewerTransform({
    source, viewport: { width: 600, height: 480 }, analysis: { width: 100, height: 55 },
    crop: { x: 20, y: 10, width: 120, height: 60 }, zoom: 2, pan: { x: -20, y: 55 }
  })
  const point = { x: 90, y: 55 }
  expect(transform.viewportToSource(transform.sourceToViewport(point))).toEqual(point)
  expect(transform.analysisToSource(transform.sourceToAnalysis(point))).toEqual(point)
  expect(transform.viewportToSource(transform.sourceToViewport({ x: 3, y: 3 }))).toBeNull()
  expect(normalizedRegionToPixels({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, source))
    .toEqual({ x: 50, y: 27, width: 100, height: 56 })
})

it('uses nonuniform exact presentation stamps and reports linked sessions outside the range', () => {
  expect(findFrame(variable, 355_000).index).toBe(2)
  expect(findFrame(variable, 355_000, 'before').index).toBe(1)
  expect(findFrame(variable, 355_000, 'after').index).toBe(2)
  expect(linkedTime(variable, variable, 10_000, 100_000).after).toBeNull()
  expect(linkedTime(variable, variable, 10_000, 20_000)).toMatchObject({ before: { index: 0 }, after: { index: 1 } })
})
