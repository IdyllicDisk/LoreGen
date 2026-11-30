import { ceilDiv, clamp } from "./rng.js"
import type { Region, Terrain, WeatherCondition } from "./types.js"
import { SLOT_CAP } from "./types.js"

const TERRAIN_COST: Record<Terrain, number> = {
  plains: 1,
  coast: 1,
  forest: 2,
  hills: 2,
  desert: 2,
  mountains: 3,
}

/** Defender multiplier as a rational, so battle math stays in integers. */
const TERRAIN_DEFENSE: Record<Terrain, { num: number; den: number }> = {
  plains: { num: 1, den: 1 },
  coast: { num: 1, den: 1 },
  desert: { num: 21, den: 20 },
  forest: { num: 6, den: 5 },
  hills: { num: 27, den: 20 },
  mountains: { num: 8, den: 5 },
}

export const EXTRACT_PRICE: Record<"timber" | "ore" | "stone", number> = {
  timber: 2,
  ore: 3,
  stone: 2,
}

export function slotLimit(skill: number): number {
  const rating = Number.isFinite(skill) ? Math.max(0, Math.floor(skill)) : 0
  return Math.min(SLOT_CAP, 1 + rating)
}

export function terrainCost(terrain: Terrain): number {
  return TERRAIN_COST[terrain]
}

export function temperatureSuit(temperature: number): number {
  if (temperature < 0) return 0.2
  if (temperature < 8) return 0.55
  if (temperature <= 26) return 1
  if (temperature <= 34) return 0.65
  return 0.35
}

/** 1–100. Higher means a faster, richer develop. */
export function farmQuality(farmability: number, temperature: number): number {
  return clamp(Math.round(temperatureSuit(temperature) * farmability * 100), 1, 100)
}

/** Duration in ticks. quality is 1–100. More workers and better land finish sooner. */
export function developDurationTicks(workers: number, quality: number): number {
  const q = clamp(Math.round(quality), 15, 100)
  const w = Math.max(1, Math.floor(workers))
  return Math.max(2, ceilDiv(800, w * q))
}

export function farmYieldAmount(
  workers: number,
  farmability: number,
  temperature: number,
  unrest: number,
): number {
  const suit = temperatureSuit(temperature)
  const calm = Math.max(0, 100 - unrest) / 100
  return Math.floor(workers * farmability * suit * calm * 4)
}

export function extractYieldAmount(workers: number, richness: number, unrest: number): number {
  const calm = Math.max(0, 100 - unrest) / 100
  return Math.floor(workers * (richness / 100) * 3 * calm)
}

export function weatherPacePercent(condition: WeatherCondition): number {
  if (condition === "storm" || condition === "snow") return 140
  if (condition === "rain" || condition === "heat") return 115
  return 100
}

/**
 * Ticks to cross a path. `cost` is the sum of terrain costs of regions entered.
 * Soldier pace is 60 + training (60–160). Workers use 75.
 */
export function travelDuration(
  cost: number,
  training: number,
  condition: WeatherCondition,
  unit: "workers" | "soldiers",
): number {
  const pace = unit === "soldiers" ? 60 + clamp(Math.round(training), 0, 100) : 75
  const scaled = Math.max(0, Math.round(cost)) * weatherPacePercent(condition)
  return Math.max(1, ceilDiv(scaled, pace))
}

/**
 * Shortest path through regions you own.
 * When `allowForeignTarget` is set, the destination may belong to someone else,
 * but every region before it must be yours.
 * Cost is the terrain cost of each region entered (the start is free).
 */
export function movementCost(
  regions: Region[],
  fromId: number,
  toId: number,
  ownerId: string,
  allowForeignTarget: boolean,
): number | null {
  if (fromId === toId) return null
  const byId = new Map(regions.map((region) => [region.id, region]))
  const from = byId.get(fromId)
  const to = byId.get(toId)
  if (!from || !to) return null
  if (from.ownerId !== ownerId) return null
  if (!allowForeignTarget && to.ownerId !== ownerId) return null

  const canEnter = (id: number): boolean => {
    if (id === fromId) return true
    const node = byId.get(id)
    if (!node) return false
    if (node.ownerId === ownerId) return true
    return allowForeignTarget && id === toId
  }

  const dist = new Map<number, number>([[fromId, 0]])
  const used = new Set<number>()
  while (used.size < dist.size + regions.length) {
    let best: number | null = null
    let bestD = Infinity
    for (const [id, d] of dist) {
      if (!used.has(id) && d < bestD) {
        best = id
        bestD = d
      }
    }
    if (best == null) return null
    if (best === toId) return bestD
    used.add(best)
    const node = byId.get(best)
    if (!node) continue
    for (const next of node.neighbors) {
      if (!canEnter(next)) continue
      const step = terrainCost(byId.get(next)!.terrain)
      const nd = bestD + step
      if (nd < (dist.get(next) ?? Infinity)) dist.set(next, nd)
    }
  }
  return dist.get(toId) ?? null
}

/** Unscaled strength. Terrain and weather are applied in battleOutcome. */
export function powerMilli(count: number, training: number, health: number, morale: number): number {
  if (count <= 0) return 0
  const train = clamp(Math.round(training), 0, 100)
  const hp = clamp(Math.round(health), 0, 100)
  const spirit = clamp(Math.round(morale), 0, 100)
  return count * (50 + train) * hp * (40 + spirit)
}

export interface BattleCalc {
  success: boolean
  attackerPower: number
  defenderPower: number
  attackerLosses: number
  defenderLosses: number
  survivors: number
}

export function battleOutcome(input: {
  attackers: number
  attackerTraining: number
  attackerHealth: number
  attackerMorale: number
  defenders: number
  defenderTraining: number
  defenderHealth: number
  defenderMorale: number
  terrain: Terrain
  weather: WeatherCondition
}): BattleCalc {
  const attackers = Math.max(0, Math.floor(input.attackers))
  const defenders = Math.max(0, Math.floor(input.defenders))
  let att = powerMilli(attackers, input.attackerTraining, input.attackerHealth, input.attackerMorale)
  const defBase = powerMilli(defenders, input.defenderTraining, input.defenderHealth, input.defenderMorale)
  const defense = TERRAIN_DEFENSE[input.terrain]
  let def = defBase * defense.num
  att *= defense.den
  if (input.weather === "storm" || input.weather === "snow") att = Math.floor((att * 85) / 100)

  const success = attackers > 0 && att > def
  if (success) {
    const raw = def === 0 || att === 0 ? 0 : Math.floor((attackers * def * 55) / (att * 100))
    const cap = Math.floor((attackers * 85) / 100)
    const attackerLosses = Math.min(attackers, raw, cap)
    return {
      success: true,
      attackerPower: att,
      defenderPower: def,
      attackerLosses,
      defenderLosses: defenders,
      survivors: attackers - attackerLosses,
    }
  }

  const denom = att + def
  const attackerLosses =
    attackers === 0 ? 0 : Math.min(attackers, Math.max(1, Math.floor((attackers * 50) / 100)))
  const defenderLosses =
    defenders === 0 || denom === 0 ? 0 : Math.min(defenders, Math.floor((defenders * att) / denom / 2))
  return {
    success: false,
    attackerPower: att,
    defenderPower: def,
    attackerLosses,
    defenderLosses,
    survivors: attackers - attackerLosses,
  }
}

export function allianceStrengthValue(
  selfWealth: number,
  otherWealth: number,
  selfSize: number,
  otherSize: number,
  existing: number,
): number {
  const wealthFactor = selfWealth / (selfWealth + otherWealth + 1)
  const relative = selfSize / Math.max(1, otherSize)
  const raw = Math.round(15 + wealthFactor * 40 + Math.min(relative, 2) * 10 + existing * 0.25)
  return clamp(raw, 1, 100)
}

export function unrestOn(intensity: number): number {
  return clamp(Math.round(intensity), 0, 100)
}

/** Share of a region's workers added per tick at full health and morale, before crowding slows it. */
export const WORKER_GROWTH_RATE = 0.01

/** Most workers a region can feed: fertile land and stored food raise it. */
export function workerCapacity(farmability: number, food: number): number {
  return Math.max(8, Math.round(8 + farmability * 50 + Math.max(0, food) / 5))
}

/**
 * Workers born this tick. Slows as the region fills, stops at capacity, and needs healthy, content people.
 * `roll` (0..1) settles the fractional part so small regions still grow now and then.
 */
export function workerGrowth(workers: number, capacity: number, morale: number, health: number, roll: number): number {
  if (workers >= capacity) return 0
  const quality = (clamp(morale, 0, 100) / 100) * (clamp(health, 0, 100) / 100)
  const room = (capacity - workers) / capacity
  const expected = Math.max(workers, 4) * WORKER_GROWTH_RATE * quality * room
  const whole = Math.floor(expected)
  const born = whole + (roll < expected - whole ? 1 : 0)
  return Math.min(born, capacity - workers)
}
