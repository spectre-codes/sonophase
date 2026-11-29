import type { Point, Rect, Size } from '../types'

export interface ViewerGeometry {
  readonly viewport: Size
  readonly source: Size
  readonly analysis: Size
  /** Crop measured in oriented source pixels. */
  readonly crop?: Rect
  readonly zoom: number
  readonly pan: Point
}

function positive(size: Size): boolean {
  return Number.isFinite(size.width) && size.width > 0 &&
    Number.isFinite(size.height) && size.height > 0
}

export function viewerTransform(geometry: ViewerGeometry) {
  const { viewport, source, analysis, zoom, pan } = geometry
  const crop = geometry.crop ?? { x: 0, y: 0, ...source }
  if (![viewport, source, analysis, crop].every(positive) ||
      ![pan.x, pan.y, crop.x, crop.y, zoom].every(Number.isFinite) ||
      zoom <= 0 || crop.x < 0 || crop.y < 0 ||
      crop.x + crop.width > source.width || crop.y + crop.height > source.height) {
    throw new RangeError('INVALID_VIEWER_GEOMETRY')
  }
  const scale = zoom * Math.min(viewport.width / crop.width, viewport.height / crop.height)
  const left = (viewport.width - crop.width * scale) / 2 + pan.x
  const top = (viewport.height - crop.height * scale) / 2 + pan.y

  return {
    sourceToViewport: ({ x, y }: Point): Point =>
      ({ x: left + (x - crop.x) * scale, y: top + (y - crop.y) * scale }),
    viewportToSource: ({ x, y }: Point): Point | null => {
      const u = (x - left) / scale
      const v = (y - top) / scale
      return u >= 0 && v >= 0 && u < crop.width && v < crop.height
        ? { x: u + crop.x, y: v + crop.y } : null
    },
    sourceToAnalysis: ({ x, y }: Point): Point =>
      ({ x: x * analysis.width / source.width, y: y * analysis.height / source.height }),
    analysisToSource: ({ x, y }: Point): Point =>
      ({ x: x * source.width / analysis.width, y: y * source.height / analysis.height }),
    sourceToNormalized: ({ x, y }: Point): Point => ({ x: x / source.width, y: y / source.height })
  }
}

export function normalizedRegionToPixels(rect: Rect, size: Size): Rect {
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
      rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
      rect.x + rect.width > 1 + Number.EPSILON || rect.y + rect.height > 1 + Number.EPSILON) {
    throw new RangeError('INVALID_REGION')
  }
  const x = Math.floor(rect.x * size.width)
  const y = Math.floor(rect.y * size.height)
  return {
    x,
    y,
    width: Math.min(size.width, Math.ceil((rect.x + rect.width) * size.width)) - x,
    height: Math.min(size.height, Math.ceil((rect.y + rect.height) * size.height)) - y
  }
}
