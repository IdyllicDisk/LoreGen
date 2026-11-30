import { ceilDiv, clamp } from "./rng.js"
import type { Material, Region, Terrain, WeatherCondition } from "./types.js"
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

/** Skill earned by the most regions a nation has ever held. */
export function skillForRegions(maxRegions: number): number {
  return maxRegions >= 14 ? 4 : maxRegions >= 10 ? 3 : maxRegions >= 6 ? 2 : maxRegions >= 2 ? 1 : 0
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
  /** The defending region's fortification, 0 to 100. Each point adds 1% to defender strength. */
  defense?: number
}): BattleCalc {
  const attackers = Math.max(0, Math.floor(input.attackers))
  const defenders = Math.max(0, Math.floor(input.defenders))
  let att = powerMilli(attackers, input.attackerTraining, input.attackerHealth, input.attackerMorale)
  const defBase = powerMilli(defenders, input.defenderTraining, input.defenderHealth, input.defenderMorale)
  const defense = TERRAIN_DEFENSE[input.terrain]
  const fort = clamp(Math.round(input.defense ?? 0), 0, DEFENSE_CAP)
  let def = Math.floor((defBase * defense.num * (100 + fort)) / 100)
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

/** Strength an accepted proposal adds at least, when the two nations are already allied. */
export const ALLIANCE_ACCEPT_BONUS = 5
/** Strength lost when a proposal is declined and the two nations are already allied. At zero the alliance ends. */
export const ALLIANCE_DECLINE_PENALTY = 10
/** Ticks a proposal waits for an answer before it lapses. */
export const ALLIANCE_REQUEST_TTL_TICKS = 12
/** After a proposal is declined or lapses, the same nation cannot propose to the same target for this many ticks. */
export const ALLIANCE_COOLDOWN_TICKS = 40

/** Strength once a proposal is accepted: the usual formula, but never less than a small step above what already existed. */
export function strengthAfterAccept(formula: number, existing: number): number {
  if (existing <= 0) return formula
  return clamp(Math.max(formula, existing + ALLIANCE_ACCEPT_BONUS), 1, 100)
}

/** Strength once a proposal is declined. Zero means the alliance is over. */
export function strengthAfterDecline(existing: number): number {
  return Math.max(0, existing - ALLIANCE_DECLINE_PENALTY)
}

export function unrestOn(intensity: number): number {
  return clamp(Math.round(intensity), 0, 100)
}

/** Share of a region's workers added per tick at full health and morale, before crowding slows it. */
export const WORKER_GROWTH_RATE = 0.01

/**
 * Workers born this tick in a region holding `population` people (workers plus soldiers) out of `popMax`.
 * Slows as the region fills, stops at the maximum, and needs healthy, content people.
 * `roll` (0..1) settles the fractional part so small regions still grow now and then.
 */
export function workerGrowth(population: number, popMax: number, morale: number, health: number, roll: number): number {
  if (population >= popMax) return 0
  const quality = (clamp(morale, 0, 100) / 100) * (clamp(health, 0, 100) / 100)
  const room = (popMax - population) / popMax
  const expected = Math.max(population, 4) * WORKER_GROWTH_RATE * quality * room
  const whole = Math.floor(expected)
  const born = whole + (roll < expected - whole ? 1 : 0)
  return Math.min(born, popMax - population)
}

/** Morale a region loses each tick while it has no food. */
export const STARVATION_MORALE_LOSS = 1

/** Food each newborn worker costs. */
export const FOOD_PER_BIRTH = 1

/** One person in this many eats one food each tick, so upkeep is 5% of a region's people, rounded down. */
export const FOOD_UPKEEP_DIVISOR = 20

/** Food a region's people eat each tick: 5% of them, rounded down (48 people eat 2; under 20 eat nothing). */
export function foodUpkeep(population: number): number {
  return Math.floor(Math.max(0, population) / FOOD_UPKEEP_DIVISOR)
}

export const TRAINING_CAP = 100
export const DEFENSE_CAP = 100
export const POP_MAX_CAP = 100
/** Training level of freshly enlisted soldiers. */
export const RECRUIT_TRAINING = 10
/** Ticks a mine order takes, however many workers are assigned. */
export const MINE_TICKS = 4
/** What one unit costs in a trade: 10 wealth buys 1 worker, soldier, food, timber, ore or stone. */
export const TRADE_WEALTH_PER_UNIT = 10
/** Ticks a trade takes to arrive, however much is bought. */
export const TRADE_TICKS = 3

/** Material produced per assigned worker by one mine order, by terrain. */
export const MINE_RATE: Record<Material, Record<Terrain, number>> = {
  timber: { forest: 1.9, plains: 0.7, hills: 0.3, mountains: 0.3, coast: 0.3, desert: 0.3 },
  ore: { mountains: 2, hills: 1.2, plains: 0.15, forest: 0.15, coast: 0.15, desert: 0.15 },
  stone: { mountains: 1.85, hills: 1.1, desert: 0.75, plains: 0.35, forest: 0.35, coast: 0.35 },
}

export function mineYieldAmount(workers: number, terrain: Terrain, material: Material, unrest: number): number {
  const calm = Math.max(0, 100 - unrest) / 100
  return Math.floor(Math.max(0, Math.floor(workers)) * MINE_RATE[material][terrain] * calm)
}

/** Ticks for train, expand and bolster: two worker-ticks per unit of material, never under 2. More workers finish sooner. */
export function workDurationTicks(amount: number, workers: number): number {
  return Math.max(2, ceilDiv(Math.max(1, Math.floor(amount)) * 2, Math.max(1, Math.floor(workers))))
}

/** Ticks to turn workers into soldiers: one tick per five recruits, never under 2. */
export function enlistDurationTicks(count: number): number {
  return Math.max(2, ceilDiv(Math.max(1, Math.floor(count)), 5))
}

/** Recruits join at basic training, so they pull a region's average down. */
export function trainingAfterEnlist(soldiers: number, training: number, recruits: number): number {
  const total = soldiers + recruits
  if (total <= 0) return training
  return Math.round((soldiers * training + recruits * RECRUIT_TRAINING) / total)
}
