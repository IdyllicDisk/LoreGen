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

/** Every nation starts here, which means two action slots. */
export const BASE_SKILL = 1

/** The most regions a nation must have held to reach skill 2, 3, 4 and 5 in turn. Skill 5 is the highest, and each level adds an action slot. */
export const SKILL_REGIONS: readonly number[] = [3, 6, 10, 15]

/** Skill earned by the most regions a nation has ever held: the base skill below the first threshold, 5 at the last. */
export function skillForRegions(maxRegions: number): number {
  let skill = BASE_SKILL
  for (let level = 0; level < SKILL_REGIONS.length; level++) if (maxRegions >= SKILL_REGIONS[level]!) skill = BASE_SKILL + level + 1
  return skill
}

export function terrainCost(terrain: Terrain): number {
  return TERRAIN_COST[terrain]
}

/** A path this long on the map (the distance between two region centres) counts as one standard step. Typical paths run 125 to 360. */
export const PATH_LENGTH_UNIT = 200

/** How long the path between two regions is, as drawn on the map. */
export function pathLength(a: { x: number; y: number; wrapWidth?: number }, b: { x: number; y: number; wrapWidth?: number }): number {
  let dx = Math.abs(a.x - b.x)
  // On the world map a route may cross the date line, the short way round.
  const wrap = a.wrapWidth ?? b.wrapWidth
  if (wrap) dx = Math.min(dx, wrap - dx)
  return Math.hypot(dx, a.y - b.y)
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
 * Ticks to cross a route. `cost` is what movementCost returns: each step's terrain cost, scaled by how long its path is.
 * Soldier pace is 60 + training (60–160). Workers use 75.
 */
export function travelDuration(
  cost: number,
  training: number,
  condition: WeatherCondition,
  unit: "workers" | "soldiers",
  /** A share of the time the journey takes, applied before the ticks are rounded up. */
  share: { num: number; den: number } = { num: 1, den: 1 },
): number {
  const pace = unit === "soldiers" ? 60 + clamp(Math.round(training), 0, 100) : 75
  // Cost is worked in hundredths so that the sum stays exact.
  const scaled = Math.max(0, Math.round(cost * 100)) * weatherPacePercent(condition)
  return Math.max(1, ceilDiv(scaled * share.num, pace * 100 * share.den))
}

/** A share of a number of ticks, rounded up and never under 1. */
export function shortenedTicks(ticks: number, num: number, den: number): number {
  return Math.max(1, ceilDiv(ticks * num, den))
}

/** What one step of a march costs: the terrain cost of the region entered, scaled by the length of the path to it. */
export function movementStep(from: Region, to: Region): number {
  return (terrainCost(to.terrain) * pathLength(from, to)) / PATH_LENGTH_UNIT
}

/**
 * Shortest path through regions you own (and those of the nations in `vassalIds`, which you command), and through those of the
 * nations in `alliedIds`, which are friendly ground too.
 * Unclaimed and hostile regions are never crossed. Without `allowForeignTarget` the destination must be friendly;
 * with it, the destination may belong to anyone, but every region before it must be friendly.
 * Each step costs the terrain cost of the region entered, scaled by the length of the path taken to it
 * (a path of PATH_LENGTH_UNIT costs exactly the terrain cost). The start is free. The total is rounded to hundredths.
 */
export function movementCost(
  regions: Region[],
  fromId: number,
  toId: number,
  ownerId: string,
  allowForeignTarget: boolean,
  alliedIds: ReadonlySet<string> = new Set(),
  vassalIds: ReadonlySet<string> = new Set(),
): number | null {
  if (fromId === toId) return null
  const byId = new Map(regions.map((region) => [region.id, region]))
  const from = byId.get(fromId)
  const to = byId.get(toId)
  if (!from || !to) return null
  // A vassal's land is commanded like one's own: soldiers may set out from it and cross it.
  const commanded = (region: Region): boolean => region.ownerId === ownerId || (region.ownerId !== null && vassalIds.has(region.ownerId))
  if (!commanded(from)) return null
  const friendly = (region: Region): boolean => commanded(region) || (region.ownerId !== null && alliedIds.has(region.ownerId))
  if (!allowForeignTarget && !friendly(to)) return null

  const canEnter = (id: number): boolean => {
    if (id === fromId) return true
    const node = byId.get(id)
    if (!node) return false
    if (friendly(node)) return true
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
    if (best === toId) return Math.round(bestD * 100) / 100
    used.add(best)
    const node = byId.get(best)
    if (!node) continue
    for (const next of node.neighbors) {
      if (!canEnter(next)) continue
      const step = movementStep(node, byId.get(next)!)
      const nd = bestD + step
      if (nd < (dist.get(next) ?? Infinity)) dist.set(next, nd)
    }
  }
  return dist.get(toId) ?? null
}

/** Assembling a boat takes this many ticks before it floats. */
export const ASSEMBLE_TICKS = 2
/** Putting a boat's people and goods ashore takes this many ticks. */
export const LAND_TICKS = 2
/** A boat covers this much path length (the map's own distance units) in a tick: twice as far as it once did, so voyages take half the time. */
export const SAIL_LENGTH_PER_TICK = 200
/** The fewest ticks any voyage takes. */
export const SAIL_MIN_TICKS = 1

/**
 * How far it is by the map's paths from one region to another, whoever owns the land between: the shortest total of path
 * lengths (see pathLength) through neighbouring regions. Null when there is no route.
 */
export function seaPathLength(regions: Region[], fromId: number, toId: number): number | null {
  return seaRoute(regions, fromId, toId)?.length ?? null
}

/**
 * The shortest route (see seaPathLength) as the regions passed through, from the start to the destination, both included,
 * with its length. Null when there is no route. The same inputs always give the same route. Sea links count as routes here.
 */
export function seaRoute(regions: Region[], fromId: number, toId: number): { length: number; route: number[] } | null {
  if (fromId === toId) return { length: 0, route: [fromId] }
  const byId = new Map(regions.map((region) => [region.id, region]))
  if (!byId.has(fromId) || !byId.has(toId)) return null
  const dist = new Map<number, number>([[fromId, 0]])
  const before = new Map<number, number>()
  const done = new Set<number>()
  for (;;) {
    let best: number | null = null
    let bestD = Infinity
    for (const [id, d] of dist) {
      if (!done.has(id) && d < bestD) {
        best = id
        bestD = d
      }
    }
    if (best === null) return null
    if (best === toId) {
      const route = [toId]
      while (route[0] !== fromId) route.unshift(before.get(route[0]!)!)
      return { length: bestD, route }
    }
    done.add(best)
    const node = byId.get(best)!
    // Boats follow the map's paths and also the sea links no path runs along (a random map's island).
    for (const next of new Set([...node.neighbors, ...(node.seaNeighbors ?? [])])) {
      const other = byId.get(next)
      if (!other) continue
      const nd = bestD + pathLength(node, other)
      if (nd < (dist.get(next) ?? Infinity)) {
        dist.set(next, nd)
        before.set(next, best)
      }
    }
  }
}

/** Ticks a voyage over `length` of path takes. */
export function sailDuration(length: number): number {
  return Math.max(SAIL_MIN_TICKS, Math.ceil(Math.max(0, length) / SAIL_LENGTH_PER_TICK))
}

/**
 * Unscaled strength. Terrain and weather are applied in battleOutcome. Only a lack of soldiers can make it 0:
 * health counts as at least 1, and the training and morale factors (50 + training, 40 + morale) never drop below 1.
 */
export function powerMilli(count: number, training: number, health: number, morale: number): number {
  if (count <= 0) return 0
  const train = clamp(Math.round(training), 0, 100)
  const hp = clamp(Math.round(health), 1, 100)
  const spirit = clamp(Math.round(morale), 0, 100)
  return count * (50 + train) * hp * (40 + spirit)
}

/** The power every hero starts with. */
export const HERO_START_POWER = 1
/** Each point of a hero's power counts in battle as this many soldiers of its side, with its side's training, health and morale. */
export const HERO_SOLDIERS_PER_POWER = 5
/** The chance that a hero loses 1 power when an attack it is on fails. */
export const HERO_WOUND_CHANCE = 0.5
/** A hero covers ground like a soldier of this training. */
export const HERO_TRAVEL_TRAINING = 50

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
  /** The power of the hero on each side, or 0 (the default) with none. A hero adds strength but is never one of the losses. */
  attackerHero?: number
  defenderHero?: number
}): BattleCalc {
  const attackers = Math.max(0, Math.floor(input.attackers))
  const defenders = Math.max(0, Math.floor(input.defenders))
  const attHero = Math.max(0, input.attackerHero ?? 0) * HERO_SOLDIERS_PER_POWER
  const defHero = Math.max(0, input.defenderHero ?? 0) * HERO_SOLDIERS_PER_POWER
  // A region without soldiers keeps the training of those it last had: a hero fighting alone is at least as good as a recruit.
  const drilled = (soldiers: number, hero: number, training: number): number => (soldiers === 0 && hero > 0 ? Math.max(RECRUIT_TRAINING, training) : training)
  let att = powerMilli(attackers + attHero, drilled(attackers, attHero, input.attackerTraining), input.attackerHealth, input.attackerMorale)
  const defBase = powerMilli(defenders + defHero, drilled(defenders, defHero, input.defenderTraining), input.defenderHealth, input.defenderMorale)
  const defense = TERRAIN_DEFENSE[input.terrain]
  const fort = clamp(Math.round(input.defense ?? 0), 0, DEFENSE_CAP)
  let def = Math.floor((defBase * defense.num * (100 + fort)) / 100)
  att *= defense.den
  if (input.weather === "storm" || input.weather === "snow") att = Math.floor((att * 85) / 100)

  const success = attackers + attHero > 0 && att > def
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

/** The shortest and longest alliance a player may propose, in ticks. */
export const ALLIANCE_MIN_TICKS = 1
export const ALLIANCE_MAX_TICKS = 1000
/** Bots always propose alliances of this length. */
export const BOT_ALLIANCE_TICKS = 100
/** Ticks a proposal waits for an answer before it lapses. */
export const ALLIANCE_REQUEST_TTL_TICKS = 12
/** After a proposal is declined or lapses, the same nation cannot propose to the same target for this many ticks. */
export const ALLIANCE_COOLDOWN_TICKS = 40

/** Idle workers and farmers a region needs together before bandits or a riot can appear in it. */
export const UNREST_MIN_PEOPLE = 20

/** Bandits only appear where a region has this many soldiers or fewer. */
export const BANDIT_MAX_SOLDIERS = 5

/** Chance per tick that bandits appear: 6% with no soldiers, one point less for each soldier, none above BANDIT_MAX_SOLDIERS. */
export function banditChance(soldiers: number): number {
  const count = Math.max(0, Math.floor(soldiers))
  return count > BANDIT_MAX_SOLDIERS ? 0 : (BANDIT_MAX_SOLDIERS + 1 - count) / 100
}

/** Bandits steal between 1 and this many of one resource each tick. */
export const BANDIT_STEAL_MAX = 5

/** A riot can start in a region whose morale is below this. */
export const RIOT_MORALE_BELOW = 28

/** Health a riot costs its region each tick: a whole number from 1 to this. */
export const RIOT_HEALTH_LOSS_MAX = 3

/** Chance per tick that a riot kills one soldier in its region, and the morale that death costs. */
export const RIOT_SOLDIER_KILL_CHANCE = 0.1
export const SOLDIER_DEATH_MORALE_LOSS = 2

/** Bandits and riots never grow past this intensity. */
export const CONFLICT_INTENSITY_MAX = 100

export function unrestOn(intensity: number): number {
  return clamp(Math.round(intensity), 0, 100)
}

/** Share of a region's workers added per tick at full health and morale, before crowding slows it. */
export const WORKER_GROWTH_RATE = 0.01

/** Food at which growth runs at the base rate. Growth is proportional to the food in store: 40 food grows twice as fast as 20. */
export const FOOD_GROWTH_REFERENCE = 20

/** Food a region with at least one farmer makes at each harvest, however many farmers it has. */
export const FARMER_HARVEST_FOOD = 20

/** Farmability (on the 0-1 scale) each harvest wears from the land: 2 points on the 0-100 index. */
export const FARMER_HARVEST_FARMABILITY = 0.02

/** Declaring war on an ally costs every region of the declaring nation this much morale. War on anyone else costs none. */
export const WAR_MORALE_PENALTY = 10
/** A declare order (war, peace or alliance) takes this many ticks, as alliance talks always have. */
export const DECLARE_TICKS = 4

/** Quell: soldiers sent against bandits and riots cut their intensity by 8 to 28, and it costs the region or boat 1 to 4 morale. */
export const QUELL_INTENSITY_MIN = 8
export const QUELL_INTENSITY_MAX = 28
export const QUELL_MORALE_MIN = 1
export const QUELL_MORALE_MAX = 4

/** The chance a quell succeeds: 10% for each soldier sent, so 10 or more always succeed. Failure costs the same morale and cuts nothing. */
export const QUELL_SURE_SOLDIERS = 10
export function quellSuccessChance(soldiers: number): number {
  return Math.min(1, Math.max(0, Math.floor(soldiers)) / QUELL_SURE_SOLDIERS)
}

/** Ticks a quell takes: one per five soldiers, never under 2 (the pace of enlisting). */
export function quellDurationTicks(count: number): number {
  return Math.max(2, ceilDiv(Math.max(1, Math.floor(count)), 5))
}

/** Fewest ticks between harvests. */
export const HARVEST_MIN_TICKS = 2

/** Farmers at which a region already harvests as often as it ever will; more farmers add people but no speed. */
export const FASTEST_HARVEST_FARMERS = 50

/**
 * Ticks between a region's harvests: 22 ticks less 2 for every 5 farmers (5 farmers harvest every 20 ticks, 10 every 18),
 * rounded up, never under HARVEST_MIN_TICKS. Null with no farmers.
 */
export function harvestInterval(farmers: number): number | null {
  const count = Math.floor(farmers)
  if (!(count >= 1)) return null
  return Math.max(HARVEST_MIN_TICKS, ceilDiv(110 - 2 * count, 5))
}

/** Every this many ticks every region regains FARMABILITY_REGROWTH, whatever the weather. */
export const FARMABILITY_REGROW_TICKS = 10
/** Farmability (on the 0-1 scale) regained at each regrowth: 1 point on the 0-100 index. */
export const FARMABILITY_REGROWTH = 0.01

/** A develop order for farming wears the land by this share of its yield, counted in points on the 0-100 index. */
export const DEVELOP_FARMABILITY_WEAR = 0.1

/** Farmability after `loss` points of the 0-100 index are taken away, never below zero. */
export function wornFarmability(farmability: number, lossPoints: number): number {
  return Math.max(0, Math.round((farmability - lossPoints / 100) * 1e6) / 1e6)
}

/** Rain adds this much farmability (5 points on the 0-100 index) to a region each tick it falls, up to full. */
export const RAIN_FARMABILITY_GAIN = 0.05

/** A storm strips this much farmability (5 points on the 0-100 index) from a region each tick it rages, down to zero. */
export const STORM_FARMABILITY_LOSS = 5

/** Chance each tick of a storm, in any region that is not at snow temperatures. */
export const STORM_CHANCE = 0.06
/** Chance each tick of rain: 14%, but only 7% in a hot region. */
export const RAIN_CHANCE = 0.14
export const HOT_RAIN_CHANCE = 0.07
/** At or above this many degrees a region is hot: less rain, and heat on most ticks. */
export const HOT_TEMPERATURE = 32

/** The chance each tick that a region at or below 0 degrees has snow. */
export const SNOW_CHANCE = 0.25

/** Snow strips this much farmability (10 points on the 0-100 index) from a region each tick it falls, down to zero. */
export const SNOW_FARMABILITY_LOSS = 10

/** What the map shows on a region: a village at 20+ workers (workers away on a job there still count), a castle at 20+ soldiers, a farmhouse at 20+ farmers, a black border at 50+ defence. */
export const VILLAGE_MIN_WORKERS = 20
export const CASTLE_MIN_SOLDIERS = 20
export const FARMHOUSE_MIN_FARMERS = 20
export const FORTIFIED_MIN_DEFENSE = 50

export interface RegionMarks {
  village: boolean
  castle: boolean
  farmhouse: boolean
  fortified: boolean
}

/** Which of the map's pictures a region earns. Players see these on every region, not the numbers behind them. */
export function regionMarks(region: { workers: number; soldiers: number; farmers?: number; defense?: number }): RegionMarks {
  return {
    village: region.workers >= VILLAGE_MIN_WORKERS,
    castle: region.soldiers >= CASTLE_MIN_SOLDIERS,
    farmhouse: (region.farmers ?? 0) >= FARMHOUSE_MIN_FARMERS,
    fortified: (region.defense ?? 0) >= FORTIFIED_MIN_DEFENSE,
  }
}

/** Everyone who lives in a region and counts towards its population max: workers, soldiers and farmers. */
export function populationOf(region: { workers: number; soldiers: number; farmers?: number }): number {
  return region.workers + region.soldiers + (region.farmers ?? 0)
}

/**
 * Workers born this tick in a region holding `population` people (workers, soldiers and farmers) out of `popMax`,
 * with `food` in store. Slows as the region fills, stops at the maximum, and needs healthy, content people.
 * Growth is proportional to food (see FOOD_GROWTH_REFERENCE), so a region with no food does not grow.
 * `roll` (0..1) settles the fractional part so small regions still grow now and then.
 */
export function workerGrowth(population: number, popMax: number, morale: number, health: number, roll: number, food: number): number {
  if (population >= popMax) return 0
  const quality = (clamp(morale, 0, 100) / 100) * (clamp(health, 0, 100) / 100)
  const room = (popMax - population) / popMax
  const fed = Math.max(0, food) / FOOD_GROWTH_REFERENCE
  const expected = Math.max(population, 4) * WORKER_GROWTH_RATE * quality * room * fed
  const whole = Math.floor(expected)
  const born = whole + (roll < expected - whole ? 1 : 0)
  return Math.min(born, popMax - population)
}

/** Morale a region loses each tick while it has no food. */
export const STARVATION_MORALE_LOSS = 1

/** A region or boat that begins a tick with no food loses this much health at the least, and this much at the most. */
export const HUNGER_HEALTH_LOSS_MIN = 3
export const HUNGER_HEALTH_LOSS_MAX = 6

/** Health lost to hunger for a `roll` between 0 and 1: a whole number from HUNGER_HEALTH_LOSS_MIN to HUNGER_HEALTH_LOSS_MAX. */
export function hungerHealthLoss(roll: number): number {
  const span = HUNGER_HEALTH_LOSS_MAX - HUNGER_HEALTH_LOSS_MIN + 1
  return HUNGER_HEALTH_LOSS_MIN + Math.min(span - 1, Math.floor(clamp(roll, 0, 1) * span))
}

/** Health an owned region loses each tick while snow, heat or a storm lies over it. */
export const HARSH_WEATHER_HEALTH_LOSS = 1

export function harshWeather(condition: WeatherCondition): boolean {
  return condition === "snow" || condition === "heat" || condition === "storm"
}

/** Health a region gains for each worker born in it. Health tops out at 100. */
export const HEALTH_PER_BIRTH = 1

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
/** What one unit costs in a trade: 10 wealth buys 1 worker, food, timber, ore or stone. Soldiers and farmers cannot be bought. */
export const TRADE_WEALTH_PER_UNIT = 10
/** Why a trade for soldiers or farmers is refused. */
export const TRADE_NO_TROOPS = "Wealth buys workers, food, timber, ore or stone, not soldiers or farmers. Enlist workers to raise soldiers, and settle workers as farmers."
/** Ticks a trade takes to arrive, however much is bought. */
export const TRADE_TICKS = 3

/** Material produced per assigned worker by one mine order, by terrain. */
export const MINE_RATE: Record<Material, Record<Terrain, number>> = {
  timber: { forest: 1.9, plains: 0.7, hills: 0.3, mountains: 0.3, coast: 0.3, desert: 0.3 },
  ore: { mountains: 2, hills: 1.2, plains: 0.15, forest: 0.15, coast: 0.15, desert: 0.15 },
  stone: { mountains: 1.85, hills: 1.1, desert: 0.75, plains: 0.35, forest: 0.35, coast: 0.35 },
}

/** A mine order always brings in at least this much, however poor the terrain or great the unrest. */
export const MINE_MIN_YIELD = 1

/** What the workers dig before the minimum applies: poor terrain and unrest can round it down to nothing. */
export function mineYieldRaw(workers: number, terrain: Terrain, material: Material, unrest: number): number {
  const calm = Math.max(0, 100 - unrest) / 100
  return Math.floor(Math.max(0, Math.floor(workers)) * MINE_RATE[material][terrain] * calm)
}

/** What a mine order yields: at least MINE_MIN_YIELD for any order with a worker on it. */
export function mineYieldAmount(workers: number, terrain: Terrain, material: Material, unrest: number): number {
  if (Math.floor(workers) < 1) return 0
  return Math.max(MINE_MIN_YIELD, mineYieldRaw(workers, terrain, material, unrest))
}

/** Ticks for train, expand and bolster: two worker-ticks per unit of material, never under 2. More workers finish sooner. */
export function workDurationTicks(amount: number, workers: number): number {
  return Math.max(2, ceilDiv(Math.max(1, Math.floor(amount)) * 2, Math.max(1, Math.floor(workers))))
}

/** Ticks to turn workers into soldiers: one tick per five recruits, never under 2. */
export function enlistDurationTicks(count: number): number {
  return Math.max(2, ceilDiv(Math.max(1, Math.floor(count)), 5))
}

/** Ticks to settle workers as farmers: the same pace as enlisting, one tick per five, never under 2. */
export function settleDurationTicks(count: number): number {
  return enlistDurationTicks(count)
}

/** Recruits join at basic training, so they pull a region's average down. */
export function trainingAfterEnlist(soldiers: number, training: number, recruits: number): number {
  const total = soldiers + recruits
  if (total <= 0) return training
  return Math.round((soldiers * training + recruits * RECRUIT_TRAINING) / total)
}

// ---- upkeep and taxation ------------------------------------------------------------------------------------------

/** The tax rate (percent) a new nation starts at. At 10% taxes cost no morale. */
export const DEFAULT_TAX = 10

/** Every nation's upkeep is this many times the base figure below. */
export const UPKEEP_MULTIPLIER = 2

/**
 * What a nation's regions and soldiers cost to keep each tick: twice (UPKEEP_MULTIPLIER) the sum of the square root of
 * its regions and the square root of its soldiers, rounded up once at the end.
 */
export function upkeepCost(regions: number, soldiers: number): number {
  return Math.ceil(UPKEEP_MULTIPLIER * (Math.sqrt(Math.max(0, regions)) + Math.sqrt(Math.max(0, soldiers))))
}

/** Morale at which a region pays its full tax. Below it, the tax shrinks in proportion to morale. */
export const FULL_TAX_MORALE = 50

/**
 * Wealth a region pays in tax each tick: (people + morale) x rate x 0.5 x min(1, morale / FULL_TAX_MORALE), rounded up.
 * `percent` is the rate from 0 to 100.
 */
export function taxIncome(people: number, morale: number, percent: number): number {
  const spirit = Math.max(0, morale)
  // Multiplying before the single division keeps the result exact, so rounding up never adds a stray point.
  return Math.ceil(((Math.max(0, people) + spirit) * clampTax(percent) * Math.min(FULL_TAX_MORALE, spirit)) / (200 * FULL_TAX_MORALE))
}

/** Morale a region loses each tick to taxes: (rate x 10 - 1) rounded up, so under 10% a region gains 1 morale only at exactly 0%, and 11% costs 1. */
export function taxMoraleLoss(percent: number): number {
  return Math.ceil((clampTax(percent) - 10) / 10) || 0
}

/** Morale every region loses in a tick that begins with an empty treasury. */
export const BROKE_MORALE_LOSS = 2
/** An empty treasury never takes a region's morale below this. Other causes still can. */
export const BROKE_MORALE_FLOOR = 20
/** Chance per region, in a tick that begins with an empty treasury, that one of its soldiers disbands. */
export const BROKE_DISBAND_CHANCE = 0.01

/** A tax rate as a whole percentage from 0 to 100. */
export function clampTax(percent: number): number {
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, Math.round(percent))) : DEFAULT_TAX
}
