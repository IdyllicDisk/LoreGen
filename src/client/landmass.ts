// Land for the map. The paths between regions form a planar graph; every area that is closed in on all sides by
// paths is land, and the outside of the graph is sea. Each enclosed area is shared out between the regions at its
// corners, every point going to the nearest corner, so the land takes its colour from the regions around it.
// Nothing here touches the page, so it can be tested on its own.

export interface Point {
  x: number
  y: number
}

/** What the map needs to know about a region: where it is and which regions its paths lead to. */
export interface MapNode {
  id: number
  x: number
  y: number
  neighbors: number[]
}

/** A piece of enclosed land that belongs to one region. */
export interface LandPatch {
  regionId: number
  points: Point[]
}

/** Land colours by terrain. Chosen so that all six stay apart from each other and from the sea. */
export const TERRAIN_FILL: Record<string, string> = {
  mountains: "#6b6f77",
  hills: "#d0d0c6",
  forest: "#2f7d41",
  plains: "#aadc72",
  desert: "#e6c448",
  coast: "#79c4f0",
}
export const SEA_COLOR = "#06303a"

function signedArea(points: Point[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!
    const b = points[(i + 1) % points.length]!
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

export function polygonArea(points: Point[]): number {
  return Math.abs(signedArea(points))
}

/**
 * The enclosed areas of the path graph, each as the ids of the regions around it in order. Paths that lead nowhere
 * (and the whole outer boundary) enclose nothing, so only closed areas appear.
 */
export function enclosedFaces(nodes: MapNode[]): number[][] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const links = new Map<number, Set<number>>(nodes.map((node) => [node.id, new Set<number>()]))
  for (const node of nodes) {
    for (const other of node.neighbors) {
      if (other === node.id || !byId.has(other)) continue
      links.get(node.id)!.add(other)
      links.get(other)!.add(node.id)
    }
  }

  // Each region's paths in order of direction, so that "the next path round the corner" can be found.
  const around = new Map<number, number[]>()
  const position = new Map<number, Map<number, number>>()
  for (const node of nodes) {
    const sorted = [...links.get(node.id)!].sort((a, b) => {
      const pa = byId.get(a)!
      const pb = byId.get(b)!
      return Math.atan2(pa.y - node.y, pa.x - node.x) - Math.atan2(pb.y - node.y, pb.x - node.x) || a - b
    })
    around.set(node.id, sorted)
    position.set(node.id, new Map(sorted.map((id, index) => [id, index])))
  }

  // Walk every path in both directions, always turning as far towards one side as the paths allow: that follows the
  // edge of one area. Areas walked in the inside direction have positive area; the outside of the graph has negative.
  const walked = new Set<string>()
  const faces: number[][] = []
  for (const node of nodes) {
    for (const first of around.get(node.id)!) {
      if (walked.has(`${node.id}>${first}`)) continue
      const ids: number[] = []
      let from = node.id
      let to = first
      while (!walked.has(`${from}>${to}`)) {
        walked.add(`${from}>${to}`)
        ids.push(from)
        const ring = around.get(to)!
        const next = ring[(position.get(to)!.get(from)! - 1 + ring.length) % ring.length]!
        from = to
        to = next
      }
      if (signedArea(ids.map((id) => byId.get(id)!)) > 1e-6) faces.push(ids)
    }
  }
  return faces
}

/** Keeps the part of a polygon that is at least as close to `keep` as to `other`. */
function clipToNearer(polygon: Point[], keep: Point, other: Point): Point[] {
  const dx = other.x - keep.x
  const dy = other.y - keep.y
  const limit = (other.x * other.x + other.y * other.y - keep.x * keep.x - keep.y * keep.y) / 2
  const side = (p: Point): number => dx * p.x + dy * p.y - limit
  const out: Point[] = []
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!
    const b = polygon[(i + 1) % polygon.length]!
    const sa = side(a)
    const sb = side(b)
    if (sa <= 0) out.push(a)
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
      const t = sa / (sa - sb)
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
    }
  }
  return out
}

/** Every enclosed area, divided between the regions at its corners. Together the patches cover exactly the enclosed land. */
export function landPatches(nodes: MapNode[]): LandPatch[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const patches: LandPatch[] = []
  for (const face of enclosedFaces(nodes)) {
    const outline = face.map((id) => ({ x: byId.get(id)!.x, y: byId.get(id)!.y }))
    for (const id of new Set(face)) {
      let piece = outline
      for (const other of new Set(face)) {
        if (other === id) continue
        piece = clipToNearer(piece, byId.get(id)!, byId.get(other)!)
        if (piece.length < 3) break
      }
      if (piece.length >= 3 && polygonArea(piece) > 0.5) patches.push({ regionId: id, points: piece })
    }
  }
  return patches
}
