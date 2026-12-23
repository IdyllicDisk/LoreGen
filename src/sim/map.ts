import { BOT_ALLIANCE_TICKS, CONFLICT_INTENSITY_MAX, POP_MAX_CAP, populationOf, skillForRegions } from "./formulas.js"
import { generateRegions } from "./mapgen.js"
import { WORLD_REGIONS, generateWorldRegions } from "./worldmap.js"
import { newHero, normalizeHeroes } from "./hero.js"
import { hashRandom } from "./rng.js"
import type { Conflict, MapKind, Nation, Region, World } from "./types.js"
import { MAX_PLAYERS, PLAYER_STARTS, REGIONS_PER_PLAYER } from "./types.js"

// One per nation at full capacity: 2 bot realms and MAX_PLAYERS players, so no two share a colour.
const COLORS = ["#8c3a32", "#1f6f5b", "#2d4a8a", "#a15c07", "#6d3b66", "#3e6b2e", "#8a3e5b", "#3d6d8a", "#7d7a2a", "#1b8a9a", "#a0359a", "#5e5448"]

export interface WorldOptions {
  seed?: number
  randomEvents?: boolean
  botsEnabled?: boolean
  /** Workers multiply slowly (each birth costs food) and everyone eats each tick. Defaults to on. */
  populationGrowth?: boolean
  /** Regions pay taxes and the nation pays upkeep each tick. Defaults to on. */
  economy?: boolean
  /** Number of regions on the generated map (8 to 80). Defaults to 40. Ignored on the world map. */
  regionCount?: number
  /** Which map: a random landmass (the default) or the real-world map. */
  map?: MapKind
}

/** Homeland regions, in the order players are given them. Older saved worlds fall back to the original four. */
export function playerStartsOf(world: World): number[] {
  return world.playerStarts ?? PLAYER_STARTS
}

/** How many players a map of this size has room for: up to MAX_PLAYERS, fewer on small maps. */
export function playerSlotsFor(regionCount: number): number {
  return Math.max(1, Math.min(MAX_PLAYERS, Math.floor(regionCount / REGIONS_PER_PLAYER)))
}

export function createWorld(options: WorldOptions = {}): World {
  const seed = options.seed ?? 260329
  const mapKind: MapKind = options.map === "world" ? "world" : "random"
  const world: World = {
    mapKind,
    seed,
    tick: 0,
    nextId: 1,
    randomEvents: options.randomEvents ?? true,
    botsEnabled: options.botsEnabled ?? true,
    populationGrowth: options.populationGrowth ?? true,
    economy: options.economy ?? true,
    regions: mapKind === "world" ? generateWorldRegions(seed) : generateRegions(seed, options.regionCount),
    nations: [],
    orders: [],
    conflicts: [],
    wars: [],
    boats: [],
    nextBoatId: 1,
    log: [],
    allianceRequests: [],
  }

  // Two bot realms and the player homelands start as far apart as the map allows.
  // Starting places go by the mainland alone: the island is a prize to sail to, not somewhere to begin.
  const anchors = pickAnchors(world, 2 + playerSlotsFor(mainlandOf(world).length))
  world.playerStarts = anchors.slice(2)
  const taken = new Set(anchors)
  // On the world map the bot realms keep each region's real people and only gain readiness and a treasury.
  const real = mapKind === "world"
  foundBot(world, "Ashen Compact", cluster(world, anchors[0]!, 3, taken), 90, 22, 30, 38, real)
  foundBot(world, "River League", cluster(world, anchors[1]!, 3, taken), 110, 18, 34, 34, real)
  return world
}

/** The regions of the mainland: all of them, except the island a random map may have. */
export function mainlandOf(world: World): Region[] {
  return world.regions.filter((region) => !region.island)
}

/** Route distance (in regions) from `from` to every region, or Infinity where unreachable. */
function hopsFrom(world: World, from: number): number[] {
  const dist = world.regions.map(() => Infinity)
  dist[from] = 0
  const queue = [from]
  while (queue.length) {
    const current = queue.shift()!
    // Distance counts the water too: islands are far from the mainland, not unreachable.
    const here = regionById(world, current)
    for (const next of new Set([...here.neighbors, ...(here.seaNeighbors ?? [])])) {
      if (dist[next] === Infinity) {
        dist[next] = dist[current]! + 1
        queue.push(next)
      }
    }
  }
  return dist
}

/** Spread-out, settleable regions: each pick is as many routes away as possible from the ones already chosen. */
function pickAnchors(world: World, count: number): number[] {
  const mainland = mainlandOf(world)
  let eligible = mainland.filter((region) => region.terrain !== "mountains" && region.terrain !== "desert" && region.farmability >= 0.3)
  if (eligible.length < count) eligible = mainland
  const first = eligible[Math.floor(hashRandom(world.seed, 0, "anchor:first") * eligible.length)]!
  const chosen = [first]
  const reach = [hopsFrom(world, first.id)]
  while (chosen.length < count && chosen.length < eligible.length) {
    let best: Region | null = null
    let bestHops = -1
    let bestGap = -1
    for (const region of eligible) {
      if (chosen.includes(region)) continue
      const hopGap = Math.min(...reach.map((dist) => dist[region.id]!))
      const gap = Math.min(...chosen.map((other) => Math.hypot(other.x - region.x, other.y - region.y)))
      if (hopGap > bestHops || (hopGap === bestHops && gap > bestGap)) {
        best = region
        bestHops = hopGap
        bestGap = gap
      }
    }
    if (!best) break
    chosen.push(best)
    reach.push(hopsFrom(world, best.id))
  }
  return chosen.map((region) => region.id)
}

/** A capital plus its closest free neighbours, up to `size` regions. */
function cluster(world: World, capitalId: number, size: number, taken: Set<number>): number[] {
  const ids = [capitalId]
  const capital = regionById(world, capitalId)
  while (ids.length < size) {
    let best: Region | null = null
    let bestGap = Infinity
    for (const id of ids) {
      for (const next of regionById(world, id).neighbors) {
        if (ids.includes(next) || taken.has(next)) continue
        const candidate = regionById(world, next)
        const gap = Math.hypot(candidate.x - capital.x, candidate.y - capital.y)
        if (gap < bestGap || (gap === bestGap && best !== null && candidate.id < best.id)) {
          best = candidate
          bestGap = gap
        }
      }
    }
    if (!best) break
    ids.push(best.id)
  }
  for (const id of ids) taken.add(id)
  return ids
}

function foundBot(
  world: World,
  name: string,
  regionIds: number[],
  wealth: number,
  soldiers: number,
  workers: number,
  training: number,
  realPeople = false,
): void {
  const nation = addNation(world, name, true, wealth + (realPeople ? regionIds.reduce((sum, id) => sum + economicStrengthOf(regionById(world, id)), 0) : 0), 1)
  // Garrisons and workforces differ from region to region rather than being copies.
  const vary = (base: number, key: string, id: number): number => Math.max(1, Math.round(base * (0.75 + 0.5 * hashRandom(world.seed, 0, `${key}:${id}`))))
  for (const id of regionIds) {
    const region = regionById(world, id)
    region.ownerId = nation.id
    if (!realPeople) {
      region.workers = vary(workers, "botw", id)
      region.soldiers = vary(soldiers, "bots", id)
    }
    region.training = vary(training, "bott", id)
    region.health = 80
    region.morale = 70
    fillPopMax(region)
  }
  nation.max_regions = regionIds.length
  nation.skill = skillForRegions(nation.max_regions)
  pushLog(world, {
    tick: world.tick,
    audience: "public",
    text: `${nation.name} holds ${regionIds.map((id) => regionById(world, id).name).join(", ")}.`,
  })
}

/** How many more players may found a nation. Each world allows as many players as it has homeland slots. */
export function homelandsOpen(world: World): number {
  const players = world.nations.filter((nation) => !nation.isBot).length
  return Math.max(0, playerStartsOf(world).length - players)
}

/**
 * Founds a player nation. With `regionId`, the player's chosen unclaimed region becomes the homeland;
 * without it, the first free suggested homeland is used.
 */
export function claimNation(
  world: World,
  name: string,
  regionId?: number,
): { ok: true; nation: Nation; region: Region } | { ok: false; message: string } {
  if (world.gameOver) return { ok: false, message: "The game has ended." }
  const cleaned = name.trim()
  if (cleaned.length < 3 || cleaned.length > 24) {
    return { ok: false, message: "Nation names must be 3 to 24 characters." }
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9 '-]*$/.test(cleaned)) {
    return { ok: false, message: "Nation names may use letters, numbers, spaces, apostrophes, and hyphens." }
  }
  if (world.nations.some((nation) => nation.name.toLowerCase() === cleaned.toLowerCase())) {
    return { ok: false, message: "That nation name is already taken." }
  }
  if (homelandsOpen(world) <= 0) return { ok: false, message: "Every homeland is already claimed." }
  let startId: number | undefined
  if (regionId !== undefined) {
    const chosen = Number.isInteger(regionId) ? findRegion(world, regionId) : undefined
    if (!chosen) return { ok: false, message: "Choose a region on the map for your homeland." }
    if (chosen.ownerId != null) {
      const owner = nationById(world, chosen.ownerId)?.name ?? "another nation"
      return { ok: false, message: `${chosen.name} is already held by ${owner}. Choose an unclaimed region.` }
    }
    startId = chosen.id
  } else {
    startId =
      playerStartsOf(world).find((id) => regionById(world, id).ownerId == null) ??
      world.regions.find((region) => region.ownerId == null)?.id
  }
  if (startId == null) return { ok: false, message: "There is no unclaimed land left." }
  const region = regionById(world, startId)
  // On the world map a homeland keeps its real people, and its real economy adds to the treasury.
  const real = world.mapKind === "world"
  const nation = addNation(world, cleaned, false, 120 + (real ? economicStrengthOf(region) : 0), 1)
  region.ownerId = nation.id
  if (!real) {
    region.workers = 40
    region.soldiers = 28
  }
  region.training = 45
  region.health = 84
  region.morale = 76
  region.condition = "clear"
  fillPopMax(region)
  nation.max_regions = 1
  nation.hero = newHero(region.id)
  nation.skill = skillForRegions(nation.max_regions)
  pushLog(world, {
    tick: world.tick,
    audience: "public",
    text: `${nation.name} claims ${region.name} (region ${region.id}).`,
  })
  return { ok: true, nation, region }
}

function addNation(world: World, name: string, isBot: boolean, wealth: number, skill: number): Nation {
  const nation: Nation = {
    id: uniqueId(world, slug(name)),
    name,
    // The first colour nobody wears: after a nation is removed, counting the nations would repeat one still in use.
    color: COLORS.find((color) => !world.nations.some((other) => other.color === color)) ?? COLORS[world.nations.length % COLORS.length]!,
    wealth,
    skill,
    isBot,
    alliances: [],
  }
  world.nations.push(nation)
  return nation
}

function uniqueId(world: World, base: string): string {
  const taken = (id: string): boolean => world.nations.some((nation) => nation.id === id) || (world.retiredIds?.includes(id) ?? false)
  if (!taken(base)) return base
  let n = 2
  while (taken(`${base}-${n}`)) n += 1
  return `${base}-${n}`
}

function slug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
  return base || "nation"
}

/** World map only: a region's real economy, one point per $500 billion of yearly GDP. Zero on a random map. */
function economicStrengthOf(region: Region): number {
  const spec = region.code ? WORLD_REGIONS.find((item) => item.code === region.code) : undefined
  return spec ? Math.round(spec.economicStrength) : 0
}

/** A region's population max starts at the people living there when the world begins. */
function fillPopMax(region: Region): void {
  region.popMax = Math.min(POP_MAX_CAP, Math.max(1, populationOf(region)))
}

/** Fills in fields added after a world was saved, so older saves keep working. Safe to call on any world. */
export function normalizeWorld(world: World): World {
  for (const region of world.regions) {
    // A save made while the world map's sea links also counted as land neighbours: only boats cross water.
    if (region.seaNeighbors?.length) region.neighbors = region.neighbors.filter((id) => !region.seaNeighbors!.includes(id))
    if (typeof region.defense !== "number") region.defense = 0
    // Older saves had no farmers: give each region a steady 1 to 5, the way a new world does.
    if (typeof region.farmers !== "number") region.farmers = 1 + Math.floor(hashRandom(world.seed, 0, `farmers:${region.id}`) * 5)
    if (typeof region.farmProgress !== "number") region.farmProgress = 0
    if (typeof region.popMax !== "number") fillPopMax(region)
  }
  if (!Array.isArray(world.allianceRequests)) world.allianceRequests = []
  // A nation with no region in an older save was destroyed long ago: do not announce it now.
  for (const nation of world.nations) {
    if (typeof nation.destroyed !== "boolean") nation.destroyed = !world.regions.some((region) => region.ownerId === nation.id)
  }
  // Boats came later: an older save simply has none.
  if (!Array.isArray(world.boats)) world.boats = []
  // Boats from before people counted towards the region they set out from: take the shore they lie off as home.
  for (const boat of world.boats) {
    if (!boat.origins) boat.origins = [{ regionId: boat.regionId, people: boat.workers + boat.soldiers + boat.farmers }]
  }
  if (typeof world.nextBoatId !== "number") world.nextBoatId = 1 + world.boats.reduce((most, boat) => Math.max(most, boat.id), 0)
  // Wars are declared now, and kept apart from bandits and riots. A save from the short time when a conquest started
  // a war or skirmish conflict turns each one between two nations into a declared war; anything else is dropped.
  if (!Array.isArray(world.wars)) world.wars = []
  const conflicts = world.conflicts as { id: string; kind: string; regionId: number; boatId?: number; intensity: number; attackerId?: unknown; defenderId?: unknown }[]
  for (const conflict of conflicts) {
    if (conflict.kind !== "war" && conflict.kind !== "skirmish") continue
    const a = conflict.attackerId
    const b = conflict.defenderId
    if (typeof a !== "string" || typeof b !== "string" || a === b) continue
    if (world.wars.some((war) => (war.a === a && war.b === b) || (war.a === b && war.b === a))) continue
    world.wars.push({ a, b, declaredBy: a, startedTick: world.tick })
  }
  world.conflicts = conflicts
    .filter((conflict) => conflict.kind === "riot" || conflict.kind === "bandits")
    .map((conflict) => ({
      id: conflict.id,
      kind: conflict.kind as Conflict["kind"],
      regionId: conflict.regionId,
      ...(typeof conflict.boatId === "number" ? { boatId: conflict.boatId } : {}),
      intensity: Math.min(CONFLICT_INTENSITY_MAX, conflict.intensity),
    }))
  // Alliance talks became declare orders.
  for (const order of world.orders) {
    if ((order.type as string) === "alliance") {
      order.type = "declare"
      order.stance = "alliance"
    }
  }
  if (world.mapKind !== "world") world.mapKind = "random"
  // A vassal's victor must exist, and cannot itself be a vassal: otherwise the nation is its own master.
  for (const nation of world.nations) {
    if (nation.vassalOf === undefined) {
      delete nation.revolt
      continue
    }
    const lord = world.nations.find((item) => item.id === nation.vassalOf)
    if (!lord || lord.id === nation.id || lord.vassalOf !== undefined) {
      delete nation.vassalOf
      delete nation.revolt
    }
  }
  normalizeHeroes(world)
  for (const request of world.allianceRequests) {
    if (typeof request.lengthTicks !== "number") request.lengthTicks = BOT_ALLIANCE_TICKS
  }
  // Older saves gave each alliance a strength and no end; it is now on or off, and ends at a set tick.
  for (const nation of world.nations) {
    const ends = new Map<string, number>()
    for (const item of nation.alliances as { nationId: string; endsTick?: number }[]) {
      if (ends.has(item.nationId)) continue
      ends.set(item.nationId, typeof item.endsTick === "number" && Number.isFinite(item.endsTick) ? item.endsTick : world.tick + BOT_ALLIANCE_TICKS)
    }
    nation.alliances = [...ends].map(([nationId, endsTick]) => ({ nationId, endsTick }))
  }
  return world
}

export function regionById(world: World, id: number): Region {
  const region = world.regions.find((item) => item.id === id)
  if (!region) throw new Error(`Unknown region ${id}`)
  return region
}

export function findRegion(world: World, id: number): Region | undefined {
  return world.regions.find((item) => item.id === id)
}

export function nationById(world: World, id: string): Nation | undefined {
  return world.nations.find((nation) => nation.id === id)
}

export function pushLog(
  world: World,
  entry: { tick: number; audience: "public" | string; text: string; narration?: string; numbers?: Record<string, number> },
): void {
  world.log.push({ id: world.nextId++, ...entry })
  if (world.log.length > 400) world.log.splice(0, world.log.length - 400)
}
