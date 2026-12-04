// Where the map's pictures go. Towns, castles and farmhouses must stand wholly on land, boats wholly on water, every one
// close to its region, and no picture may overlap another or a region's own box. Nothing here touches the page, so it can
// be tested on its own.

import type { Point } from "./landmass.js"

export interface Rect {
  x1: number
  y1: number
  x2: number
  y2: number
}

/** Tells how much of the point is land: 0 for open water, 1 for solid land (a coastline pixel may be in between). */
export interface Mask {
  cover(x: number, y: number): number
}

export interface Request {
  /** Stable name of the picture, such as "village:12" or "boat:3". */
  key: string
  /** The region's centre, which the picture stays close to. */
  ax: number
  ay: number
  w: number
  h: number
  /** Boats float, everything else stands. */
  water: boolean
  /** The direction (radians, y pointing down) the picture would like to lie in from the region. */
  angle: number
}

/** Space kept clear around every picture and box. */
export const SPRITE_GAP = 2
/** Samples across a picture are at most this far apart when checking land and water. */
const SAMPLE_STEP = 2
/** Rings are this far apart when searching outwards from a region. */
const RING_STEP = 4
/** Boats keep this far from any land, and everything else this far from the water. */
export const SHORE_MARGIN = 2
export const LAND_MARGIN = 1
/** Only this share of a picture, measured up from its bottom edge, needs to stand on the right ground. */
export const GROUND_SHARE = 0.25
/** A point counts as land for a picture standing on it only when it is nearly solid, not a half-covered coastline pixel. */
const SOLID = 0.99

export function rectsOverlap(a: Rect, b: Rect, gap = 0): boolean {
  return a.x1 < b.x2 + gap && a.x2 + gap > b.x1 && a.y1 < b.y2 + gap && a.y2 + gap > b.y1
}

/** A mask made of polygons: land inside any of them. Polygons are filed by area so a point only meets the nearby ones. */
export function polygonMask(polygons: readonly (readonly Point[])[]): Mask {
  const CELL = 128
  const buckets = new Map<string, { points: readonly Point[]; x1: number; y1: number; x2: number; y2: number }[]>()
  for (const points of polygons) {
    if (points.length < 3) continue
    let x1 = Infinity
    let y1 = Infinity
    let x2 = -Infinity
    let y2 = -Infinity
    for (const p of points) {
      x1 = Math.min(x1, p.x)
      y1 = Math.min(y1, p.y)
      x2 = Math.max(x2, p.x)
      y2 = Math.max(y2, p.y)
    }
    const entry = { points, x1, y1, x2, y2 }
    for (let cx = Math.floor(x1 / CELL); cx <= Math.floor(x2 / CELL); cx++) {
      for (let cy = Math.floor(y1 / CELL); cy <= Math.floor(y2 / CELL); cy++) {
        const key = `${cx},${cy}`
        const list = buckets.get(key)
        if (list) list.push(entry)
        else buckets.set(key, [entry])
      }
    }
  }
  const inside = (points: readonly Point[], x: number, y: number): boolean => {
    let result = false
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i]!
      const b = points[j]!
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) result = !result
    }
    return result
  }
  return {
    cover(x, y) {
      const list = buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`)
      if (!list) return 0
      for (const entry of list) {
        if (x < entry.x1 || x > entry.x2 || y < entry.y1 || y > entry.y2) continue
        if (inside(entry.points, x, y)) return 1
      }
      return 0
    },
  }
}

/**
 * True when a picture of this kind may stand in `rect`: inside the bounds, clear of everything taken, and with its whole
 * bottom quarter on land (or on water, for boats). The rest may reach over the other kind of ground.
 */
export function fits(rect: Rect, water: boolean, mask: Mask | null, bounds: Rect | null, taken: readonly Rect[]): boolean {
  if (bounds && (rect.x1 < bounds.x1 || rect.y1 < bounds.y1 || rect.x2 > bounds.x2 || rect.y2 > bounds.y2)) return false
  for (const other of taken) if (rectsOverlap(rect, other, SPRITE_GAP)) return false
  if (!mask) return true
  const margin = water ? SHORE_MARGIN : LAND_MARGIN
  const x1 = rect.x1 - margin
  const x2 = rect.x2 + margin
  const y1 = rect.y2 - (rect.y2 - rect.y1) * GROUND_SHARE
  const y2 = rect.y2 + margin
  const nx = Math.max(1, Math.ceil((x2 - x1) / SAMPLE_STEP))
  const ny = Math.max(1, Math.ceil((y2 - y1) / SAMPLE_STEP))
  for (let i = 0; i <= nx; i++) {
    const x = x1 + ((x2 - x1) * i) / nx
    for (let j = 0; j <= ny; j++) {
      const y = y1 + ((y2 - y1) * j) / ny
      const cover = mask.cover(x, y)
      if (water ? cover > 0 : cover < SOLID) return false
    }
  }
  return true
}

/**
 * The nearest spot to the region where the picture fits: rings of candidate centres spread outwards, each tried from the
 * preferred direction round both ways, and the first that fits wins. Null when nothing within `reach` does.
 */
export function findSpot(request: Request, mask: Mask | null, bounds: Rect | null, taken: readonly Rect[], reach: number): Rect | null {
  const at = (cx: number, cy: number): Rect => ({ x1: cx - request.w / 2, y1: cy - request.h / 2, x2: cx + request.w / 2, y2: cy + request.h / 2 })
  for (let r = 0; r <= reach; r += RING_STEP) {
    const count = r === 0 ? 1 : Math.max(12, Math.ceil((2 * Math.PI * r) / 8))
    for (let i = 0; i < count; i++) {
      // 0, +1, -1, +2, -2 ... steps away from the preferred direction.
      const step = i % 2 === 1 ? (i + 1) / 2 : -i / 2
      const theta = request.angle + (step * 2 * Math.PI) / count
      const rect = at(request.ax + r * Math.cos(theta), request.ay + r * Math.sin(theta))
      if (fits(rect, request.water, mask, bounds, taken)) return rect
    }
  }
  return null
}

export interface Placement {
  /** Where each requested picture goes. Pictures nothing could fit are missing; the caller must draw them somewhere. */
  rects: Map<string, Rect>
  /** The keys of requests that found no place. */
  unplaced: string[]
}

/**
 * Places every request, keeping the spots in `kept` (pictures already placed that still stand) and fitting the rest around
 * them in the order given. `taken` holds fixed boxes such as the regions themselves.
 */
export function placeAll(requests: readonly Request[], mask: Mask | null, bounds: Rect | null, fixed: readonly Rect[], kept: ReadonlyMap<string, Rect> = new Map(), reach = 360): Placement {
  const rects = new Map<string, Rect>()
  const taken: Rect[] = [...fixed]
  for (const request of requests) {
    const old = kept.get(request.key)
    if (old) {
      rects.set(request.key, old)
      taken.push(old)
    }
  }
  const unplaced: string[] = []
  for (const request of requests) {
    if (rects.has(request.key)) continue
    // Land can run short round a crowded region: look further out before giving up.
    const rect = findSpot(request, mask, bounds, taken, reach) ?? findSpot(request, mask, bounds, taken, reach * 3)
    if (rect) {
      rects.set(request.key, rect)
      taken.push(rect)
    } else unplaced.push(request.key)
  }
  return { rects, unplaced }
}
