import { POP_MAX_CAP } from "./formulas.js"
import { hashRandom } from "./rng.js"
import type { Region, Terrain } from "./types.js"

export const MIN_REGIONS = 20
export const MAX_REGIONS = 100
const START_SPACING = 135
/** Region boxes are drawn about 104 by 60 units, so centres this far apart can never overlap. */
const MIN_SPACING = 120
const MAX_EDGE_FACTOR = 2.4
const EDGE_CUT_CHANCE = 0.18

const PREFIXES = [
  "Ash", "High", "Pine", "Green", "Salt", "Red", "Wheat", "Mid", "Kings", "Harbor", "Oak", "Sun",
  "Cross", "Dry", "Amber", "Tide", "Briar", "Stone", "Cinder", "Last", "Iron", "Silver", "Wolf", "Raven",
  "Elder", "Frost", "Gold", "Mist", "Thorn", "Storm", "Ember", "Moon", "Dawn", "Dusk", "Bright", "Black",
  "White", "Grey", "Long", "Deep", "Fair", "Hollow", "Lone", "North", "South", "East", "West", "Copper",
]

const SUFFIXES: Record<Terrain, string[]> = {
  mountains: ["peak", "pass", "crest", "gate", "spire", "fang"],
  hills: ["barrow", "ridge", "down", "knoll", "watch", "hold"],
  forest: ["wood", "holt", "fen", "hollow", "glade", "shade"],
  plains: ["field", "fold", "vale", "stead", "meadow", "home"],
  coast: ["haven", "shore", "light", "reach", "port", "strand"],
  desert: ["waste", "march", "dune", "scar", "dry", "barren"],
}

const FARM_BASE: Record<Terrain, number> = {
  plains: 0.85,
  coast: 0.55,
  forest: 0.45,
  hills: 0.35,
  desert: 0.15,
  mountains: 0.1,
}

interface Point {
  x: number
  y: number
  /** 0 at the centre of the landmass, 1 at its edge. */
  radial: number
}

interface Wave {
  fx: number
  fy: number
  phase: number
  weight: number
}

/** A region count from MIN_REGIONS to MAX_REGIONS inclusive, drawn from the seed so the same seed always gives the same map. */
export function regionCountFor(seed: number): number {
  return MIN_REGIONS + Math.floor(hashRandom(seed, 0, "region-count") * (MAX_REGIONS - MIN_REGIONS + 1))
}

/**
 * Builds an irregular landmass of `count` regions from a seed: the same seed always gives the same map.
 * Regions are scattered with blue-noise spacing inside a lumpy outline, joined by a planar neighbour graph
 * (with some routes severed to leave passes and chokepoints), then given terrain, names and rough starting populations.
 */
export function generateRegions(seed: number, count: number = regionCountFor(seed)): Region[] {
  const n = Math.max(MIN_REGIONS, Math.min(MAX_REGIONS, Math.floor(count)))
  const rand = (key: string, index = 0): number => hashRandom(seed, index, key)

  const points = scatterPoints(n, rand)
  const edges = buildNeighbourGraph(points, rand)

  // Normalise coordinates so the map starts near the origin.
  const minX = Math.min(...points.map((p) => p.x))
  const minY = Math.min(...points.map((p) => p.y))
  const maxY = Math.max(...points.map((p) => p.y))
  const elevation = makeWaves("elev", rand)
  const moisture = makeWaves("moist", rand)
  const used = new Set<string>()

  return points.map((point, id) => {
    const x = Math.round(point.x - minX + 100)
    const y = Math.round(point.y - minY + 90)
    const latitude = maxY === minY ? 0.5 : (point.y - minY) / (maxY - minY)
    const terrain = pickTerrain(point.radial, field(elevation, point.x, point.y), field(moisture, point.x, point.y), latitude, rand(`coast:${id}`))
    const farmability = clampFarm(FARM_BASE[terrain] + (rand(`farm:${id}`) - 0.5) * 0.14)

    let temperature = 6 + 22 * latitude + (rand(`temp:${id}`) - 0.5) * 4
    if (terrain === "mountains") temperature -= 6
    if (terrain === "desert") temperature += 6
    if (terrain === "coast") temperature += 1

    const scatter = (key: string): number => 0.8 + 0.4 * rand(`${key}:${id}`)
    const workers = 3 + Math.floor(rand(`workers:${id}`) * 10) + (terrain === "plains" ? 2 : 0)
    const soldiers = 2 + Math.floor(rand(`soldiers:${id}`) * 12) + (terrain === "hills" || terrain === "mountains" ? 2 : 0)
    const farmers = 1 + Math.floor(rand(`farmers:${id}`) * 5)

    return {
      id,
      name: uniqueName(terrain, id, used, rand),
      x,
      y,
      terrain,
      farmability,
      temperature: Math.round(temperature),
      condition: "clear",
      resources: {
        food: Math.round(farmability * 40 * scatter("rfood")),
        timber: Math.round((terrain === "forest" ? 75 : terrain === "plains" ? 28 : 12) * scatter("rtimber")),
        ore: Math.round((terrain === "mountains" ? 82 : terrain === "hills" ? 48 : 6) * scatter("rore")),
        stone: Math.round((terrain === "mountains" ? 74 : terrain === "hills" ? 44 : terrain === "desert" ? 30 : 14) * scatter("rstone")),
      },
      workers,
      soldiers,
      farmers,
      farmProgress: 0,
      training: 5 + Math.floor(rand(`training:${id}`) * 16),
      health: 60 + Math.floor(rand(`health:${id}`) * 21),
      morale: 50 + Math.floor(rand(`morale:${id}`) * 21),
      defense: 0,
      popMax: Math.min(POP_MAX_CAP, workers + soldiers + farmers),
      ownerId: null,
      neighbors: [...(edges[id] ?? [])].sort((a, b) => a - b),
    }
  })
}

// ---- layout ---------------------------------------------------------------

function scatterPoints(n: number, rand: (key: string, index?: number) => number): Point[] {
  const baseRx = 800 + 60 * rand("shape:rx")
  const baseRy = 480 + 70 * rand("shape:ry")
  const phase = [0, 1, 2].map((i) => rand(`shape:ph${i}`) * Math.PI * 2)
  const amp = [0.1 + 0.1 * rand("shape:a0"), 0.06 + 0.08 * rand("shape:a1"), 0.04 + 0.05 * rand("shape:a2")]

  // If the regions cannot be kept MIN_SPACING apart, the landmass grows until they can.
  let best: Point[] = []
  for (let scale = 1; scale < 6; scale *= 1.15) {
    const rx = baseRx * scale
    const ry = baseRy * scale
    const radialOf = (x: number, y: number): number => {
      const u = x / rx
      const v = y / ry
      const theta = Math.atan2(v, u)
      const limit = 1 + amp[0]! * Math.sin(2 * theta + phase[0]!) + amp[1]! * Math.sin(3 * theta + phase[1]!) + amp[2]! * Math.sin(5 * theta + phase[2]!)
      return Math.hypot(u, v) / limit
    }
    const points: Point[] = []
    let spacing = START_SPACING
    let serial = 0
    while (points.length < n && spacing >= MIN_SPACING && serial < 80_000) {
      let pick: Point | null = null
      let bestGap = -1
      let valid = 0
      for (let tries = 0; tries < 40 && valid < 10; tries++) {
        serial += 1
        const x = (rand("px", serial) * 2 - 1) * rx * 1.25
        const y = (rand("py", serial) * 2 - 1) * ry * 1.25
        const radial = radialOf(x, y)
        if (radial > 0.96) continue
        let gap = Infinity
        for (const p of points) gap = Math.min(gap, Math.hypot(p.x - x, p.y - y))
        if (gap < spacing) continue
        valid += 1
        if (gap > bestGap) {
          pick = { x, y, radial }
          bestGap = gap
        }
      }
      if (pick) points.push(pick)
      else spacing *= 0.97
    }
    best = points
    if (points.length === n) break
  }
  // Number regions in reading order so ids feel natural on the map.
  return best.sort((a, b) => Math.round(a.y / 160) - Math.round(b.y / 160) || a.x - b.x)
}

/** Gabriel graph (planar, always connected), then severing long and some random routes while staying connected. */
function buildNeighbourGraph(points: Point[], rand: (key: string, index?: number) => number): Set<number>[] {
  const n = points.length
  const adj: Set<number>[] = points.map(() => new Set<number>())
  const dist2 = (a: Point, b: Point): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2
  const edges: [number, number][] = []
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = points[i]!
      const b = points[j]!
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, radial: 0 }
      const r2 = dist2(a, b) / 4
      let open = true
      for (let k = 0; k < n && open; k++) {
        if (k !== i && k !== j && dist2(points[k]!, mid) < r2) open = false
      }
      if (open) {
        edges.push([i, j])
        adj[i]!.add(j)
        adj[j]!.add(i)
      }
    }
  }

  const connectedWithout = (a: number, b: number): boolean => {
    const seen = new Set<number>([0])
    const stack = [0]
    while (stack.length) {
      const cur = stack.pop()!
      for (const next of adj[cur]!) {
        if ((cur === a && next === b) || (cur === b && next === a)) continue
        if (!seen.has(next)) {
          seen.add(next)
          stack.push(next)
        }
      }
    }
    return seen.size === n
  }
  const sever = (a: number, b: number): void => {
    adj[a]!.delete(b)
    adj[b]!.delete(a)
  }

  const maxLen2 = (START_SPACING * MAX_EDGE_FACTOR) ** 2
  const longFirst = [...edges].sort((p, q) => dist2(points[q[0]]!, points[q[1]]!) - dist2(points[p[0]]!, points[p[1]]!))
  for (const [a, b] of longFirst) {
    if (dist2(points[a]!, points[b]!) > maxLen2 && connectedWithout(a, b)) sever(a, b)
  }
  for (const [a, b] of edges) {
    if (!adj[a]!.has(b)) continue
    if (adj[a]!.size >= 3 && adj[b]!.size >= 3 && rand(`cut:${a}:${b}`) < EDGE_CUT_CHANCE && connectedWithout(a, b)) sever(a, b)
  }
  return adj
}

// ---- terrain --------------------------------------------------------------

function makeWaves(name: string, rand: (key: string, index?: number) => number): Wave[] {
  return [0, 1, 2].map((k) => ({
    fx: (rand(`${name}:fx${k}`) * 2 - 1) * 0.014,
    fy: (rand(`${name}:fy${k}`) * 2 - 1) * 0.014,
    phase: rand(`${name}:ph${k}`) * Math.PI * 2,
    weight: 1 / (k + 1),
  }))
}

/** Smooth value in 0..1 built from a few sine waves. */
function field(waves: Wave[], x: number, y: number): number {
  let sum = 0
  let total = 0
  for (const w of waves) {
    sum += w.weight * Math.sin(w.fx * x + w.fy * y + w.phase)
    total += w.weight
  }
  return (sum / total + 1) / 2
}

function pickTerrain(radial: number, elev: number, moist: number, latitude: number, roll: number): Terrain {
  if (radial >= 0.93 || (radial >= 0.82 && roll < 0.3)) return "coast"
  if (elev >= 0.7) return "mountains"
  if (elev >= 0.58) return "hills"
  if (latitude > 0.55 && moist < 0.47) return "desert"
  if (moist >= 0.58) return "forest"
  return "plains"
}

function clampFarm(value: number): number {
  return Math.max(0.05, Math.min(0.95, Math.round(value * 1000) / 1000))
}

function uniqueName(terrain: Terrain, id: number, used: Set<string>, rand: (key: string, index?: number) => number): string {
  const suffixes = SUFFIXES[terrain]
  for (let attempt = 0; attempt < 200; attempt++) {
    const name = PREFIXES[Math.floor(rand(`np:${id}`, attempt) * PREFIXES.length)]! + suffixes[Math.floor(rand(`ns:${id}`, attempt) * suffixes.length)]!
    if (!used.has(name)) {
      used.add(name)
      return name
    }
  }
  const fallback = `Outpost ${id + 1}`
  used.add(fallback)
  return fallback
}
