import type { Nation, Region, Terrain, World } from "./types.js"
import { PLAYER_STARTS } from "./types.js"

const NAMES = [
  "Ashfall",
  "Highwatch",
  "Pinebarrow",
  "Greenmere",
  "Saltreach",
  "Redridge",
  "Wheatfold",
  "Midvale",
  "Kingsrest",
  "Harborlight",
  "Oakfen",
  "Sunfield",
  "Crossroads",
  "Drymarch",
  "Amberwaste",
  "Tidehome",
  "Briarwood",
  "Stonepass",
  "Cinderpeak",
  "Lastgate",
]

const TERRAINS: Terrain[] = [
  "mountains",
  "hills",
  "forest",
  "forest",
  "coast",
  "hills",
  "plains",
  "plains",
  "plains",
  "coast",
  "forest",
  "plains",
  "plains",
  "desert",
  "desert",
  "coast",
  "forest",
  "hills",
  "mountains",
  "mountains",
]

const COLORS = ["#8c3a32", "#1f6f5b", "#2d4a8a", "#a15c07", "#6d3b66", "#3e6b2e", "#8a3e5b", "#3d6d8a"]

const FARM_BASE: Record<Terrain, number> = {
  plains: 0.85,
  coast: 0.55,
  forest: 0.45,
  hills: 0.35,
  desert: 0.15,
  mountains: 0.1,
}

export interface WorldOptions {
  seed?: number
  randomEvents?: boolean
  botsEnabled?: boolean
}

export function createWorld(options: WorldOptions = {}): World {
  const world: World = {
    seed: options.seed ?? 260329,
    tick: 0,
    nextId: 1,
    randomEvents: options.randomEvents ?? true,
    botsEnabled: options.botsEnabled ?? true,
    regions: [],
    nations: [],
    orders: [],
    conflicts: [],
    log: [],
  }
  world.regions = buildRegions()
  foundBot(world, "Ashen Compact", [0, 1, 5], 90, 22, 30, 38)
  foundBot(world, "River League", [4, 9, 8], 110, 18, 34, 34)
  return world
}

function buildRegions(): Region[] {
  return NAMES.map((name, id) => {
    const terrain = TERRAINS[id]!
    const col = id % 5
    const row = Math.floor(id / 5)
    const neighbors: number[] = []
    if (col > 0) neighbors.push(id - 1)
    if (col < 4) neighbors.push(id + 1)
    if (row > 0) neighbors.push(id - 5)
    if (row < 3) neighbors.push(id + 5)
    let temperature = [8, 14, 20, 26][row] ?? 16
    if (terrain === "mountains") temperature -= 6
    if (terrain === "desert") temperature += 6
    if (terrain === "coast") temperature += 1
    const farmability = clampFarm(FARM_BASE[terrain] + (id % 3) * 0.03)
    return {
      id,
      name,
      x: 100 + col * 150,
      y: 90 + row * 120,
      terrain,
      farmability,
      temperature,
      condition: "clear",
      resources: {
        food: Math.round(farmability * 40),
        timber: terrain === "forest" ? 75 : terrain === "plains" ? 28 : 12,
        ore: terrain === "mountains" ? 82 : terrain === "hills" ? 48 : 6,
        stone: terrain === "mountains" ? 74 : terrain === "hills" ? 44 : terrain === "desert" ? 30 : 14,
      },
      workers: 6,
      soldiers: 8,
      training: 10,
      health: 70,
      morale: 60,
      ownerId: null,
      neighbors,
    }
  })
}

function foundBot(
  world: World,
  name: string,
  regionIds: number[],
  wealth: number,
  soldiers: number,
  workers: number,
  training: number,
): void {
  const nation = addNation(world, name, true, wealth, 1)
  for (const id of regionIds) {
    const region = regionById(world, id)
    region.ownerId = nation.id
    region.workers = workers
    region.soldiers = soldiers
    region.training = training
    region.health = 80
    region.morale = 70
  }
  pushLog(world, {
    tick: world.tick,
    audience: "public",
    text: `${nation.name} holds ${regionIds.map((id) => regionById(world, id).name).join(", ")}.`,
  })
}

export function claimNation(world: World, name: string): { ok: true; nation: Nation; region: Region } | { ok: false; message: string } {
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
  const startId = PLAYER_STARTS.find((id) => regionById(world, id).ownerId == null)
  if (startId == null) return { ok: false, message: "Every homeland is already claimed." }
  const nation = addNation(world, cleaned, false, 120, 1)
  const region = regionById(world, startId)
  region.ownerId = nation.id
  region.workers = 40
  region.soldiers = 28
  region.training = 45
  region.health = 84
  region.morale = 76
  region.condition = "clear"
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
    color: COLORS[world.nations.length % COLORS.length]!,
    wealth,
    skill,
    isBot,
    alliances: [],
  }
  world.nations.push(nation)
  return nation
}

function uniqueId(world: World, base: string): string {
  if (!world.nations.some((nation) => nation.id === base)) return base
  let n = 2
  while (world.nations.some((nation) => nation.id === `${base}-${n}`)) n += 1
  return `${base}-${n}`
}

function slug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
  return base || "nation"
}

function clampFarm(n: number): number {
  return Math.max(0.05, Math.min(0.95, Math.round(n * 1000) / 1000))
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
