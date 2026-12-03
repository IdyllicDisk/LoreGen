import assert from "node:assert/strict"
import { test } from "node:test"
import {
  MAX_PLAYERS,
  PLAYER_STARTS,
  REGIONS_PER_PLAYER,
  ALLIANCE_COOLDOWN_TICKS,
  ALLIANCE_MAX_TICKS,
  ALLIANCE_MIN_TICKS,
  BOT_ALLIANCE_TICKS,
  ALLIANCE_REQUEST_TTL_TICKS,
  ALLY_ATTACK_MORALE_PENALTY,
  acceptOrder,
  advanceTick,
  allianceBlockReason,
  endingFor,
  applyPopulationGrowth,
  battleOutcome,
  botIntent,
  claimNation,
  createWorld,
  generateRegions,
  hashRandom,
  homelandsOpen,
  nationById,
  playerStartsOf,
  regionById,
  respondToAllianceRequest,
  statusFor,
  refreshSkill,
  enlistDurationTicks,
  foodUpkeep,
  mineYieldAmount,
  nationSize,
  normalizeWorld,
  playerSlotsFor,
  skillForRegions,
  BASE_SKILL,
  movementCost,
  pathLength,
  PATH_LENGTH_UNIT,
  travelDuration,
  SKILL_REGIONS,
  SLOT_CAP,
  slotLimit,
  slotsUsed,
  TRADE_TICKS,
  TRADE_WEALTH_PER_UNIT,
  trainingAfterEnlist,
  workDurationTicks,
  workerGrowth,
  FOOD_GROWTH_REFERENCE,
  FARMER_HARVEST_FOOD,
  FASTEST_HARVEST_FARMERS,
  FARMER_HARVEST_FARMABILITY,
  HARVEST_MIN_TICKS,
  harvestInterval,
  FARMABILITY_REGROW_TICKS,
  FARMABILITY_REGROWTH,
  RAIN_FARMABILITY_GAIN,
  SNOW_CHANCE,
  SNOW_FARMABILITY_LOSS,
  STORM_FARMABILITY_LOSS,
  settleDurationTicks,
  populationOf,
  DEVELOP_FARMABILITY_WEAR,
  farmYieldAmount,
  wornFarmability,
  regionMarks,
  publicMap,
  buildInfo,
  formatInfo,
  reservedHeadcount,
} from "./index.js"
import { applyEnvironment, maybeSpawnThreats, maybeWildlife, recoverQuietRegions } from "./environment.js"
import {
  BANDIT_MAX_SOLDIERS,
  BANDIT_STEAL_MAX,
  RIOT_HEALTH_LOSS_MAX,
  RIOT_MORALE_BELOW,
  RIOT_SOLDIER_KILL_CHANCE,
  SOLDIER_DEATH_MORALE_LOSS,
  UNREST_MIN_PEOPLE,
  banditChance,
} from "./formulas.js"
import { MAX_REGIONS, MIN_REGIONS, regionCountFor } from "./mapgen.js"
import type { Nation, OrderDraft, Region, World } from "./index.js"

/** Growth tests that are not about food give the region enough to last the whole run. */
const PLENTY_OF_FOOD = 1_000_000

/** Takes the farmers out of a world, so a test can count people and food without them. Population max drops by the same number. */
function withoutFarmers(world: World): World {
  for (const region of world.regions) {
    region.popMax = Math.max(1, region.popMax - region.farmers)
    region.farmers = 0
  }
  return world
}

function quietWorld(): World {
  return withoutFarmers(createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false }))
}

function claim(world: World, name = "Test Realm") {
  const result = claimNation(world, name)
  assert.ok(result.ok, "claim should succeed")
  return result
}

/** New nations start with two action slots; a few tests need the second one open, so they check it is. */
function giveSecondSlot(nation: Nation): void {
  assert.equal(slotLimit(nation.skill), 2)
}

/** Breadth-first distance in hops between two regions, or Infinity. */
function hops(regions: Region[], from: number, to: number, allowed: (id: number) => boolean = () => true): number {
  const dist = new Map<number, number>([[from, 0]])
  const queue = [from]
  while (queue.length) {
    const current = queue.shift()!
    if (current === to) return dist.get(current)!
    for (const next of regions[current]!.neighbors) {
      if (dist.has(next) || !allowed(next)) continue
      dist.set(next, dist.get(current)! + 1)
      queue.push(next)
    }
  }
  return Infinity
}

test("hashRandom is deterministic and stays inside [0, 1)", () => {
  assert.equal(hashRandom(1, 2, "a"), hashRandom(1, 2, "a"))
  assert.notEqual(hashRandom(1, 2, "a"), hashRandom(1, 3, "a"))
  for (let i = 0; i < 500; i++) {
    const n = hashRandom(260329, i, `key:${i}`)
    assert.ok(n >= 0 && n < 1)
  }
})

test("two worlds with the same seed stay identical", () => {
  const a = createWorld({ seed: 7 })
  const b = createWorld({ seed: 7 })
  assert.deepEqual(a, b)
  for (let i = 0; i < 60; i++) {
    advanceTick(a)
    advanceTick(b)
  }
  assert.deepEqual(a, b)
})

test("a world survives a JSON round trip and then evolves identically", () => {
  const original = createWorld({ seed: 11 })
  claim(original, "Roundtrip")
  for (let i = 0; i < 25; i++) advanceTick(original)
  const copy = JSON.parse(JSON.stringify(original)) as World
  assert.deepEqual(copy, original)
  for (let i = 0; i < 25; i++) {
    advanceTick(original)
    advanceTick(copy)
  }
  assert.deepEqual(copy, original)
})

// ---- the generated map ----------------------------------------------------

test("every seed makes a connected, symmetric, spread-out map with unique names", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const world = createWorld({ seed: seed * 7919 })
    const regions = world.regions
    assert.equal(regions.length, regionCountFor(world.seed), `seed ${seed}: the size comes from the seed`)
    assert.ok(regions.length >= MIN_REGIONS && regions.length <= MAX_REGIONS, `seed ${seed}: ${regions.length} regions`)
    regions.forEach((region, index) => assert.equal(region.id, index, "ids are sequential"))
    assert.equal(new Set(regions.map((region) => region.name)).size, regions.length, `seed ${seed}: names are unique`)

    for (const region of regions) {
      assert.ok(region.neighbors.length >= 1, `seed ${seed}: ${region.name} is not stranded`)
      assert.ok(!region.neighbors.includes(region.id), "no self links")
      for (const other of region.neighbors) {
        assert.ok(regions[other]!.neighbors.includes(region.id), `seed ${seed}: link ${region.id}-${other} is two-way`)
      }
    }
    for (let id = 1; id < regions.length; id++) {
      assert.ok(hops(regions, 0, id) < Infinity, `seed ${seed}: region ${id} is reachable`)
    }
    let closest = Infinity
    for (let i = 0; i < regions.length; i++) {
      for (let j = i + 1; j < regions.length; j++) {
        closest = Math.min(closest, Math.hypot(regions[i]!.x - regions[j]!.x, regions[i]!.y - regions[j]!.y))
      }
    }
    assert.ok(closest >= 120, `seed ${seed}: regions are at least 120 apart (closest ${closest.toFixed(1)})`)
  }
})

test("the map is irregular, not a grid, and differs between seeds", () => {
  const a = generateRegions(1, 40)
  const b = generateRegions(2, 40)
  assert.deepEqual(a, generateRegions(1, 40), "same seed, same map")
  assert.notDeepEqual(
    a.map((region) => [region.x, region.y]),
    b.map((region) => [region.x, region.y]),
  )
  assert.ok(new Set(a.map((region) => region.y)).size > 25, "regions do not sit in a handful of rows")
  assert.ok(new Set(a.map((region) => region.x)).size > 25, "regions do not sit in a handful of columns")
  assert.ok(new Set(a.map((region) => region.neighbors.length)).size >= 3, "regions have varied numbers of neighbours")
  assert.ok(new Set(a.map((region) => region.terrain)).size >= 5, "terrain is varied")
  assert.ok(Math.max(...a.map((region) => region.x)) - Math.min(...a.map((region) => region.x)) > 1000, "the map is wide")
})

test("the region count option is honoured and clamped", () => {
  assert.equal(createWorld({ seed: 3, regionCount: 20 }).regions.length, 20)
  assert.equal(createWorld({ seed: 3, regionCount: 1 }).regions.length, 20)
  assert.equal(createWorld({ seed: 3, regionCount: 500 }).regions.length, 100)
})

test("homelands and bot realms start far apart on settleable land", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const world = createWorld({ seed: seed * 104729 })
    const starts = playerStartsOf(world)
    assert.equal(starts.length, playerSlotsFor(world.regions.length), `seed ${seed}: one place per ${REGIONS_PER_PLAYER} regions, up to ${MAX_PLAYERS}`)
    assert.equal(new Set(starts).size, starts.length)
    for (const id of starts) {
      const region = regionById(world, id)
      assert.equal(region.ownerId, null, "homelands start unclaimed")
      assert.ok(region.terrain !== "mountains" && region.terrain !== "desert", `seed ${seed}: homeland ${region.name} is ${region.terrain}`)
    }
    for (let i = 0; i < starts.length; i++) {
      for (let j = i + 1; j < starts.length; j++) {
        assert.ok(hops(world.regions, starts[i]!, starts[j]!) >= 2, `seed ${seed}: homelands ${starts[i]} and ${starts[j]} are never neighbours`)
      }
    }
    for (const bot of world.nations) {
      const owned = world.regions.filter((region) => region.ownerId === bot.id).map((region) => region.id)
      assert.ok(owned.length >= 2, `seed ${seed}: ${bot.name} holds a realm`)
      for (const id of owned) {
        assert.ok(hops(world.regions, owned[0]!, id, (next) => owned.includes(next)) < Infinity, `seed ${seed}: ${bot.name}'s land is connected`)
      }
    }
  }
})

test("starting soldiers and workers differ from region to region", () => {
  const world = createWorld({ seed: 260329 })
  const unclaimed = world.regions.filter((region) => region.ownerId === null)
  const workers = new Set(unclaimed.map((region) => region.workers))
  const soldiers = new Set(unclaimed.map((region) => region.soldiers))
  assert.ok(workers.size >= 6, `workers vary (${[...workers].sort((a, b) => a - b).join(",")})`)
  assert.ok(soldiers.size >= 6, `soldiers vary (${[...soldiers].sort((a, b) => a - b).join(",")})`)
  for (const region of unclaimed) {
    assert.ok(region.workers >= 3 && region.workers <= 14)
    assert.ok(region.soldiers >= 2 && region.soldiers <= 15)
  }
  const botRegions = world.regions.filter((region) => region.ownerId !== null)
  assert.ok(new Set(botRegions.map((region) => region.soldiers)).size > 1 || new Set(botRegions.map((region) => region.workers)).size > 1, "bot territories differ too")

  for (const region of world.regions) {
    assert.equal(region.defense, 0, "every region starts unfortified")
    assert.equal(region.popMax, Math.min(100, region.workers + region.soldiers + region.farmers), "population max starts at the people living there")
    assert.ok(region.farmers >= 1 && region.farmers <= 5, "every region starts with 1 to 5 farmers")
  }

  const first = claim(world, "Alpha Realm")
  const second = claim(world, "Beta Realm")
  assert.equal(first.region.workers, second.region.workers, "players start on equal terms")
  assert.equal(first.region.soldiers, second.region.soldiers)
})

// ---- population growth ----------------------------------------------------

test("worker growth stops at the population max, slows when crowded and needs content people", () => {
  const max = 60
  const food = FOOD_GROWTH_REFERENCE
  assert.equal(workerGrowth(max, max, 80, 80, 0, food), 0)
  assert.equal(workerGrowth(max + 5, max, 80, 80, 0, food), 0)
  const expectedBorn = (population: number, morale: number, health: number, stock = food): number => {
    let born = 0
    for (let i = 0; i < 1000; i++) born += workerGrowth(population, max, morale, health, (i + 0.5) / 1000, stock)
    return born / 1000
  }
  assert.ok(expectedBorn(20, 80, 80) > expectedBorn(20, 30, 30), "unhappy, unhealthy people breed less")
  assert.ok(expectedBorn(20, 80, 80) > expectedBorn(max - 2, 80, 80), "a crowded region grows more slowly")
  assert.equal(expectedBorn(20, 80, 80, 0), 0, "no food, no growth")
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01
  assert.ok(near(expectedBorn(20, 80, 80, 40), 2 * expectedBorn(20, 80, 80, 20)), "40 food grows twice as fast as 20")
  assert.ok(near(expectedBorn(20, 80, 80, 60), 3 * expectedBorn(20, 80, 80, 20)), "and 60 food three times as fast")
  for (let i = 0; i < 200; i++) {
    const born = workerGrowth(max - 1, max, 100, 100, i / 200, 5000)
    assert.ok(born >= 0 && born <= 1, "never exceeds the maximum, however much food there is")
  }
})

test("settled regions regrow up to their population max and no further", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 10, soldiers: 10, popMax: 60, morale: 80, health: 80 })
  region.resources.food = PLENTY_OF_FOOD
  const unclaimed = world.regions.find((item) => item.ownerId === null)!
  const unclaimedBefore = unclaimed.workers

  for (let i = 0; i < 300; i++) advanceTick(world)
  assert.ok(region.workers > 10, `population grew (now ${region.workers})`)
  assert.ok(region.workers + region.soldiers <= 60, "stayed within the population max")
  assert.equal(unclaimed.workers, unclaimedBefore, "unclaimed land does not grow")

  for (let i = 0; i < 4000; i++) advanceTick(world)
  assert.ok(region.workers + region.soldiers <= 60, "never overshoots, however long it runs")
  assert.ok(region.workers + region.soldiers >= 57, "eventually fills the land")
})

test("a new homeland starts full, so it only grows after losses or an expansion", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  assert.equal(region.popMax, 68, "40 workers plus 28 soldiers")
  region.resources.food = PLENTY_OF_FOOD
  for (let i = 0; i < 200; i++) advanceTick(world)
  assert.equal(region.workers, 40)
  region.workers = 30
  for (let i = 0; i < 2000; i++) advanceTick(world)
  assert.ok(region.workers > 30 && region.workers <= 40, `losses are made good (now ${region.workers})`)
})

test("growth can be switched off, and troubled regions do not grow", () => {
  const off = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false, populationGrowth: false }))
  const offHome = claim(off).region
  Object.assign(offHome, { workers: 10, soldiers: 10, popMax: 60, morale: 80, health: 80 })
  for (let i = 0; i < 300; i++) advanceTick(off)
  assert.equal(offHome.workers, 10)

  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 10, soldiers: 10, popMax: 60, morale: 80, health: 80 })
  region.resources.food = PLENTY_OF_FOOD
  world.conflicts.push({ id: "c-test", kind: "riot", regionId: region.id, intensity: 90 })
  for (let i = 0; i < 50; i++) applyPopulationGrowth(world)
  assert.equal(region.workers, 10, "a riot stops growth")
  world.conflicts.length = 0
  for (let i = 0; i < 300; i++) {
    world.tick += 1
    applyPopulationGrowth(world)
  }
  assert.ok(region.workers > 10, "growth resumes once calm returns")
})

test("5% of a region's people, rounded down, eat that much food every tick", () => {
  assert.deepEqual([0, 19, 20, 39, 40, 48, 68, 99, 100].map(foodUpkeep), [0, 0, 1, 1, 2, 2, 3, 4, 5])

  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 30, soldiers: 18, popMax: 48 })
  region.resources.food = 100
  const neutral = world.regions.find((item) => item.ownerId == null)!
  const neutralFood = neutral.resources.food

  advanceTick(world)
  assert.equal(region.resources.food, 98, "48 people eat 2")
  advanceTick(world)
  assert.equal(region.resources.food, 96)
  assert.equal(neutral.resources.food, neutralFood, "land nobody owns eats nothing")

  region.resources.food = 1
  advanceTick(world)
  assert.equal(region.resources.food, 0, "food never goes below zero")
  advanceTick(world)
  assert.equal(region.resources.food, 0)
  assert.equal(region.workers + region.soldiers, 48, "nobody starves: running dry only stops births")
})

test("each birth costs one food, and a region with no food left stops growing", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 12, soldiers: 8, popMax: 60, morale: 100, health: 100 })
  region.resources.food = PLENTY_OF_FOOD

  let births = 0
  for (let i = 0; i < 400; i++) {
    const food = region.resources.food
    const people = region.workers + region.soldiers
    advanceTick(world)
    const born = region.workers + region.soldiers - people
    births += born
    assert.equal(food - region.resources.food, foodUpkeep(people) + born, `tick ${world.tick}: upkeep plus one food per birth`)
  }
  assert.ok(births > 0, "the region did grow")

  const before = region.workers
  for (let i = 0; i < 300; i++) {
    region.resources.food = 0
    advanceTick(world)
  }
  assert.equal(region.workers, before, "no food, no births")

  Object.assign(region, { workers: 12, soldiers: 8, popMax: 100, morale: 100 }) // room to grow again
  const people = region.workers + region.soldiers
  let allowed = 0
  for (let i = 0; i < 600; i++) {
    region.resources.food = foodUpkeep(region.workers + region.soldiers) + FOOD_GROWTH_REFERENCE
    const was = region.workers
    advanceTick(world)
    const born = region.workers - was
    allowed += born
    assert.ok(born <= FOOD_GROWTH_REFERENCE, "the spare food pays for every birth, one each")
    assert.equal(region.resources.food, FOOD_GROWTH_REFERENCE - born)
  }
  assert.ok(region.workers + region.soldiers >= people)
  assert.ok(allowed > 0, "the spare food was used")

  // A single spare food buys at most one birth, however it is spent.
  for (let i = 0; i < 100; i++) {
    region.resources.food = foodUpkeep(region.workers + region.soldiers) + 1
    const was = region.workers
    advanceTick(world)
    assert.ok(region.workers - was <= 1)
  }
})

test("troubled regions still eat, and switching growth off switches food use off too", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 30, soldiers: 20, popMax: 100, morale: 100, health: 100 })
  region.resources.food = 40
  world.conflicts.push({ id: "c-food", kind: "bandits", regionId: region.id, intensity: 50 })
  applyPopulationGrowth(world)
  assert.equal(region.resources.food, 38, "50 people eat 2 even while bandits hold the roads")
  assert.equal(region.workers, 30, "but nobody is born")

  const off = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false, populationGrowth: false }))
  const home = claim(off).region
  home.resources.food = 40
  for (let i = 0; i < 20; i++) advanceTick(off)
  assert.equal(home.resources.food, 40)
})

test("a region with no food loses 1 morale every tick and wins none back", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 5, soldiers: 2, popMax: 7, morale: 50, health: 80 })
  region.resources.food = 0
  for (let i = 0; i < 3; i++) applyPopulationGrowth(world)
  assert.equal(region.morale, 47)

  for (let i = 0; i < 3; i++) {
    recoverQuietRegions(world)
    applyPopulationGrowth(world)
  }
  assert.equal(region.morale, 44, "calm would add 1 a tick, but hungry people take no comfort from it")

  region.resources.food = 20
  recoverQuietRegions(world)
  assert.equal(region.morale, 45, "fed again, the region recovers")
  applyPopulationGrowth(world)
  assert.equal(region.morale, 45, "and a fed region loses nothing")

  region.morale = 1
  region.resources.food = 0
  for (let i = 0; i < 4; i++) applyPopulationGrowth(world)
  assert.equal(region.morale, 0, "morale stops at zero")
})

test("running out counts, troubled regions still go hungry, and neutral land and the growth switch are exempt", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 30, soldiers: 20, popMax: 50, morale: 60 })
  region.resources.food = foodUpkeep(50)
  applyPopulationGrowth(world)
  assert.equal(region.resources.food, 0)
  assert.equal(region.morale, 59, "the tick that eats the last of the food already counts")

  world.conflicts.push({ id: "c-hunger", kind: "riot", regionId: region.id, intensity: 40 })
  applyPopulationGrowth(world)
  assert.equal(region.morale, 58, "a riot does not excuse hunger")

  const neutral = world.regions.find((item) => item.ownerId == null)!
  neutral.resources.food = 0
  neutral.morale = 60
  applyPopulationGrowth(world)
  assert.equal(neutral.morale, 60, "land nobody owns is left alone")

  const off = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false, populationGrowth: false }))
  const home = claim(off).region
  home.resources.food = 0
  home.morale = 60
  for (let i = 0; i < 5; i++) advanceTick(off)
  assert.equal(home.morale, 60)
})

test("bots farm the hungriest region first, and ship food to regions that cannot feed themselves", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const bot = world.nations.find((nation) => nation.isBot)!
  const owned = world.regions.filter((region) => region.ownerId === bot.id).sort((a, b) => a.id - b.id)
  assert.ok(owned.length >= 3)
  const [first, second, third] = owned as [Region, Region, Region]
  for (const region of owned) {
    region.workers = 20
    region.soldiers = 10
    region.resources.food = 500
  }

  const fed = botIntent(world, bot.id)
  assert.ok(!fed || fed.type !== "develop" || fed.focus !== "farm" || fed.targetRegionId === undefined || owned.every((region) => region.resources.food >= 500), "fed regions are not farmed for food")

  second.resources.food = 4
  third.resources.food = 9
  const hungry = botIntent(world, bot.id)
  assert.deepEqual(hungry, { type: "develop", targetRegionId: second.id, workers: 14, focus: "farm" }, "the emptiest region goes first")

  assert.ok(acceptOrder(world, bot.id, hungry!).ok)
  const next = botIntent(world, bot.id)
  assert.deepEqual(next, { type: "develop", targetRegionId: third.id, workers: 14, focus: "farm" }, "a region already being farmed is skipped")

  // A region with nobody to farm it is fed from a region with food to spare.
  const world2 = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const bot2 = world2.nations.find((nation) => nation.isBot)!
  const regions2 = world2.regions.filter((region) => region.ownerId === bot2.id).sort((a, b) => a.id - b.id)
  for (const region of regions2) Object.assign(region, { workers: 20, soldiers: 10 })
  regions2.forEach((region) => (region.resources.food = 500))
  const empty = regions2[1]!
  empty.workers = 0
  empty.resources.food = 0
  const supply = botIntent(world2, bot2.id)
  assert.equal(supply?.type, "move")
  assert.equal(supply?.unit, "food")
  assert.equal(supply?.targetRegionId, empty.id)
  assert.ok(regions2.some((region) => region.id === supply?.fromRegionId && region.id !== empty.id))
  const sent = acceptOrder(world2, bot2.id, supply!)
  assert.ok(sent.ok, sent.ok ? "" : sent.message)
  assert.equal(botIntent(world2, bot2.id)?.type === "move" && botIntent(world2, bot2.id)?.targetRegionId === empty.id, false, "food already on its way is not sent twice")
})

test("with their farming routine, bots rarely sit at zero food", () => {
  let zero = 0
  let total = 0
  const orders: Record<string, number> = {}
  for (const seed of [1, 2, 3, 4]) {
    const world = createWorld({ seed, randomEvents: true, botsEnabled: true })
    const seen = new Set<string>()
    for (let t = 0; t < 300; t++) {
      advanceTick(world)
      for (const order of world.orders) {
        if (seen.has(order.id)) continue
        seen.add(order.id)
        orders[order.type] = (orders[order.type] ?? 0) + 1
      }
      for (const region of world.regions) {
        if (!region.ownerId) continue
        total += 1
        if (region.resources.food === 0) zero += 1
      }
    }
  }
  assert.ok((orders.develop ?? 0) > 100, "the bots farm a lot")
  assert.ok(zero / total < 0.05, `${((100 * zero) / total).toFixed(1)}% of owned region-ticks were at zero food (95% before the routine)`)
})

test("workers away on a job still count towards the population max", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { nation, region } = claim(world)
  Object.assign(region, { workers: 40, soldiers: 0, popMax: 40, morale: 90, health: 90 })
  assert.ok(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 30, focus: "farm" }).ok)
  assert.equal(region.workers, 10)
  for (let i = 0; i < 200; i++) {
    world.tick += 1
    applyPopulationGrowth(world)
  }
  assert.equal(region.workers, 10, "the 30 workers away already fill the land")
})

// ---- rules ----------------------------------------------------------------

test("claiming a nation enforces name rules and the number of homelands", () => {
  const world = quietWorld()
  const first = claim(world, "Alpha Realm")
  assert.equal(first.region.id, playerStartsOf(world)[0])
  assert.equal(first.region.ownerId, first.nation.id)

  assert.equal(claimNation(world, "ab").ok, false)
  assert.equal(claimNation(world, "x".repeat(25)).ok, false)
  assert.equal(claimNation(world, "<script>").ok, false)
  assert.equal(claimNation(world, "alpha realm").ok, false, "names are unique ignoring case")

  const slots = playerSlotsFor(world.regions.length)
  for (let i = 2; i <= slots; i++) claim(world, `Realm ${i}`)
  assert.equal(homelandsOpen(world), 0)
  const extra = claimNation(world, "One Too Many")
  assert.equal(extra.ok, false)
  if (!extra.ok) assert.match(extra.message, /Every homeland is already claimed/)
})

test("a place for one player per 6 regions, up to 10, so small maps are not crowded", () => {
  assert.equal(MAX_PLAYERS, 10)
  assert.equal(REGIONS_PER_PLAYER, 6)
  assert.deepEqual([20, 24, 29, 30, 59, 60, 100].map(playerSlotsFor), [3, 4, 4, 5, 9, 10, 10])
  assert.equal(playerSlotsFor(0), 1, "never fewer than one place")
})

test("a full world gives every nation its own colour", () => {
  const world = withoutFarmers(createWorld({ seed: 5, regionCount: 100, randomEvents: false }))
  for (let i = 1; i <= MAX_PLAYERS; i++) assert.ok(claimNation(world, `Nation ${i}`).ok)
  assert.equal(world.nations.length, 2 + MAX_PLAYERS)
  assert.equal(new Set(world.nations.map((nation) => nation.color)).size, world.nations.length)
})

test("a big map has room for ten players, spread out, and an eleventh is turned away", () => {
  for (const seed of [1, 7, 42, 99, 2024]) {
    const world = createWorld({ seed, regionCount: 100, randomEvents: false, botsEnabled: false })
    const starts = playerStartsOf(world)
    assert.equal(starts.length, 10, `seed ${seed}`)
    assert.equal(homelandsOpen(world), 10)
    for (let i = 0; i < starts.length; i++) {
      for (let j = i + 1; j < starts.length; j++) assert.ok(hops(world.regions, starts[i]!, starts[j]!) >= 2, `seed ${seed}: homelands ${starts[i]} and ${starts[j]} touch`)
    }
    for (let i = 1; i <= 10; i++) assert.ok(claimNation(world, `Nation ${i}`).ok, `player ${i}`)
    assert.equal(homelandsOpen(world), 0)
    assert.equal(claimNation(world, "Nation 11").ok, false)
    assert.equal(world.nations.filter((nation) => !nation.isBot).length, 10)
    const reloaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
    assert.equal(playerStartsOf(reloaded).length, 10, "the places survive a save and reload")
  }
})

test("worlds saved before the generated map existed still load their original homelands", () => {
  const world = quietWorld()
  delete world.playerStarts
  assert.deepEqual(playerStartsOf(world), PLAYER_STARTS)
})

test("a develop order locks workers, finishes on time and pays out", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const startWealth = nation.wealth
  const startWorkers = region.workers

  const accepted = acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 10, focus: "farm" })
  assert.ok(accepted.ok)
  assert.equal(region.workers, startWorkers - 10)
  assert.equal(slotsUsed(world, nation.id), 1)

  const due = accepted.order.resolvesAtTick
  while (world.tick < due) advanceTick(world)

  assert.equal(slotsUsed(world, nation.id), 0)
  assert.equal(region.workers, startWorkers, "workers come home")
  assert.ok(nation.wealth > startWealth, "farming pays")
})

test("orders that break the rules are refused", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const foreign = world.regions.find((item) => item.ownerId !== nation.id)!

  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: foreign.id, workers: 1, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 9999, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 1.5, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: Number.NaN, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "attack", targetRegionId: region.id, soldiers: 5 }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "alliance", targetRegionId: -1, allyNationId: nation.id, ticks: 60 }).ok, false)
  assert.equal(acceptOrder(world, "nobody", { type: "alliance", targetRegionId: -1 }).ok, false)
})

test("the action slot limit is enforced", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const limit = slotLimit(nation.skill)
  assert.equal(limit, 2, "a new nation starts with two action slots")
  for (let i = 0; i < limit; i++) {
    assert.ok(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 2, focus: "farm" }).ok)
  }
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 2, focus: "farm" }).ok, false)
})

test("skill follows the most regions a nation has ever held", () => {
  assert.equal(BASE_SKILL, 1)
  assert.deepEqual([...SKILL_REGIONS], [3, 6, 10, 15])
  assert.deepEqual([0, 1, 2, 3, 5, 6, 9, 10, 14, 15, 40].map(skillForRegions), [1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5])
  assert.equal(slotLimit(skillForRegions(1)), 2, "one region gives skill 1 and two actions")
  assert.equal(slotLimit(skillForRegions(2)), 2, "two regions change nothing")
  assert.equal(slotLimit(skillForRegions(3)), 3, "three regions open the third slot")
  assert.equal(slotLimit(skillForRegions(14)), SLOT_CAP - 1, "skill 4 is not the last slot yet")
  assert.equal(slotLimit(skillForRegions(15)), SLOT_CAP, "skill 5 opens the sixth and last slot")
  assert.equal(slotLimit(skillForRegions(99)), SLOT_CAP)

  const world = quietWorld()
  const { nation } = claim(world)
  assert.equal(nation.skill, 1, "a new nation starts at skill 1 straight away")
  assert.equal(slotLimit(nation.skill), 2)
  assert.equal(nation.max_regions, 1)

  const free = world.regions.filter((region) => region.ownerId == null)
  const grant = (count: number) => {
    while (nationSize(world, nation.id).regions < count) free.pop()!.ownerId = nation.id
  }
  grant(2)
  advanceTick(world)
  assert.equal(nation.skill, 1, "a second region does not raise skill")
  grant(3)
  advanceTick(world)
  assert.equal(nation.skill, 2, "the third region does, and the tick brings it up to date without any order")
  grant(6)
  refreshSkill(world, nation)
  assert.equal(nation.skill, 3)

  for (const region of world.regions.filter((item) => item.ownerId === nation.id).slice(1)) region.ownerId = null
  advanceTick(world)
  assert.equal(nationSize(world, nation.id).regions, 1)
  assert.equal(nation.max_regions, 6)
  assert.equal(nation.skill, 3, "losing land does not lower skill")

  const saved = JSON.parse(JSON.stringify(world)) as World
  assert.equal(nationById(saved, nation.id)!.max_regions, 6, "the record survives a save")
})

test("bots start with the skill their land earns, and worlds saved before skill tracking still load", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: true, populationGrowth: false })
  for (const bot of world.nations.filter((nation) => nation.isBot)) {
    assert.equal(bot.max_regions, nationSize(world, bot.id).regions)
    assert.equal(bot.skill, skillForRegions(bot.max_regions!))
  }
  const old = JSON.parse(JSON.stringify(world)) as World
  for (const nation of old.nations) delete nation.max_regions
  advanceTick(old)
  for (const nation of old.nations) assert.equal(nation.max_regions, nationSize(old, nation.id).regions)
})

/** Two adjacent regions owned by one new nation, for the population-max tests. */
function twoOwnedRegions(world: World) {
  const { nation, region: a } = claim(world)
  const b = regionById(world, a.neighbors[0]!)
  b.ownerId = nation.id
  return { nation, a, b }
}

test("people cannot move into a region that has no room, and travellers keep their room reserved", () => {
  const world = quietWorld()
  const { nation, a, b } = twoOwnedRegions(world)
  const send = (workers: number) => acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: b.id, unit: "workers", workers })

  b.workers = 10
  b.soldiers = 5
  b.popMax = 15
  const full = send(5)
  assert.equal(full.ok, false, "a full region takes nobody")
  if (!full.ok) assert.match(full.message, /is full/)
  assert.equal(a.workers, 40, "a refused move takes nobody out of the origin")

  b.popMax = 25
  const tooMany = send(11)
  assert.equal(tooMany.ok, false)
  if (!tooMany.ok) assert.match(tooMany.message, /only 10 more/)

  const fits = send(10)
  assert.ok(fits.ok, fits.ok ? "" : fits.message)
  giveSecondSlot(nation)
  const second = send(1)
  assert.equal(second.ok, false, "the 10 already on the road have taken the last of the room")
  if (!second.ok) assert.match(second.message, /is full/)

  while (world.tick < (fits.ok ? fits.order.resolvesAtTick : 0)) advanceTick(world)
  assert.equal(b.workers + b.soldiers, 25)
  assert.ok(b.workers + b.soldiers <= b.popMax)
})

test("births leave room for people who are away, so a returning group never overfills its region", () => {
  const world = withoutFarmers(createWorld({ seed: 11, randomEvents: false, botsEnabled: false }))
  const { nation, a, b } = twoOwnedRegions(world)
  b.workers = 1
  b.soldiers = 1
  b.popMax = 100
  a.morale = 100
  a.health = 100
  assert.equal(a.workers + a.soldiers, a.popMax, "the home region starts full")

  const sent = acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: b.id, unit: "workers", workers: 20 })
  assert.ok(sent.ok, sent.ok ? "" : sent.message)
  const away = a.workers + a.soldiers
  assert.equal(away, a.popMax - 20)
  for (let i = 0; i < 80; i++) {
    world.tick += 1
    applyPopulationGrowth(world)
  }
  assert.equal(a.workers + a.soldiers, away, "no births take the room the travellers will need")

  b.ownerId = null // the route is cut, so the travellers turn back
  advanceTick(world)
  while (world.tick < sent.order.resolvesAtTick) advanceTick(world)
  assert.ok(a.workers + a.soldiers <= a.popMax, `back home: ${a.workers + a.soldiers}/${a.popMax}`)
})

test("no owned region ever ends up past its population max through moves or births", () => {
  for (const seed of [1, 2, 3]) {
    const world = createWorld({ seed, randomEvents: false, botsEnabled: false })
    const { nation, region: home } = claim(world, `Realm ${seed}`)
    const owned = [home]
    for (let i = 0; i < owned.length && owned.length < 6; i++) {
      for (const id of owned[i]!.neighbors) {
        const next = regionById(world, id)
        if (next.ownerId == null && owned.length < 6) {
          next.ownerId = nation.id
          next.workers = 8
          next.soldiers = 2
          next.popMax = 30
          owned.push(next)
        }
      }
    }
    giveSecondSlot(nation)
    nation.max_regions = 17
    for (let t = 0; t < 200; t++) {
      const from = owned[t % owned.length]!
      const to = regionById(world, from.neighbors.find((id) => owned.some((region) => region.id === id)) ?? from.id)
      if (to.id !== from.id) acceptOrder(world, nation.id, { type: "move", fromRegionId: from.id, targetRegionId: to.id, unit: "workers", workers: 1 + (t % 9) })
      advanceTick(world)
      for (const region of owned) {
        assert.ok(region.workers + region.soldiers <= region.popMax, `seed ${seed} tick ${world.tick} region ${region.id}: ${region.workers + region.soldiers}/${region.popMax}`)
      }
    }
  }
})

test("move carries food, timber, ore and stone between owned regions", () => {
  const world = quietWorld()
  const { nation, a, b } = twoOwnedRegions(world)
  a.resources.timber = 50
  b.resources.timber = 5
  const send = (unit: string, amount: number) =>
    acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: b.id, unit: unit as "timber", amount })

  const sent = send("timber", 20)
  assert.ok(sent.ok, sent.ok ? "" : sent.message)
  assert.equal(a.resources.timber, 30, "the load leaves the origin up front")
  assert.equal(b.resources.timber, 5, "and has not arrived yet")
  assert.equal(slotsUsed(world, nation.id), 1)
  if (sent.ok) assert.match(sent.message, /Move 20 timber from/)
  assert.equal(a.workers + a.soldiers, a.popMax, "no people travel with it, so population is untouched")

  while (world.tick < (sent.ok ? sent.order.resolvesAtTick : 0)) advanceTick(world)
  assert.equal(b.resources.timber, 25)
  assert.equal(a.resources.timber + b.resources.timber, 55, "nothing is created or lost")

  for (const kind of ["food", "ore", "stone"] as const) {
    a.resources[kind] = 9
    const before = b.resources[kind]
    const trip = acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: b.id, unit: kind, amount: 9 })
    assert.ok(trip.ok, trip.ok ? "" : trip.message)
    while (world.tick < (trip.ok ? trip.order.resolvesAtTick : 0)) advanceTick(world)
    assert.equal(b.resources[kind], before + 9, kind)
    assert.equal(a.resources[kind], 0, kind)
  }
})

test("resource moves are validated, and travel at a worker's pace", () => {
  const world = quietWorld()
  const { nation, a, b } = twoOwnedRegions(world)
  a.resources.ore = 30
  const draft = (unit: string, amount: number) => ({ type: "move" as const, fromRegionId: a.id, targetRegionId: b.id, unit: unit as "ore", amount })

  const tooMuch = acceptOrder(world, nation.id, draft("ore", 31))
  assert.equal(tooMuch.ok, false)
  if (!tooMuch.ok) assert.match(tooMuch.message, /has 30 ore, not 31/)
  for (const amount of [0, -4, 1.5, Number.NaN]) assert.equal(acceptOrder(world, nation.id, draft("ore", amount)).ok, false, `amount ${amount}`)
  const unknown = acceptOrder(world, nation.id, draft("gold", 5))
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.match(unknown.message, /Move requires workers, soldiers, food, timber, ore or stone/)
  const foreign = world.regions.find((region) => region.ownerId == null && region.id !== a.id && region.id !== b.id)!
  const abroad = acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: foreign.id, unit: "ore", amount: 5 })
  assert.equal(abroad.ok, false)
  assert.equal(a.resources.ore, 30, "refused moves spend nothing")
  assert.equal(slotsUsed(world, nation.id), 0)

  const goods = acceptOrder(world, nation.id, draft("ore", 10))
  assert.ok(goods.ok)
  b.popMax = 100
  giveSecondSlot(nation)
  const people = acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: b.id, unit: "workers", workers: 5 })
  assert.ok(people.ok)
  if (goods.ok && people.ok) assert.equal(goods.order.duration, people.order.duration, "same route, same pace as workers")
})

test("a resource move that loses its road turns back, and is lost if home is gone too", () => {
  const world = quietWorld()
  const { nation, a, b } = twoOwnedRegions(world)
  a.resources.stone = 40
  const first = acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: b.id, unit: "stone", amount: 15 })
  assert.ok(first.ok)
  assert.equal(a.resources.stone, 25)
  b.ownerId = null
  advanceTick(world)
  assert.equal(a.resources.stone, 40, "the load came home")
  assert.equal(slotsUsed(world, nation.id), 0)

  b.ownerId = nation.id
  const second = acceptOrder(world, nation.id, { type: "move", fromRegionId: a.id, targetRegionId: b.id, unit: "stone", amount: 10 })
  assert.ok(second.ok)
  b.ownerId = null
  a.ownerId = null
  advanceTick(world)
  assert.equal(a.resources.stone, 30, "with no home to return to, the load is lost")
  assert.equal(slotsUsed(world, nation.id), 0)
})

test("a strong, trained attacker beats a weak garrison and terrain helps the defender", () => {
  const base = {
    attackerTraining: 50,
    attackerHealth: 80,
    attackerMorale: 70,
    defenderTraining: 20,
    defenderHealth: 70,
    defenderMorale: 60,
    weather: "clear" as const,
  }
  const easy = battleOutcome({ ...base, attackers: 40, defenders: 8, terrain: "plains" })
  assert.equal(easy.success, true)
  assert.equal(easy.defenderLosses, 8)

  const equalStats = {
    ...base,
    defenderTraining: base.attackerTraining,
    defenderHealth: base.attackerHealth,
    defenderMorale: base.attackerMorale,
    attackers: 22,
    defenders: 20,
  }
  const plains = battleOutcome({ ...equalStats, terrain: "plains" })
  const mountains = battleOutcome({ ...equalStats, terrain: "mountains" })
  assert.ok(mountains.defenderPower > plains.defenderPower)
  assert.equal(plains.success, true, "a slight numerical edge wins on open ground")
  assert.equal(mountains.success, false, "the same edge fails against mountain defenders")
})

test("bot intents are legal orders when they exist", () => {
  const world = createWorld({ randomEvents: false })
  for (let i = 0; i < 40; i++) advanceTick(world)
  for (const nation of world.nations.filter((item) => item.isBot)) {
    const draft = botIntent(world, nation.id)
    if (!draft) continue
    assert.ok(["develop", "move", "attack", "alliance"].includes(draft.type))
  }
})

test("a long simulation with bots, weather and growth never corrupts the world", () => {
  for (const seed of [99, 12345, 777777]) {
    const world = createWorld({ seed })
    claim(world, "Observer")
    for (let i = 0; i < 400; i++) advanceTick(world)
    assert.equal(world.tick, 400)
    assert.ok(world.log.length <= 400, "log is capped")
    for (const region of world.regions) {
      for (const value of [region.workers, region.soldiers, region.training, region.health, region.morale]) {
        assert.ok(Number.isFinite(value) && value >= 0, `seed ${seed}: ${region.name} has a bad value ${value}`)
      }
      assert.ok(Number.isInteger(region.workers), "workers stay whole numbers")
      assert.ok(region.defense >= 0 && region.defense <= 100)
      assert.ok(region.popMax >= 1 && region.popMax <= 100)
    }
    for (const nation of world.nations) {
      assert.ok(Number.isFinite(nation.wealth) && nation.wealth >= 0, `${nation.name} wealth ${nation.wealth}`)
      assert.ok(nationById(world, nation.id))
    }
    assert.ok(world.orders.length < 200, "finished orders are pruned")
  }
})

// ---- enlist, mine, train, expand, bolster -----------------------------------

test("enlist turns workers into soldiers after a few ticks, and recruits dilute training", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const before = { workers: region.workers, soldiers: region.soldiers, training: region.training, population: nationSize(world, nation.id).population }

  const accepted = acceptOrder(world, nation.id, { type: "enlist", targetRegionId: region.id, workers: 10 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(region.workers, before.workers - 10, "recruits leave the fields at once")
  assert.equal(accepted.order.duration, enlistDurationTicks(10))
  assert.equal(nationSize(world, nation.id).population, before.population, "nobody is lost in transit")

  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(region.soldiers, before.soldiers + 10)
  assert.equal(region.workers, before.workers - 10)
  assert.equal(region.training, trainingAfterEnlist(before.soldiers, before.training, 10))
  assert.ok(region.training < before.training, "raw recruits lower the average")
  assert.equal(nationSize(world, nation.id).population, before.population)

  assert.equal(acceptOrder(world, nation.id, { type: "enlist", targetRegionId: region.id, workers: 0 }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "enlist", targetRegionId: region.id, workers: 999 }).ok, false)
})

test("mine adds materials to the region, with richer yields on suitable terrain", () => {
  assert.ok(mineYieldAmount(10, "mountains", "ore", 0) > mineYieldAmount(10, "plains", "ore", 0))
  assert.ok(mineYieldAmount(10, "forest", "timber", 0) > mineYieldAmount(10, "desert", "timber", 0))
  assert.ok(mineYieldAmount(10, "mountains", "stone", 0) > mineYieldAmount(10, "mountains", "stone", 60), "unrest slows work")
  assert.ok(mineYieldAmount(20, "hills", "ore", 0) > mineYieldAmount(10, "hills", "ore", 0), "more workers dig more")

  const world = quietWorld()
  const { nation, region } = claim(world)
  region.terrain = "hills"
  const startOre = region.resources.ore
  const startWorkers = region.workers
  const accepted = acceptOrder(world, nation.id, { type: "mine", targetRegionId: region.id, workers: 10, focus: "ore" })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(region.workers, startWorkers - 10)
  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(region.resources.ore, startOre + mineYieldAmount(10, "hills", "ore", 0))
  assert.equal(region.workers, startWorkers, "miners come home")
  assert.ok(world.log.some((entry) => entry.text.startsWith("Mined") && entry.audience === nation.id))
})

test("train spends ore one-for-one on training, capped at 100", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  giveSecondSlot(nation)
  region.resources.ore = 80
  assert.equal(region.training, 45)
  const startWorkers = region.workers

  const accepted = acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 20, workers: 5 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(region.resources.ore, 60, "ore is spent up front")
  assert.equal(region.workers, startWorkers - 5)
  assert.equal(accepted.order.duration, workDurationTicks(20, 5))

  const tooMuch = acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 40, workers: 5 })
  assert.equal(tooMuch.ok, false, "the 20 already committed count against the cap")
  if (!tooMuch.ok) assert.match(tooMuch.message, /only 35 more/)

  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(region.training, 65)
  assert.equal(region.workers, startWorkers, "workers come home")

  region.training = 95
  assert.equal(acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 10, workers: 2 }).ok, false)
  const topUp = acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 5, workers: 2 })
  assert.ok(topUp.ok)
  while (world.tick < (topUp.ok ? topUp.order.resolvesAtTick : 0)) advanceTick(world)
  assert.equal(region.training, 100)
  assert.equal(acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 1, workers: 1 }).ok, false, "fully trained")

  region.training = 50
  region.resources.ore = 3
  assert.equal(acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 4, workers: 1 }).ok, false, "not enough ore")
  region.resources.ore = 30
  region.soldiers = 0
  assert.equal(acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 4, workers: 1 }).ok, false, "nobody to train")
})

test("expand spends timber to raise the population max, and the region then grows into it", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { nation, region } = claim(world)
  giveSecondSlot(nation)
  region.resources.timber = 50
  region.resources.food = PLENTY_OF_FOOD
  for (let i = 0; i < 50; i++) advanceTick(world)
  assert.equal(region.workers + region.soldiers, 68, "full, so no growth yet")

  const accepted = acceptOrder(world, nation.id, { type: "expand", targetRegionId: region.id, amount: 30, workers: 10 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(region.resources.timber, 20)
  const overCap = acceptOrder(world, nation.id, { type: "expand", targetRegionId: region.id, amount: 5, workers: 1 })
  assert.equal(overCap.ok, false, "68 + 30 pending leaves room for only 2")
  if (!overCap.ok) assert.match(overCap.message, /only 2 more/)

  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(region.popMax, 98)
  for (let i = 0; i < 600; i++) advanceTick(world)
  const population = region.workers + region.soldiers
  assert.ok(population > 68 && population <= 98, `grew into the new space (now ${population})`)
})

test("bolster spends stone to raise defense, which strengthens defenders in battle", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  assert.equal(region.defense, 0)
  region.resources.stone = 100
  const accepted = acceptOrder(world, nation.id, { type: "bolster", targetRegionId: region.id, amount: 40, workers: 8 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(region.resources.stone, 60)
  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(region.defense, 40)
  assert.equal(acceptOrder(world, nation.id, { type: "bolster", targetRegionId: region.id, amount: 61, workers: 8 }).ok, false, "capped at 100")

  const fight = {
    attackers: 30,
    attackerTraining: 40,
    attackerHealth: 80,
    attackerMorale: 70,
    defenders: 20,
    defenderTraining: 40,
    defenderHealth: 80,
    defenderMorale: 70,
    terrain: "plains" as const,
    weather: "clear" as const,
  }
  const open = battleOutcome(fight)
  const walled = battleOutcome({ ...fight, defense: 100 })
  assert.equal(walled.defenderPower, open.defenderPower * 2, "full walls double the defenders' strength")
  assert.equal(open.success, true)
  assert.equal(walled.success, false)
  assert.equal(battleOutcome({ ...fight, defense: 0 }).defenderPower, open.defenderPower)
})

test("a fortified region is harder to take in a real attack", () => {
  const outcomeFor = (defense: number): boolean => {
    const world = quietWorld()
    const { nation, region } = claim(world)
    const target = world.regions.find((item) => region.neighbors.includes(item.id) && item.ownerId === null)!
    Object.assign(target, { soldiers: 20, training: 40, health: 80, morale: 70, terrain: "plains", condition: "clear", defense })
    Object.assign(region, { soldiers: 30, training: 40, health: 80, morale: 70, condition: "clear" })
    const order = acceptOrder(world, nation.id, { type: "attack", targetRegionId: target.id, fromRegionId: region.id, soldiers: 30 })
    assert.ok(order.ok, order.ok ? "" : order.message)
    while (world.tick < order.order.resolvesAtTick) advanceTick(world)
    return target.ownerId === nation.id
  }
  assert.equal(outcomeFor(0), true, "an unwalled region falls")
  assert.equal(outcomeFor(100), false, "the same assault fails against full walls")
})

test("losing the region mid-job loses the assigned workers and the materials spent", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  region.resources.stone = 30
  const workersBefore = region.workers
  const accepted = acceptOrder(world, nation.id, { type: "bolster", targetRegionId: region.id, amount: 20, workers: 6 })
  assert.ok(accepted.ok)
  region.ownerId = "ashen-compact"
  advanceTick(world)
  assert.equal(accepted.order.status, "interrupted")
  assert.equal(region.defense, 0)
  assert.equal(region.resources.stone, 10)
  assert.equal(region.workers, workersBefore - 6)
  assert.ok(world.log.some((entry) => entry.text.startsWith("Bolster at") && entry.text.includes("20 stone lost") && entry.audience === nation.id))
})

test("assigning more workers finishes the work sooner", () => {
  assert.ok(workDurationTicks(40, 20) < workDurationTicks(40, 4))
  assert.ok(workDurationTicks(1, 100) >= 2, "nothing is instant")
  assert.ok(enlistDurationTicks(40) > enlistDurationTicks(5))
})

test("the new orders use action slots and validate their numbers", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  region.resources.ore = 50
  const foreign = world.regions.find((item) => item.ownerId !== nation.id)!
  const bad: OrderDraft[] = [
    { type: "train", targetRegionId: region.id, amount: 1.5, workers: 2 },
    { type: "train", targetRegionId: region.id, amount: 5, workers: 0 },
    { type: "train", targetRegionId: region.id, amount: Number.NaN, workers: 2 },
    { type: "expand", targetRegionId: region.id, workers: 2 },
    { type: "mine", targetRegionId: region.id, workers: 2, focus: "farm" },
    { type: "mine", targetRegionId: region.id, workers: 2 },
    { type: "enlist", targetRegionId: region.id, workers: -3 },
    { type: "bolster", targetRegionId: foreign.id, amount: 1, workers: 1 },
    { type: "mine", targetRegionId: 9999, workers: 1, focus: "ore" },
  ]
  for (const draft of bad) assert.equal(acceptOrder(world, nation.id, draft).ok, false, JSON.stringify(draft))
  assert.equal(slotsUsed(world, nation.id), 0)
  assert.equal(region.resources.ore, 50, "refused orders spend nothing")

  assert.ok(acceptOrder(world, nation.id, { type: "mine", targetRegionId: region.id, workers: 2, focus: "ore" }).ok)
  assert.ok(acceptOrder(world, nation.id, { type: "enlist", targetRegionId: region.id, workers: 2 }).ok, "two slots at the start")
  const third = acceptOrder(world, nation.id, { type: "train", targetRegionId: region.id, amount: 1, workers: 2 })
  assert.equal(third.ok, false, "a third order has no slot")
  if (!third.ok) assert.match(third.message, /No free action slot/)
})

test("worlds saved before defense and population max existed are filled in on load", () => {
  const world = quietWorld()
  const region = world.regions[3]!
  delete (region as Partial<Region>).defense
  delete (region as Partial<Region>).popMax
  normalizeWorld(world)
  assert.equal(region.defense, 0)
  assert.equal(region.popMax, Math.min(100, region.workers + region.soldiers))
  const copy = JSON.parse(JSON.stringify(world)) as World
  assert.deepEqual(normalizeWorld(copy), world, "normalising twice changes nothing")
})

test("a player may found their nation on any unclaimed region they choose", () => {
  const world = quietWorld()
  const suggested = new Set(playerStartsOf(world))
  const pick = world.regions.find((region) => region.ownerId === null && !suggested.has(region.id))!
  const result = claimNation(world, "Chooser", pick.id)
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(result.region.id, pick.id)
  assert.equal(pick.ownerId, result.nation.id)
  assert.equal(pick.workers, 40)
  assert.equal(pick.soldiers, 28)
  assert.equal(pick.popMax, 68)
  assert.equal(homelandsOpen(world), playerSlotsFor(world.regions.length) - 1)

  const taken = claimNation(world, "Latecomer", pick.id)
  assert.equal(taken.ok, false, "someone else's homeland")
  if (!taken.ok) assert.match(taken.message, /already held by Chooser/)
  const botLand = world.regions.find((region) => region.ownerId === "ashen-compact")!
  assert.equal(claimNation(world, "Latecomer", botLand.id).ok, false, "bot land")
  assert.equal(claimNation(world, "Latecomer", 9999).ok, false, "unknown region")
  assert.equal(claimNation(world, "Latecomer", 1.5).ok, false, "not a region number")
  assert.equal(homelandsOpen(world), playerSlotsFor(world.regions.length) - 1, "failed claims use no slot")
})

test("only as many players as homeland slots, wherever they settle", () => {
  const world = quietWorld()
  const free = world.regions.filter((region) => region.ownerId === null)
  const slots = playerSlotsFor(world.regions.length)
  for (let i = 0; i < slots; i++) assert.ok(claimNation(world, `Player ${i + 1}`, free[i]!.id).ok)
  assert.equal(homelandsOpen(world), 0)
  const extra = claimNation(world, `Player ${slots + 1}`, free[slots]!.id)
  assert.equal(extra.ok, false)
})

// ---- alliance proposals ----------------------------------------------------------------------------------------------

function twoPlayers(): { world: World; a: Nation; b: Nation } {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm").nation
  const b = claim(world, "Beta Realm").nation
  return { world, a, b }
}

function runTicks(world: World, count: number): void {
  for (let i = 0; i < count; i++) advanceTick(world)
}

/** A orders an alliance with B, and the talks run their course. Returns the request that B now has to answer. */
function propose(world: World, from: Nation, to: Nation) {
  const accepted = acceptOrder(world, from.id, { type: "alliance", targetRegionId: -1, allyNationId: to.id, ticks: 60 })
  assert.ok(accepted.ok, accepted.message)
  runTicks(world, 4)
  const request = world.allianceRequests.find((r) => r.fromNationId === from.id && r.toNationId === to.id && r.status === "pending")
  assert.ok(request, "talks end with a proposal waiting for the other player")
  return request
}

/** True when the nation holds an alliance entry for the other. */
const alliedWith = (nation: Nation, other: Nation): boolean => nation.alliances.some((item) => item.nationId === other.id)

test("an alliance with a bot is still agreed when the talks end, without any prompt", () => {
  const world = quietWorld()
  const a = claim(world).nation
  const bot = world.nations.find((nation) => nation.isBot)!
  assert.ok(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: bot.id, ticks: 60 }).ok)
  runTicks(world, 4)
  assert.equal(alliedWith(a, bot), true)
  assert.equal(alliedWith(bot, a), true)
  assert.deepEqual(a.alliances, [{ nationId: bot.id, endsTick: world.tick + 60 }], "the alliance ends 60 ticks after it formed")
  assert.equal(world.allianceRequests.filter((r) => r.status === "pending").length, 0, "no prompt for a bot")
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text === `${a.name} and ${bot.name} are now allied for 60 ticks, until tick ${world.tick + 60}.`))
})

test("talks with another player end in a proposal that waits for an answer, and no alliance yet", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  assert.equal(a.alliances.length, 0)
  assert.equal(b.alliances.length, 0)
  assert.equal(slotsUsed(world, a.id), 0, "the proposer's slot is free again")
  assert.equal(request.expiresTick, world.tick + ALLIANCE_REQUEST_TTL_TICKS)

  const incoming = statusFor(world, b.id)!.allianceRequests
  assert.equal(incoming.length, 1)
  assert.equal(incoming[0]!.id, request.id)
  assert.equal(incoming[0]!.fromName, "Alpha Realm")
  assert.equal(statusFor(world, a.id)!.allianceRequests.length, 0, "the proposer is not asked")
  assert.equal(statusFor(world, a.id)!.proposals[0]!.toName, "Beta Realm")
  assert.ok(world.log.some((entry) => entry.audience === b.id && entry.text.includes("Alpha Realm proposes an alliance of 60 ticks")))
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text.includes("proposal of 60 ticks delivered")))
})

test("accepting forms the alliance on both sides, and allies cannot propose to each other again", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  const answer = respondToAllianceRequest(world, b.id, request.id, true)
  assert.ok(answer.ok, answer.message)
  assert.equal(request.status, "accepted")
  assert.deepEqual(a.alliances, [{ nationId: b.id, endsTick: world.tick + 60 }])
  assert.deepEqual(b.alliances, [{ nationId: a.id, endsTick: world.tick + 60 }])
  assert.deepEqual(statusFor(world, a.id)!.alliances, [{ name: "Beta Realm", endsTick: world.tick + 60 }])
  assert.deepEqual(statusFor(world, b.id)!.alliances, [{ name: "Alpha Realm", endsTick: world.tick + 60 }])
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text === `Alpha Realm and Beta Realm are now allied for 60 ticks, until tick ${world.tick + 60}.`))

  assert.match(allianceBlockReason(world, a.id, b.id) ?? "", /already allied with Beta Realm/)
  assert.match(allianceBlockReason(world, b.id, a.id) ?? "", /already allied with Alpha Realm/)
  const again = acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 60 })
  assert.equal(again.ok, false)
  assert.match(again.message, /already allied/)
})

test("declining changes nothing, and the proposer must wait out a cooldown that only applies in that direction", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  const none = respondToAllianceRequest(world, b.id, request.id, false)
  assert.ok(none.ok)
  assert.equal(request.status, "declined")
  assert.equal(a.alliances.length, 0)
  assert.equal(b.alliances.length, 0)
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text.includes("Beta Realm declined your alliance proposal")))

  const declinedAt = world.tick
  const blocked = acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 60 })
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /declined your last proposal/)
  assert.match(blocked.message, new RegExp(`tick ${declinedAt + ALLIANCE_COOLDOWN_TICKS}`))
  assert.equal(allianceBlockReason(world, b.id, a.id), null, "the other direction is not blocked")

  runTicks(world, ALLIANCE_COOLDOWN_TICKS - 1)
  assert.equal(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 60 }).ok, false)
  runTicks(world, 1)
  assert.equal(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 60 }).ok, true)
})

test("an unanswered proposal lapses without forming an alliance, then starts the same cooldown", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  runTicks(world, ALLIANCE_REQUEST_TTL_TICKS - 1)
  assert.equal(request.status, "pending")
  runTicks(world, 1)
  assert.equal(request.status, "expired")
  assert.equal(alliedWith(a, b), false)
  assert.equal(alliedWith(b, a), false)
  assert.equal(statusFor(world, b.id)!.allianceRequests.length, 0)
  assert.match(allianceBlockReason(world, a.id, b.id) ?? "", /never answered/)
  assert.equal(respondToAllianceRequest(world, b.id, request.id, true).ok, false, "too late to answer")
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text.includes("never answered")))
  // Old records are forgotten, which also ends the cooldown.
  runTicks(world, 70)
  assert.equal(world.allianceRequests.length, 0)
  assert.equal(allianceBlockReason(world, a.id, b.id), null)
})

test("only the addressed nation can answer, once, and nobody can pile proposals on one another", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  assert.equal(respondToAllianceRequest(world, a.id, request.id, true).ok, false, "the proposer cannot accept their own proposal")
  assert.equal(respondToAllianceRequest(world, "nobody", request.id, true).ok, false)
  assert.equal(respondToAllianceRequest(world, b.id, "r-missing", true).ok, false)
  assert.equal(request.status, "pending")

  assert.match(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 60 }).message, /still waiting/)
  assert.match(acceptOrder(world, b.id, { type: "alliance", targetRegionId: -1, allyNationId: a.id, ticks: 60 }).message, /already proposed/)

  assert.ok(respondToAllianceRequest(world, b.id, request.id, true).ok)
  assert.equal(respondToAllianceRequest(world, b.id, request.id, false).ok, false, "a second answer is refused")
  assert.equal(alliedWith(a, b), true, "and the first answer stands")
})

test("two nations proposing to each other at once agree without a prompt, and the second set of talks changes nothing", () => {
  const { world, a, b } = twoPlayers()
  giveSecondSlot(a)
  assert.ok(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 60 }).ok)
  assert.ok(acceptOrder(world, b.id, { type: "alliance", targetRegionId: -1, allyNationId: a.id, ticks: 60 }).ok)
  runTicks(world, 4)
  assert.equal(alliedWith(a, b), true)
  assert.equal(alliedWith(b, a), true)
  assert.equal(a.alliances.length, 1)
  assert.equal(b.alliances.length, 1)
  assert.equal(world.allianceRequests.filter((r) => r.status === "pending").length, 0, "no prompt is left behind")
  assert.equal(world.log.filter((entry) => entry.audience === "public" && entry.text.includes("are now allied")).length, 1)
})

test("old saves without any proposals gain an empty list, and proposals survive a JSON round trip", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  const copy = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.equal(copy.allianceRequests[0]!.id, request.id)
  assert.ok(respondToAllianceRequest(copy, b.id, request.id, true).ok)

  const legacy = JSON.parse(JSON.stringify(createWorld())) as Record<string, unknown>
  delete legacy.allianceRequests
  assert.deepEqual(normalizeWorld(legacy as unknown as World).allianceRequests, [])
})

test("alliances saved with a strength load as plain alliances", () => {
  const { world, a, b } = twoPlayers()
  const old = JSON.parse(JSON.stringify(world)) as World
  const [oldA, oldB] = [nationById(old, a.id)!, nationById(old, b.id)!]
  oldA.alliances = [{ nationId: b.id, strength: 70 }, { nationId: b.id, strength: 20 }] as unknown as Nation["alliances"]
  oldB.alliances = [{ nationId: a.id, strength: 70 }] as unknown as Nation["alliances"]
  const loaded = normalizeWorld(old)
  assert.deepEqual(nationById(loaded, a.id)!.alliances, [{ nationId: b.id, endsTick: loaded.tick + BOT_ALLIANCE_TICKS }], "the strength is dropped, the duplicate merged and an end given")
  assert.deepEqual(nationById(loaded, b.id)!.alliances, [{ nationId: a.id, endsTick: loaded.tick + BOT_ALLIANCE_TICKS }])
  assert.equal(JSON.stringify(loaded.nations).includes("strength"), false)
})

test("old saves without alliance lengths get the bot length, and keep any end they already have", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  const old = JSON.parse(JSON.stringify(world)) as World
  delete (old.allianceRequests.find((r) => r.id === request.id) as Partial<typeof request>).lengthTicks
  nationById(old, a.id)!.alliances = [{ nationId: b.id, endsTick: 500 }]
  const loaded = normalizeWorld(old)
  assert.equal(loaded.allianceRequests.find((r) => r.id === request.id)!.lengthTicks, BOT_ALLIANCE_TICKS)
  assert.equal(nationById(loaded, a.id)!.alliances[0]!.endsTick, 500)
})

test("bots do not pester a player with proposals while one is open or after a refusal", () => {
  const world = createWorld({ randomEvents: false })
  const player = claim(world, "Quiet Realm").nation
  const bot = world.nations.find((nation) => nation.isBot)!
  // Put the bot next to the player so that it has someone to propose to.
  const home = world.regions.find((region) => region.ownerId === player.id)!
  const next = regionById(world, home.neighbors.find((id) => regionById(world, id).ownerId === null)!)
  next.ownerId = bot.id

  const seen = new Set<string>()
  let pendingFromBot = 0
  for (let i = 0; i < 160; i++) {
    advanceTick(world)
    const open = world.allianceRequests.filter((r) => r.status === "pending" && r.fromNationId === bot.id && r.toNationId === player.id)
    pendingFromBot = Math.max(pendingFromBot, open.length)
    for (const r of world.allianceRequests) if (r.fromNationId === bot.id && r.toNationId === player.id) seen.add(r.id)
    // The player is away the whole time, or refuses everything that arrives.
    if (i % 2 === 0) for (const r of open) respondToAllianceRequest(world, player.id, r.id, false)
  }
  assert.ok(seen.size >= 1, "the bot did propose")
  assert.equal(pendingFromBot, 1, "never two open proposals from the same bot to the same player")
  assert.ok(seen.size <= Math.ceil(160 / (4 + ALLIANCE_COOLDOWN_TICKS)) + 1, `at most one proposal per cooldown (saw ${seen.size})`)
})

// ---- alliance length ---------------------------------------------------------------------------------------------------

test("an alliance order needs a whole number of ticks within the allowed range", () => {
  const bad: Record<string, number | undefined> = { missing: undefined, zero: 0, negative: -5, "too long": ALLIANCE_MAX_TICKS + 1, fractional: 2.5, "not a number": Number.NaN }
  for (const [label, ticks] of Object.entries(bad)) {
    const { world, a, b } = twoPlayers()
    const result = acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ...(ticks === undefined ? {} : { ticks }) })
    assert.equal(result.ok, false, label)
    assert.match(result.message, /how long the alliance lasts/, label)
    assert.equal(slotsUsed(world, a.id), 0, `${label}: nothing was started`)
  }
  for (const ticks of [ALLIANCE_MIN_TICKS, ALLIANCE_MAX_TICKS]) {
    const { world, a, b } = twoPlayers()
    assert.equal(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks }).ok, true, `${ticks} ticks`)
  }
})

test("the length travels with the proposal, and counts from the moment it is accepted", () => {
  const { world, a, b } = twoPlayers()
  assert.ok(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 45 }).ok)
  assert.equal(world.orders.find((order) => order.type === "alliance")!.amount, 45)
  assert.match(statusFor(world, a.id)!.orders[0]!.text, /alliance with Beta Realm for 45 ticks/)
  runTicks(world, 4)
  const request = world.allianceRequests.find((r) => r.status === "pending")!
  assert.equal(request.lengthTicks, 45)
  assert.equal(statusFor(world, b.id)!.allianceRequests[0]!.lengthTicks, 45)
  assert.ok(world.log.some((entry) => entry.audience === b.id && entry.text.includes("proposes an alliance of 45 ticks")))
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text.includes("proposal of 45 ticks delivered")))

  runTicks(world, 5) // the other player takes a while to answer
  const answered = world.tick
  const reply = respondToAllianceRequest(world, b.id, request.id, true)
  assert.ok(reply.ok)
  assert.match(reply.message, new RegExp(`45 ticks, until tick ${answered + 45}`))
  assert.equal(a.alliances[0]!.endsTick, answered + 45, "not from when the proposal was made")
  assert.equal(b.alliances[0]!.endsTick, answered + 45)
})

test("an alliance ends peacefully when its time is up, with a public log line, and leaves no cooldown", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  respondToAllianceRequest(world, b.id, request.id, true)
  const ends = a.alliances[0]!.endsTick
  runTicks(world, ends - world.tick - 1)
  assert.equal(alliedWith(a, b), true, "still allied on the last tick")
  assert.equal(world.log.some((entry) => entry.text.includes("run its course")), false)
  runTicks(world, 1)
  assert.equal(world.tick, ends)
  assert.equal(alliedWith(a, b), false)
  assert.equal(alliedWith(b, a), false)
  const ended = world.log.filter((entry) => entry.text.includes("run its course"))
  assert.equal(ended.length, 1)
  assert.equal(ended[0]!.audience, "public")
  assert.equal(ended[0]!.text, "The alliance between Alpha Realm and Beta Realm has run its course and ended peacefully.")
  assert.equal(world.log.some((entry) => entry.text.includes("is broken")), false, "an expiry is not a betrayal")
  assert.deepEqual(statusFor(world, a.id)!.alliances, [])
  assert.equal(allianceBlockReason(world, a.id, b.id), null, "they can agree a new alliance straight away")
  runTicks(world, 3)
  assert.equal(world.log.filter((entry) => entry.text.includes("run its course")).length, 1, "it ends only once")
})

test("each alliance runs on its own clock", () => {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm").nation
  const b = claim(world, "Beta Realm").nation
  const [x] = world.nations.filter((nation) => nation.isBot) as [Nation]
  ally(a, x, world.tick + 3)
  ally(a, b, world.tick + 6)
  runTicks(world, 2)
  assert.deepEqual(a.alliances.map((item) => item.nationId).sort(), [b.id, x.id].sort())
  runTicks(world, 1)
  assert.deepEqual(a.alliances.map((item) => item.nationId), [b.id])
  assert.deepEqual(x.alliances, [])
  runTicks(world, 3)
  assert.deepEqual(a.alliances, [])
})

test("when both nations propose at once the shorter alliance holds, and a bot accepts the length it is offered", () => {
  const { world, a, b } = twoPlayers()
  giveSecondSlot(a)
  assert.ok(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id, ticks: 30 }).ok)
  assert.ok(acceptOrder(world, b.id, { type: "alliance", targetRegionId: -1, allyNationId: a.id, ticks: 90 }).ok)
  runTicks(world, 4)
  assert.equal(a.alliances[0]!.endsTick, world.tick + 30)
  assert.equal(b.alliances[0]!.endsTick, world.tick + 30)

  const second = quietWorld()
  const p = claim(second).nation
  const bot = second.nations.find((nation) => nation.isBot)!
  assert.ok(acceptOrder(second, p.id, { type: "alliance", targetRegionId: -1, allyNationId: bot.id, ticks: 7 }).ok)
  runTicks(second, 4)
  assert.equal(p.alliances[0]!.endsTick, second.tick + 7)
  assert.equal(bot.alliances[0]!.endsTick, second.tick + 7)
  assert.ok(second.log.some((entry) => entry.audience === "public" && entry.text.includes("allied for 7 ticks")))
})

test("bots always propose alliances of 100 ticks", () => {
  assert.equal(BOT_ALLIANCE_TICKS, 100)
  const world = createWorld({ randomEvents: false })
  const player = claim(world, "Quiet Realm").nation
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  const home = world.regions.find((region) => region.ownerId === player.id)!
  const next = regionById(world, home.neighbors.find((id) => regionById(world, id).ownerId === null)!)
  next.ownerId = x.id
  let formed: number | undefined
  const lengths = new Set<number>()
  for (let i = 0; i < 120; i++) {
    advanceTick(world)
    for (const r of world.allianceRequests) if (r.fromNationId === x.id || r.fromNationId === y.id) lengths.add(r.lengthTicks)
    for (const order of world.orders) if (order.type === "alliance" && nationById(world, order.nationId)?.isBot) lengths.add(order.amount ?? -1)
    if (formed === undefined && alliedWith(x, y)) {
      formed = world.tick
      assert.equal(x.alliances.find((item) => item.nationId === y.id)!.endsTick, world.tick + 100, "bot to bot")
    }
  }
  assert.notEqual(formed, undefined, "the bots allied")
  assert.ok(lengths.size >= 1)
  assert.deepEqual([...lengths], [100], "every bot proposal and order, to a bot or a player, is 100 ticks long")
})

test("an alliance that is about to run out does not hold up the all-allied ending", () => {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm").nation
  const b = claim(world, "Beta Realm").nation
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  const all = [a, b, x, y]
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) ally(all[i]!, all[j]!)
  ally(a, b, world.tick + 1)
  runTicks(world, 1)
  assert.equal(alliedWith(a, b), false)
  assert.equal(world.gameOver, undefined, "the pair lapsed in the same tick the ending was checked")
})

// ---- attacking an ally ------------------------------------------------------------------------------------------------

/** Two player nations side by side: A holds two regions and plenty of soldiers, B holds the region next to A's home. */
function neighbours() {
  const { world, a, b } = twoPlayers()
  const homeA = world.regions.find((region) => region.ownerId === a.id)!
  for (const region of world.regions) if (region.ownerId === b.id) region.ownerId = null
  const free = (id: number) => regionById(world, id).ownerId === null
  const border = regionById(world, homeA.neighbors.find(free)!)
  border.ownerId = b.id
  const second = regionById(world, homeA.neighbors.find((id) => id !== border.id && free(id))!)
  second.ownerId = a.id
  homeA.soldiers = 40
  for (const region of world.regions) region.morale = 60
  giveSecondSlot(a) // two attacks in a row need two open slots
  refreshSkill(world, a)
  return { world, a, b, homeA, second, border }
}

const attackOn = (world: World, a: Nation, from: Region, target: Region, soldiers = 10) =>
  acceptOrder(world, a.id, { type: "attack", fromRegionId: from.id, targetRegionId: target.id, soldiers })

test("attacking an ally breaks the alliance on both sides and costs every region of the attacker 10 morale", () => {
  const { world, a, b, homeA, second, border } = neighbours()
  ally(a, b)
  const other = regionById(world, world.regions.find((region) => region.ownerId === null)!.id)
  other.ownerId = b.id // a second region of B's, far from the fight
  const result = attackOn(world, a, homeA, border)
  assert.ok(result.ok, result.message)

  assert.equal(ALLY_ATTACK_MORALE_PENALTY, 10)
  assert.equal(alliedWith(a, b), false)
  assert.equal(alliedWith(b, a), false)
  assert.equal(homeA.morale, 50)
  assert.equal(second.morale, 50, "every region of the attacker, not only the one that sent soldiers")
  assert.equal(border.morale, 60, "the victim's regions are untouched")
  assert.equal(other.morale, 60)
  assert.equal(result.ok && result.order.morale, 50, "the army marches with the lowered morale")

  const broken = world.log.filter((entry) => entry.text.includes("is broken"))
  assert.equal(broken.length, 1)
  assert.equal(broken[0]!.audience, "public", "everyone sees an alliance break")
  assert.equal(broken[0]!.text, `The alliance between Alpha Realm and Beta Realm is broken: Alpha Realm attacked Beta Realm at ${border.name} (region ${border.id}).`)
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text.includes("costs every region of Alpha Realm 10 morale")))
  assert.equal(world.log.some((entry) => entry.audience === b.id && entry.text.includes("costs every region")), false, "the penalty note is the attacker's own")
})

test("morale never drops below zero, and attacking a non-ally costs nothing", () => {
  const { world, a, b, homeA, second, border } = neighbours()
  ally(a, b)
  homeA.morale = 3
  second.morale = 0
  assert.ok(attackOn(world, a, homeA, border).ok)
  assert.equal(homeA.morale, 0)
  assert.equal(second.morale, 0)

  // The alliance is gone now, so a second attack is an ordinary one.
  assert.ok(attackOn(world, a, homeA, border, 5).ok)
  assert.equal(world.log.filter((entry) => entry.text.includes("is broken")).length, 1, "an alliance breaks only once")

  const stranger = neighbours()
  assert.ok(attackOn(stranger.world, stranger.a, stranger.homeA, stranger.border).ok)
  assert.equal(stranger.homeA.morale, 60)
  assert.equal(stranger.second.morale, 60)
  assert.equal(stranger.world.log.some((entry) => entry.text.includes("is broken")), false)
})

test("an attack that is refused neither breaks the alliance nor costs morale", () => {
  const { world, a, b, homeA, second, border } = neighbours()
  ally(a, b)
  assert.equal(attackOn(world, a, homeA, border, 0).ok, false, "no soldiers")
  assert.equal(attackOn(world, a, homeA, border, 999).ok, false, "more soldiers than the region has")
  assert.equal(attackOn(world, a, homeA, second).ok, false, "a region of its own")
  assert.equal(alliedWith(a, b), true)
  assert.equal(homeA.morale, 60)
  assert.equal(second.morale, 60)
  assert.equal(world.log.some((entry) => entry.text.includes("is broken")), false)
})

test("ex-allies can talk again straight away, because breaking an alliance starts no cooldown", () => {
  const { world, a, b, homeA, border } = neighbours()
  ally(a, b)
  assert.ok(attackOn(world, a, homeA, border).ok)
  assert.equal(allianceBlockReason(world, a.id, b.id), null)
  assert.equal(allianceBlockReason(world, b.id, a.id), null)
})

test("bots keep faith with their allies and never attack them", () => {
  const world = quietWorld()
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  x.wealth = 1000
  const home = world.regions.find((region) => region.ownerId === x.id)!
  const next = regionById(world, home.neighbors.find((id) => regionById(world, id).ownerId === null) ?? home.neighbors[0]!)
  next.ownerId = y.id
  next.soldiers = 1
  home.soldiers = 80
  for (const region of world.regions) region.resources.food = 9999 // well fed, so the bot has nothing better to do
  const before = botIntent(world, x.id)
  assert.equal(before?.type === "attack" && before.targetRegionId === next.id, true, "an unallied neighbour with a weak garrison is attacked")
  ally(x, y)
  const after = botIntent(world, x.id)
  assert.equal(after?.type === "attack" && after.targetRegionId === next.id, false, "but not once it is an ally")
})

// ---- the end of the game ---------------------------------------------------------------------------------------------

/** Reads the ending through a function, so TypeScript does not remember an earlier assertion that it was unset. */
const gameOverOf = (world: World) => world.gameOver

/** Hands every region held by `others` to `winner`, which leaves the others wiped out. */
function wipeOut(world: World, winner: Nation, others: Nation[]): void {
  const gone = new Set(others.map((nation) => nation.id))
  for (const region of world.regions) if (region.ownerId && gone.has(region.ownerId)) region.ownerId = winner.id
}

function ally(a: Nation, b: Nation, endsTick = 1_000_000): void {
  a.alliances = a.alliances.filter((item) => item.nationId !== b.id).concat({ nationId: b.id, endsTick })
  b.alliances = b.alliances.filter((item) => item.nationId !== a.id).concat({ nationId: a.id, endsTick })
}

test("the game ends when one nation remains, and only that nation is told it won", () => {
  const world = quietWorld()
  const player = claim(world, "Last Realm").nation
  const bots = world.nations.filter((nation) => nation.isBot)
  runTicks(world, 3)
  assert.equal(world.gameOver, undefined, "not over while several nations hold land")
  wipeOut(world, player, bots)
  runTicks(world, 1)
  assert.deepEqual(world.gameOver, { tick: world.tick, reason: "last-standing", winnerNationId: player.id })

  assert.ok(world.log.some((entry) => entry.audience === player.id && entry.text.startsWith("Victory!")))
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text.startsWith("The game has ended")))
  assert.equal(world.log.filter((entry) => entry.text.includes("Victory")).every((entry) => entry.audience === player.id), true, "victory is private")
  assert.equal(endingFor(world, player.id)?.won, true)
  assert.equal(endingFor(world, bots[0]!.id)?.won, false)
  assert.equal(endingFor(world, null)?.won, false)
  assert.equal(JSON.stringify(endingFor(world, null)).includes(player.id), false, "nobody else is told who won")
})

test("a finished game is frozen: no ticks, orders, answers or new nations", () => {
  const world = quietWorld()
  const player = claim(world, "Last Realm").nation
  wipeOut(world, player, world.nations.filter((nation) => nation.isBot))
  runTicks(world, 1)
  const tick = world.tick
  const before = JSON.stringify(world)
  runTicks(world, 5)
  assert.equal(JSON.stringify(world), before, "nothing changes any more")
  assert.equal(world.tick, tick)
  const home = world.regions.find((region) => region.ownerId === player.id)!
  const order = acceptOrder(world, player.id, { type: "develop", targetRegionId: home.id, workers: 5, focus: "farm" })
  assert.equal(order.ok, false)
  assert.match(order.message, /has ended/)
  assert.match(claimNation(world, "Latecomer").ok ? "" : (claimNation(world, "Latecomer") as { message: string }).message, /has ended/)
  assert.match(respondToAllianceRequest(world, player.id, "r1", true).message, /has ended/)
})

test("the winner can be a bot, and then nobody is told they won", () => {
  const world = quietWorld()
  const player = claim(world, "Doomed Realm").nation
  const [first, second] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  wipeOut(world, first, [player, second])
  runTicks(world, 1)
  assert.equal(gameOverOf(world)?.winnerNationId, first.id)
  assert.equal(endingFor(world, player.id)?.won, false)
  assert.equal(world.log.some((entry) => entry.audience === player.id && entry.text.includes("Victory")), false)
})

test("nothing can end before a player has founded a nation", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  const [first, second] = world.nations as [Nation, Nation]
  wipeOut(world, first, [second])
  runTicks(world, 3)
  assert.equal(world.gameOver, undefined)
})

test("the game also ends when every surviving nation is allied with every other, and the richest wins", () => {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm").nation
  const b = claim(world, "Beta Realm").nation
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  const all = [a, b, x, y]
  a.wealth = 500
  b.wealth = 900
  x.wealth = 1500 // a bot can be the richest too
  y.wealth = 100
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) ally(all[i]!, all[j]!)
  a.alliances = a.alliances.filter((item) => item.nationId !== b.id) // one pair is missing
  b.alliances = b.alliances.filter((item) => item.nationId !== a.id)
  runTicks(world, 2)
  assert.equal(world.gameOver, undefined, "one missing pair is enough to keep playing")
  a.alliances.push({ nationId: b.id, endsTick: 1_000_000 }) // and an alliance that only one side holds is not enough either
  runTicks(world, 1)
  assert.equal(world.gameOver, undefined)
  b.alliances.push({ nationId: a.id, endsTick: 1_000_000 })
  runTicks(world, 1)
  assert.equal(gameOverOf(world)?.reason, "all-allied")
  assert.equal(gameOverOf(world)?.winnerNationId, x.id, "the wealthiest nation wins")
  assert.equal(endingFor(world, x.id)?.won, true)
  assert.equal(endingFor(world, b.id)?.won, false)
  assert.equal(world.log.filter((entry) => entry.text.includes("Victory")).length, 1)
})

test("wiped-out nations do not hold up an all-allied ending, and the game goes on until the last pair agrees", () => {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm").nation
  const b = claim(world, "Beta Realm").nation
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  wipeOut(world, x, [y]) // y is gone and has no alliances at all
  ally(a, x)
  ally(b, x)
  runTicks(world, 2)
  assert.equal(world.gameOver, undefined, "a and b are not allied with each other")

  // b says no: nothing changes and the game goes on.
  const refused = propose(world, a, b)
  assert.ok(respondToAllianceRequest(world, b.id, refused.id, false).ok)
  runTicks(world, 1)
  assert.equal(world.gameOver, undefined)

  // Once they agree, the dead nation y is ignored and the game ends.
  runTicks(world, ALLIANCE_COOLDOWN_TICKS)
  const accepted = propose(world, a, b)
  assert.ok(respondToAllianceRequest(world, b.id, accepted.id, true).ok)
  runTicks(world, 1)
  assert.equal(gameOverOf(world)?.reason, "all-allied")
})

test("an old save without an ending, and a finished game, both survive a JSON round trip", () => {
  const world = quietWorld()
  const player = claim(world, "Last Realm").nation
  assert.equal(normalizeWorld(JSON.parse(JSON.stringify(world)) as World).gameOver, undefined)
  wipeOut(world, player, world.nations.filter((nation) => nation.isBot))
  runTicks(world, 1)
  const copy = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.deepEqual(copy.gameOver, world.gameOver)
  runTicks(copy, 3)
  assert.equal(copy.tick, world.tick)
})

test("the two bot realms ally with each other on their own, and renew the alliance when it runs out", () => {
  const world = createWorld({ randomEvents: false })
  claim(world, "Observer Realm")
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  let formed = 0
  let lapsed = 0
  let was = false
  for (let i = 0; i < 700 && world.gameOver === undefined; i++) {
    advanceTick(world)
    const now = alliedWith(x, y)
    if (now && !was) formed++
    if (!now && was) lapsed++
    assert.equal(now, alliedWith(y, x), "both sides always agree")
    was = now
  }
  assert.ok(formed >= 2, `the bots allied, and again after the first alliance ended (formed ${formed} times)`)
  assert.ok(lapsed >= 1, "an alliance did end")
})

// ---- trade ---------------------------------------------------------------------------------------------------------

function trade(world: World, nationId: string, wealth: unknown, unit: unknown, targetRegionId = -1) {
  return acceptOrder(world, nationId, { type: "trade", targetRegionId, wealth: wealth as number, unit: unit as "ore" })
}

function untilDone(world: World, order: { resolvesAtTick: number }): void {
  while (world.tick < order.resolvesAtTick) advanceTick(world)
}

test("trade only accepts wealth in multiples of 10, and a refused trade changes nothing", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  nation.wealth = 500
  const stock = region.resources.ore
  const untouched = (): void => {
    assert.equal(nation.wealth, 500, "no wealth is taken")
    assert.equal(slotsUsed(world, nation.id), 0, "no slot is used")
    assert.equal(region.resources.ore, stock)
  }

  for (const bad of [15, 5, 1, 101, 12.5, 0.5, 99.99, -15]) {
    const refused = trade(world, nation.id, bad, "ore")
    assert.equal(refused.ok, false, String(bad))
    assert.match(refused.message, /multiple of 10/, String(bad))
    untouched()
  }
  for (const small of [0, -10, -100]) {
    const refused = trade(world, nation.id, small, "ore")
    assert.equal(refused.ok, false, String(small))
    assert.match(refused.message, /at least 10/, String(small))
    untouched()
  }
  for (const missing of [undefined, Number.NaN, Number.POSITIVE_INFINITY, "100"]) {
    const refused = trade(world, nation.id, missing, "ore")
    assert.equal(refused.ok, false, String(missing))
    assert.match(refused.message, /amount of wealth/, String(missing))
    untouched()
  }
  for (const unit of [undefined, "wealth", "gold", "worker", "", null]) {
    const refused = trade(world, nation.id, 100, unit)
    assert.equal(refused.ok, false, String(unit))
    assert.match(refused.message, /something to buy/, String(unit))
    untouched()
  }
  assert.equal(trade(world, nation.id, 10, "ore").ok, true, "10 is the smallest trade")
})

test("trade turns wealth into resources at 10 to 1, taking the wealth now and delivering a few ticks later", () => {
  assert.equal(TRADE_WEALTH_PER_UNIT, 10)
  for (const kind of ["food", "timber", "ore", "stone"] as const) {
    const world = quietWorld()
    const { nation, region } = claim(world)
    nation.wealth = 1000
    const before = region.resources[kind]
    const bought = trade(world, nation.id, 250, kind)
    assert.ok(bought.ok, bought.ok ? "" : bought.message)
    assert.equal(nation.wealth, 750, `${kind}: the price is paid up front`)
    assert.equal(region.resources[kind], before, `${kind}: nothing has arrived yet`)
    assert.equal(slotsUsed(world, nation.id), 1)
    assert.equal(bought.order.duration, TRADE_TICKS)
    assert.match(bought.message, new RegExp(`Trade 250 wealth for 25 ${kind} delivered to ${region.name}`))

    untilDone(world, bought.order)
    assert.equal(region.resources[kind], before + 25, `${kind}: 250 wealth bought 25`)
    assert.equal(nation.wealth, 750, `${kind}: nothing more is charged`)
    assert.equal(slotsUsed(world, nation.id), 0, "the slot is free again")
    const entry = world.log.filter((line) => line.audience === nation.id).at(-1)!
    assert.match(entry.text, new RegExp(`Bought 25 ${kind} for 250 wealth, delivered to ${region.name}`))
  }
})

test("trade is refused when the nation cannot pay", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  nation.wealth = 90
  const refused = trade(world, nation.id, 100, "food")
  assert.equal(refused.ok, false)
  assert.match(refused.message, /You have 90 wealth, not 100/)
  assert.equal(nation.wealth, 90)
  const exact = trade(world, nation.id, 90, "food")
  assert.ok(exact.ok)
  assert.equal(nation.wealth, 0, "spending everything is allowed")
  giveSecondSlot(nation)
  assert.equal(trade(world, nation.id, 10, "food").ok, false, "and there is nothing left to spend twice")
  assert.equal(region.resources.food >= 0, true)
})

test("trade goes to the region named, or to the nation's first region, and never to land it does not own", () => {
  const world = quietWorld()
  const { nation, a, b } = twoOwnedRegions(world)
  nation.wealth = 1000
  nation.max_regions = 6
  const first = world.regions.find((region) => region.ownerId === nation.id)!
  const other = first.id === a.id ? b : a
  const base = { first: first.resources.timber, other: other.resources.timber }

  const named = trade(world, nation.id, 100, "timber", other.id)
  assert.ok(named.ok)
  assert.equal(named.order.targetRegionId, other.id)
  const unnamed = trade(world, nation.id, 200, "timber")
  assert.ok(unnamed.ok)
  assert.equal(unnamed.order.targetRegionId, first.id, "no region named: the first one held")
  untilDone(world, named.order)
  assert.equal(other.resources.timber, base.other + 10)
  assert.equal(first.resources.timber, base.first + 20)

  const stranger = world.regions.find((region) => region.ownerId === null)!
  const wealthBefore = nation.wealth
  assert.match(trade(world, nation.id, 100, "timber", stranger.id).message, /not yours/)
  assert.match(trade(world, nation.id, 100, "timber", 9999).message, /Unknown region/)
  assert.equal(nation.wealth, wealthBefore, "refused trades are free")

  const landless = quietWorld()
  const { nation: homeless } = claim(landless)
  homeless.wealth = 100
  for (const region of landless.regions) if (region.ownerId === homeless.id) region.ownerId = null
  assert.match(trade(landless, homeless.id, 100, "ore").message, /no region to receive/)
})

test("bought workers and soldiers need room, keep it reserved while they travel, and arrive as raw recruits", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  nation.wealth = 10_000
  giveSecondSlot(nation)
  nation.max_regions = 6

  region.popMax = region.workers + region.soldiers
  const full = trade(world, nation.id, 100, "workers", region.id)
  assert.equal(full.ok, false)
  assert.match(full.message, /is full/)
  assert.equal(nation.wealth, 10_000)

  region.popMax = region.workers + region.soldiers + 12
  const tooMany = trade(world, nation.id, 130, "soldiers", region.id)
  assert.equal(tooMany.ok, false)
  assert.match(tooMany.message, /room for only 12 more people.*at most 120 wealth/)

  const before = { workers: region.workers, soldiers: region.soldiers, training: region.training }
  const first = trade(world, nation.id, 70, "soldiers", region.id)
  assert.ok(first.ok, first.ok ? "" : first.message)
  const second = trade(world, nation.id, 60, "workers", region.id)
  assert.equal(second.ok, false, "7 of the 12 places are already spoken for")
  assert.match(second.message, /room for only 5 more people/)
  assert.equal(trade(world, nation.id, 50, "workers", region.id).ok, true, "the last 5 places can still be bought")
  assert.equal(nation.wealth, 10_000 - 70 - 50)

  untilDone(world, first.order)
  assert.equal(region.soldiers, before.soldiers + 7)
  assert.equal(region.workers, before.workers + 5)
  assert.equal(region.training, trainingAfterEnlist(before.soldiers, before.training, 7), "purchased soldiers join at basic training")
  assert.ok(region.training < before.training)
  assert.equal(region.workers + region.soldiers, region.popMax, "exactly full, never over")
})

test("a trade whose region is lost before delivery is paid back in full, and is told so privately", () => {
  const world = quietWorld()
  const { nation, a, b } = twoOwnedRegions(world)
  nation.wealth = 400
  const bought = trade(world, nation.id, 300, "ore", b.id)
  assert.ok(bought.ok)
  assert.equal(nation.wealth, 100)
  b.ownerId = null
  advanceTick(world)
  assert.equal(nation.wealth, 400, "the whole price returns")
  assert.equal(slotsUsed(world, nation.id), 0)
  assert.equal(b.resources.ore >= 0, true)
  const entry = world.log.filter((line) => line.audience === nation.id).at(-1)!
  assert.match(entry.text, /interrupted\. 300 wealth refunded/)
  assert.equal(world.log.some((line) => line.audience === "public" && /refunded/.test(line.text)), false)
  assert.equal(a.ownerId, nation.id)
})

test("if the room for bought people has gone by the time they arrive, the rest is refunded", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  nation.wealth = 500
  region.popMax = region.workers + region.soldiers + 10
  const bought = trade(world, nation.id, 100, "workers", region.id)
  assert.ok(bought.ok)
  region.popMax = region.workers + region.soldiers + 4
  const workers = region.workers
  untilDone(world, bought.order)
  assert.equal(region.workers, workers + 4, "only 4 fitted")
  assert.equal(nation.wealth, 500 - 100 + 60, "the 6 that did not are paid back")
  const entry = world.log.filter((line) => line.audience === nation.id).at(-1)!
  assert.match(entry.text, /Bought 4 workers for 40 wealth/)
  assert.match(entry.text, /60 wealth refunded/)
})

test("trade uses an action slot, shows in the status line, and survives a save and reload", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  nation.wealth = 300
  assert.ok(acceptOrder(world, nation.id, { type: "mine", targetRegionId: region.id, workers: 2, focus: "ore" }).ok, "one of the two slots is already busy")
  const bought = trade(world, nation.id, 100, "stone", region.id)
  assert.ok(bought.ok)
  assert.equal(trade(world, nation.id, 100, "stone", region.id).ok, false, "both slots are busy")
  assert.ok(statusFor(world, nation.id)!.orders.some((order) => new RegExp(`trade 100 wealth for 10 stone at ${region.name}`).test(order.text)))

  const reloaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  const stone = regionById(reloaded, region.id).resources.stone
  untilDone(reloaded, bought.order)
  assert.equal(regionById(reloaded, region.id).resources.stone, stone + 10)
  assert.equal(nationById(reloaded, nation.id)!.wealth, 200)
})

test("spending on trade lowers wealth, and wealth still decides the all-allied winner", () => {
  const world = quietWorld()
  const { nation } = claim(world)
  const start = nation.wealth
  nation.wealth = start + 500
  const bought = trade(world, nation.id, 500, "food")
  assert.ok(bought.ok)
  assert.equal(nation.wealth, start, "wealth is the score, and buying spends it")
})

test("a longer path costs more ticks to cross, and a standard-length path costs its terrain cost", () => {
  const regions: Region[] = [
    { id: 0, x: 0, y: 0, terrain: "plains", neighbors: [1, 2], ownerId: "n" },
    { id: 1, x: PATH_LENGTH_UNIT, y: 0, terrain: "plains", neighbors: [0], ownerId: null },
    { id: 2, x: 0, y: PATH_LENGTH_UNIT * 3, terrain: "plains", neighbors: [0], ownerId: null },
  ] as unknown as Region[]
  assert.equal(pathLength(regions[0]!, regions[2]!), PATH_LENGTH_UNIT * 3)
  assert.equal(movementCost(regions, 0, 1, "n", true), 1, "a standard path into plains costs 1")
  assert.equal(movementCost(regions, 0, 2, "n", true), 3, "a path three times as long costs three times as much")
  assert.ok(travelDuration(3, 40, "clear", "soldiers") > travelDuration(1, 40, "clear", "soldiers"))
  regions[1]!.terrain = "mountains"
  assert.equal(movementCost(regions, 0, 1, "n", true), 3, "terrain and length multiply")
})

test("moves and attacks take longer over a longer path", () => {
  const near = neighboursAt(PATH_LENGTH_UNIT)
  const far = neighboursAt(PATH_LENGTH_UNIT * 4)
  const a = attackOn(near.world, near.a, near.homeA, near.border)
  const b = attackOn(far.world, far.a, far.homeA, far.border)
  assert.ok(a.ok && b.ok)
  assert.ok(b.order.resolvesAtTick - far.world.tick > a.order.resolvesAtTick - near.world.tick)
  const cost = (message: string) => Number(/Path cost ([\d.]+)\./.exec(message)![1])
  assert.equal(cost(b.message) / cost(a.message), 4, "the cost scales with the path length")
})

function neighboursAt(length: number) {
  const n = neighbours()
  n.border.x = n.homeA.x + length
  n.border.y = n.homeA.y
  return n
}

test("old saves lose their wars and skirmishes, and conflicts no longer name nations", () => {
  const world = quietWorld()
  const region = world.regions[0]!
  const old = JSON.parse(JSON.stringify(world)) as World
  ;(old.conflicts as unknown[]).push(
    { id: "c1", kind: "war", regionId: region.id, intensity: 50, attackerId: "a", defenderId: "b" },
    { id: "c2", kind: "skirmish", regionId: region.id, intensity: 20, attackerId: "a", defenderId: null },
    { id: "c3", kind: "riot", regionId: region.id, intensity: 30, attackerId: null, defenderId: "b" },
  )
  const loaded = normalizeWorld(old)
  assert.deepEqual(loaded.conflicts, [{ id: "c3", kind: "riot", regionId: region.id, intensity: 30 }])
})

// ---- rain, farmers and settling -------------------------------------------

test("each tick of rain adds 5 points of farmability, up to full, and other weather adds none", () => {
  assert.equal(RAIN_FARMABILITY_GAIN, 0.05)
  const world = createWorld({ seed: 21, randomEvents: true, botsEnabled: false, populationGrowth: false })
  world.regions[0]!.farmability = 0.99 // close enough to the top to hit the ceiling
  let rainy = 0
  let capped = 0
  for (let t = 0; t < 80; t++) {
    const before = world.regions.map((region) => region.farmability)
    advanceTick(world)
    world.regions.forEach((region, i) => {
      if (region.condition === "rain") {
        rainy += 1
        const expected = Math.min(1, before[i]! + RAIN_FARMABILITY_GAIN + (world.tick % FARMABILITY_REGROW_TICKS === 0 ? FARMABILITY_REGROWTH : 0))
        if (expected === 1) capped += 1
        assert.ok(Math.abs(region.farmability - expected) < 1e-9, `region ${region.id} tick ${world.tick}: ${before[i]} to ${region.farmability}`)
      } else if (region.condition === "storm" || region.condition === "snow") {
        return // storms and snow take land away: see the next test
      } else {
        const expected = world.tick % FARMABILITY_REGROW_TICKS === 0 ? Math.min(1, before[i]! + FARMABILITY_REGROWTH) : before[i]!
        assert.ok(Math.abs(region.farmability - expected) < 1e-9, "no rain, no change except the regular regrowth")
      }
    })
  }
  assert.ok(rainy > 50, `it rained often enough to test (${rainy})`)
  assert.ok(capped > 0, "the ceiling was reached")
  assert.ok(world.regions.every((region) => region.farmability <= 1))
})

test("each tick of storm takes 5 points of farmability and each tick of snow 10, never below zero, and nothing else does", () => {
  assert.equal(STORM_FARMABILITY_LOSS, 5)
  assert.equal(SNOW_FARMABILITY_LOSS, 10)
  const loss = { storm: STORM_FARMABILITY_LOSS, snow: SNOW_FARMABILITY_LOSS } as const
  for (const kind of ["storm", "snow"] as const) {
    const world = createWorld({ seed: kind === "storm" ? 21 : 7, randomEvents: true, botsEnabled: false, populationGrowth: false })
    let seen = 0
    let floored = 0
    for (let t = 0; t < 600 && seen < 60; t++) {
      for (const region of world.regions) if (region.id % 2 === 0) region.farmability = 0.03 // so that some reach the floor
      const before = world.regions.map((region) => region.farmability)
      advanceTick(world)
      world.regions.forEach((region, i) => {
        if (region.condition !== kind) return
        seen += 1
        // The regular regrowth comes first in a tick, then the weather.
        const grown = Math.min(1, before[i]! + (world.tick % FARMABILITY_REGROW_TICKS === 0 ? FARMABILITY_REGROWTH : 0))
        if (grown - loss[kind] / 100 < 0) floored += 1
        const expected = Math.max(0, grown - loss[kind] / 100)
        assert.ok(Math.abs(region.farmability - expected) < 1e-9, `${kind} in region ${region.id} tick ${world.tick}: ${before[i]} to ${region.farmability}`)
        assert.ok(region.farmability >= 0)
      })
    }
    assert.ok(seen >= 30, `${kind} came often enough to test (${seen})`)
    assert.ok(floored > 0, `the floor was reached in ${kind}`)
  }
})

test("a region at or below freezing has a 25% chance of snow each tick, and a warmer one has none", () => {
  assert.equal(SNOW_CHANCE, 0.25)
  const world = createWorld({ seed: 5, randomEvents: true, botsEnabled: false, populationGrowth: false })
  let cold = 0
  let snowy = 0
  for (let t = 0; t < 4000; t++) {
    // Hold half the regions well below freezing and half at 15 degrees, so the one-degree drift cannot change which is which.
    for (const region of world.regions) region.temperature = region.id % 2 === 0 ? -5 : 15
    applyEnvironment(world)
    world.tick += 1
    for (const region of world.regions) {
      if (region.id % 2 === 0) {
        cold += 1
        if (region.condition === "snow") snowy += 1
      } else {
        assert.notEqual(region.condition, "snow", "no snow when it is above freezing")
      }
    }
  }
  const share = snowy / cold
  assert.ok(share > 0.22 && share < 0.28, `about a quarter of freezing ticks had snow (${share.toFixed(3)} of ${cold})`)
})

test("workers away on a job still count towards the village on the map, travellers do not", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  Object.assign(region, { workers: 45, soldiers: 25, farmers: 0, farmability: 0.8, temperature: 20, condition: "clear" })
  const marks = () => publicMap(world).regions[region.id]!.marks
  assert.deepEqual([marks().village, marks().castle], [true, true])

  // 30 of the 45 go to work: 15 are left standing in the region, but the village stays (and the castle never needed workers).
  const accepted = acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 30, focus: "farm" })
  assert.equal(accepted.ok, true, accepted.message)
  assert.equal(region.workers, 15)
  assert.deepEqual([marks().village, marks().castle], [true, true], "workers on a job still count")

  // Without the order they would not: the same numbers with the workers simply absent.
  assert.deepEqual(regionMarks({ workers: 15, soldiers: 25, farmers: 0, defense: 0 }), { village: false, castle: true, farmhouse: false, fortified: false })

  // The job counts only while it runs, and only for the region it is at.
  const other = world.regions.find((candidate) => candidate.id !== region.id)!
  other.workers = 5
  assert.equal(publicMap(world).regions[other.id]!.marks.village, false)
  world.orders.length = 0
  assert.equal(marks().village, false, "with the order gone and the workers not back, nothing is counted")
})

test("every region starts with 1 to 5 farmers on top of its workers, and they count as population", () => {
  for (const seed of [1, 2, 3]) {
    const world = createWorld({ seed, regionCount: 60 })
    assert.ok(world.regions.every((region) => region.farmers >= 1 && region.farmers <= 5))
    assert.ok(new Set(world.regions.map((region) => region.farmers)).size >= 4, "the numbers vary")
    for (const region of world.regions) assert.equal(populationOf(region), region.workers + region.soldiers + region.farmers)
  }
  const world = quietWorld()
  const { nation, region } = claim(world)
  region.farmers = 7
  assert.equal(nationSize(world, nation.id).population, region.workers + region.soldiers + 7)
  assert.equal(buildInfo(world, nation.id)!.ownRegions[0]!.farmers, 7)
})

test("harvest comes every so many ticks, sooner with more farmers: 5 farmers 20 ticks, 10 farmers 18", () => {
  assert.equal(harvestInterval(0), null, "no farmers, no harvest")
  assert.equal(harvestInterval(5), 20)
  assert.equal(harvestInterval(10), 18)
  assert.equal(harvestInterval(15), 16, "every 5 farmers take 2 ticks off")
  assert.equal(harvestInterval(20), 14)
  assert.equal(harvestInterval(1), 22, "21.6 rounds up")
  assert.equal(harvestInterval(50), HARVEST_MIN_TICKS, "bottoms out at the minimum")
  assert.equal(harvestInterval(500), HARVEST_MIN_TICKS)
  for (let f = 1; f < 80; f++) assert.ok(harvestInterval(f + 1)! <= harvestInterval(f)!, "more farmers never slow it")
  assert.equal(FARMER_HARVEST_FOOD, 20)
  assert.ok(Math.abs(FARMER_HARVEST_FARMABILITY - 0.02) < 1e-12, "2 points")
})

test("a region harvests 20 food and 2 points of farmability on schedule, however many farmers it has", () => {
  for (const farmers of [1, 5, 10, 30]) {
    const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
    const { region } = claim(world)
    Object.assign(region, { workers: 30, soldiers: 10, farmers, popMax: 40 + farmers, morale: 100, health: 100, farmability: 0.5, farmProgress: 0 })
    const every = harvestInterval(farmers)!
    const upkeep = foodUpkeep(populationOf(region))
    const harvests: number[] = []
    for (let t = 1; t <= every * 3; t++) {
      region.resources.food = 100
      region.farmability = 0.5 // hold the land still, so only the schedule is tested
      advanceTick(world)
      if (region.resources.food - 100 + upkeep === FARMER_HARVEST_FOOD) harvests.push(t)
      else assert.equal(region.resources.food, 100 - upkeep, `tick ${t} (${farmers} farmers): nothing between harvests`)
    }
    assert.deepEqual(harvests, [every, every * 2, every * 3], `${farmers} farmers: 20 food every ${every} ticks`)
  }
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 30, soldiers: 10, farmers: 5, popMax: 45, morale: 100, health: 100, farmability: 0.5, farmProgress: 19 })
  advanceTick(world)
  assert.ok(Math.abs(region.farmability - 0.48) < 1e-9, `the harvest wears 2 points (0.5 to ${region.farmability})`)
  assert.equal(region.farmProgress, 0, "and the wait starts again")
})

test("farmers wait while the land has no farmability, and harvest the moment it has some", () => {
  const world = withoutFarmers(createWorld({ seed: 5, randomEvents: false, botsEnabled: false }))
  const { region } = claim(world)
  Object.assign(region, { workers: 30, soldiers: 10, farmers: 5, popMax: 45, morale: 100, health: 100, farmability: 0, farmProgress: 15 })
  const upkeep = foodUpkeep(45)
  for (let t = 0; t < 8; t++) { // ticks 1 to 8, before the regular regrowth at tick 10
    region.resources.food = 100
    region.farmability = 0
    advanceTick(world)
    assert.equal(region.resources.food, 100 - upkeep, "no farmability, no food")
  }
  assert.equal(region.farmProgress, 20, "the harvest is ready and waiting")
  region.farmability = 0.004 // less than a harvest costs is still something
  region.resources.food = 100
  advanceTick(world)
  assert.equal(region.resources.food, 100 + FARMER_HARVEST_FOOD - upkeep)
  assert.equal(region.farmability, 0, "it never goes below zero")

  // More farmers shorten the wait of a harvest that is part way there.
  Object.assign(region, { farmers: 5, farmability: 0.5, farmProgress: 12 })
  region.farmers = 20 // interval 14
  region.resources.food = 100
  advanceTick(world)
  advanceTick(world) // progress 14
  assert.ok(region.resources.food > 100 - 2 * upkeep, "it harvested once the new, shorter wait was up")
})

test("every 10 ticks every region regains a point of farmability, whatever the weather", () => {
  assert.equal(FARMABILITY_REGROW_TICKS, 10)
  const world = quietWorld() // no random events, so no rain
  const dry = world.regions[0]!
  const nearlyFull = world.regions[1]!
  dry.farmability = 0.3
  nearlyFull.farmability = 0.995
  const others = world.regions.map((region) => region.farmability)
  for (let t = 1; t <= 9; t++) {
    advanceTick(world)
    assert.ok(Math.abs(dry.farmability - 0.3) < 1e-9, `tick ${t}: no change between regrowths`)
  }
  advanceTick(world) // tick 10
  assert.ok(Math.abs(dry.farmability - 0.31) < 1e-9, `tick 10 adds a point (${dry.farmability})`)
  assert.equal(nearlyFull.farmability, 1, "capped at full")
  world.regions.forEach((region, i) => {
    if (region !== dry && region !== nearlyFull) assert.ok(Math.abs(region.farmability - Math.min(1, others[i]! + 0.01)) < 1e-9, "every region, owned or not")
  })
  for (let t = 11; t <= 20; t++) advanceTick(world)
  assert.ok(Math.abs(dry.farmability - 0.32) < 1e-9, "and again at tick 20")
})

test("a region with more food grows faster, in proportion", () => {
  const born = (food: number): number => {
    let total = 0
    for (let seed = 1; seed <= 400; seed++) {
      const world = withoutFarmers(createWorld({ seed, randomEvents: false, botsEnabled: false }))
      const { region } = claim(world)
      Object.assign(region, { workers: 40, soldiers: 0, popMax: 100, morale: 100, health: 100 })
      region.resources.food = food + foodUpkeep(40)
      const was = region.workers
      advanceTick(world)
      total += region.workers - was
    }
    return total
  }
  const low = born(20)
  const high = born(40)
  assert.ok(low > 0)
  assert.ok(high > low * 1.75 && high < low * 2.25, `40 food (${high} born) is about twice 20 food (${low})`)
})

test("settle turns workers into farmers after a few ticks, and nobody is lost on the way", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const before = { workers: region.workers, farmers: region.farmers, population: nationSize(world, nation.id).population }

  const accepted = acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 10 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(region.workers, before.workers - 10, "the settlers leave the fields at once")
  assert.equal(accepted.order.duration, settleDurationTicks(10))
  assert.equal(settleDurationTicks(10), enlistDurationTicks(10), "settling takes as long as enlisting")
  assert.equal(accepted.order.resolvesAtTick, world.tick + settleDurationTicks(10))
  assert.equal(nationSize(world, nation.id).population, before.population, "settlers still count towards population")
  assert.equal(slotsUsed(world, nation.id), 1, "it takes an action slot")
  assert.match(accepted.message, /Settle 10 workers as farmers/)

  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(region.farmers, before.farmers + 10)
  assert.equal(region.workers, before.workers - 10)
  assert.equal(nationSize(world, nation.id).population, before.population)
  assert.equal(accepted.order.status, "resolved")
  assert.ok(world.log.some((entry) => entry.audience === nation.id && entry.text.includes("Settled 10 workers as farmers")))

  assert.equal(acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 0 }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 999 }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 1.5 }).ok, false)
  const stranger = world.regions.find((item) => item.ownerId === null)!
  assert.equal(acceptOrder(world, nation.id, { type: "settle", targetRegionId: stranger.id, workers: 1 }).ok, false, "only your own land")
})

test("a region has no limit on farmers, and harvests no faster beyond 50", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  region.farmers = 40
  region.workers = 100
  region.popMax = 500

  const first = acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 60 })
  assert.ok(first.ok, first.ok ? "" : first.message)
  const second = acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 40 })
  assert.ok(second.ok, second.ok ? "" : second.message)

  while (world.tick < Math.max(first.order.resolvesAtTick, second.order.resolvesAtTick)) advanceTick(world)
  assert.equal(region.farmers, 140, "every settler becomes a farmer, past the old limit of 45")
  assert.equal(region.workers, 0)
  assert.equal(harvestInterval(FASTEST_HARVEST_FARMERS), HARVEST_MIN_TICKS)
  assert.ok((harvestInterval(FASTEST_HARVEST_FARMERS - 1) ?? 0) > HARVEST_MIN_TICKS, "50 is where the harvest stops getting faster")
  assert.equal(harvestInterval(140), HARVEST_MIN_TICKS)
})

test("settlers all arrive as farmers even if the farmers grew meanwhile", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  region.farmers = 30
  region.workers = 50
  region.popMax = 500
  const accepted = acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 10 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  region.farmers = 60 // more farmers arrived meanwhile
  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(region.farmers, 70)
})

test("settlers keep their room reserved, and are lost if the region falls before they are done", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const room = region.popMax - populationOf(region)
  const accepted = acceptOrder(world, nation.id, { type: "settle", targetRegionId: region.id, workers: 8 })
  assert.ok(accepted.ok)
  assert.equal(region.popMax - populationOf(region) - (reservedHeadcount(world).get(region.id) ?? 0), room, "room is unchanged while they work")

  region.ownerId = null
  advanceTick(world)
  while (world.tick < accepted.order.resolvesAtTick) advanceTick(world)
  assert.equal(accepted.order.status, "interrupted")
  assert.equal(accepted.order.lockedWorkers, 0, "the settlers are gone, not left hanging in the order")
  assert.ok(!world.orders.some((order) => order.status === "active"))
})

test("old saves without farmers get 1 to 5 in every region when they load", () => {
  const world = createWorld({ seed: 9 })
  const old = JSON.parse(JSON.stringify(world)) as World
  for (const region of old.regions) delete (region as Partial<Region>).farmers
  const loaded = normalizeWorld(old)
  assert.ok(loaded.regions.every((region) => region.farmers >= 1 && region.farmers <= 5))
  assert.deepEqual(
    normalizeWorld(JSON.parse(JSON.stringify(old)) as World).regions.map((region) => region.farmers),
    loaded.regions.map((region) => region.farmers),
    "the same every time it loads",
  )
})

test("the map marks villages, castles, farmhouses and fortified regions by the stated thresholds", () => {
  const base = { workers: 0, soldiers: 0, farmers: 0, defense: 0 }
  const marks = (over: Partial<typeof base>) => regionMarks({ ...base, ...over })
  assert.deepEqual(marks({}), { village: false, castle: false, farmhouse: false, fortified: false })
  assert.equal(marks({ workers: 19 }).village, false)
  assert.equal(marks({ workers: 20 }).village, true, "a village at 20 workers")
  assert.equal(marks({ workers: 40, soldiers: 19 }).castle, false, "workers alone do not make a castle")
  assert.equal(marks({ soldiers: 20 }).castle, true, "a castle needs 20 soldiers and nothing else")
  assert.equal(marks({ workers: 0, soldiers: 20 }).village, false, "a castle does not make a village")
  assert.equal(marks({ farmers: 19 }).farmhouse, false)
  assert.equal(marks({ farmers: 20 }).farmhouse, true, "a farmhouse at 20 farmers")
  assert.equal(marks({ defense: 49 }).fortified, false)
  assert.equal(marks({ defense: 50 }).fortified, true, "a black border at 50 defence")
  assert.equal(marks({ workers: 40, soldiers: 20 }).village, true, "a region can be both")

  const world = quietWorld()
  const region = world.regions[3]!
  Object.assign(region, { workers: 41, soldiers: 21, farmers: 22, defense: 51 })
  const shown = publicMap(world).regions[3]!
  assert.deepEqual(shown.marks, { village: true, castle: true, farmhouse: true, fortified: true })
  assert.equal("workers" in shown, false, "the exact numbers stay private")
})

test("farming with a develop order wears the land by 10% of the yield, in points of farmability", () => {
  assert.equal(DEVELOP_FARMABILITY_WEAR, 0.1)
  const world = quietWorld()
  const { nation, region } = claim(world)
  Object.assign(region, { workers: 40, farmability: 0.8, temperature: 20, condition: "clear" })
  const accepted = acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 30, focus: "farm" })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  const expectedYield = farmYieldAmount(30, 0.8, region.temperature, 0)
  assert.ok(expectedYield >= 20, `a decent yield to measure (${expectedYield})`)
  const food = region.resources.food
  untilDone(world, accepted.order)
  assert.equal(region.resources.food - food, expectedYield, "the yield used the farmability from before the wear")
  const wornPoints = expectedYield * 0.1
  assert.ok(Math.abs(region.farmability - (0.8 - wornPoints / 100)) < 1e-9, `yield ${expectedYield} wears ${wornPoints} points (0.8 to ${region.farmability})`)

  // Timber is not farming.
  region.farmability = 0.8
  const timber = acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 10, focus: "timber" })
  assert.ok(timber.ok)
  untilDone(world, timber.order)
  assert.equal(region.farmability, 0.8, "only farming wears the land")

  // It cannot go below zero.
  assert.equal(wornFarmability(0.01, 5), 0)
  assert.ok(Math.abs(wornFarmability(0.5, 2.5) - 0.475) < 1e-9)
})

/** Calls the wildlife check at tick after tick, and returns how many attacks it saw. */
function wildlifeAttacks(world: World, region: Region, ticks: number, onAttack: (before: { w: number; s: number; f: number }) => void): number {
  let attacks = 0
  for (let tick = 0; tick < ticks; tick++) {
    world.tick = tick
    const before = { w: region.workers, s: region.soldiers, f: region.farmers }
    const logged = world.log.length
    maybeWildlife(world, region)
    if (world.log.length > logged) {
      attacks += 1
      onAttack(before)
    }
  }
  return attacks
}

test("a wildlife attack hurts one worker, soldier or farmer, picked at random", () => {
  const world = quietWorld()
  const { region } = claim(world)
  region.terrain = "forest"
  region.workers = 100000
  region.soldiers = 100000
  region.farmers = 100000
  const hurt = { worker: 0, soldier: 0, farmer: 0 }
  const attacks = wildlifeAttacks(world, region, 6000, (before) => {
    const lost = { worker: before.w - region.workers, soldier: before.s - region.soldiers, farmer: before.f - region.farmers }
    assert.equal(lost.worker + lost.soldier + lost.farmer, 1, "exactly one person is hurt")
    for (const kind of ["worker", "soldier", "farmer"] as const) hurt[kind] += lost[kind]
    assert.match(world.log[world.log.length - 1]!.text, /injures a (worker|soldier|farmer)\./)
  })
  assert.ok(attacks > 200 && attacks < 400, `about 5% of 6000 ticks (${attacks})`)
  for (const kind of ["worker", "soldier", "farmer"] as const) {
    assert.ok(hurt[kind] > attacks * 0.2, `${kind}s are hurt about a third of the time (${hurt[kind]} of ${attacks})`)
  }
})

test("wildlife only picks from the people actually there, and does nothing in an empty region", () => {
  const world = quietWorld()
  const { region } = claim(world)
  region.terrain = "hills"
  region.workers = 0
  region.soldiers = 0
  region.farmers = 5000
  const morale = region.morale
  const start = region.farmers
  const attacks = wildlifeAttacks(world, region, 2000, () => {
    assert.match(world.log[world.log.length - 1]!.text, /injures a farmer\./)
  })
  assert.ok(attacks > 40)
  assert.equal(region.farmers, start - attacks, "each attack costs one farmer")
  assert.equal(region.workers + region.soldiers, 0)
  assert.ok(region.morale < morale, "attacks still shake morale")

  region.farmers = 0
  region.morale = 60
  const logged = world.log.length
  assert.equal(wildlifeAttacks(world, region, 2000, () => {}), 0, "nobody there, nobody hurt, nothing logged")
  assert.equal(world.log.length, logged)
  assert.equal(region.morale, 60)
})

test("wildlife still reaches workers away on an order when none are idle", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  region.terrain = "forest"
  region.soldiers = 0
  region.farmers = 0
  region.workers = 10
  const accepted = acceptOrder(world, nation.id, { type: "develop", focus: "farm", targetRegionId: region.id, workers: 10 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(region.workers, 0)
  wildlifeAttacks(world, region, 2000, () => {})
  assert.ok(accepted.order.lockedWorkers < 10, "a worker on the job was hurt")
  assert.ok(accepted.order.lockedWorkers >= 0)
})

test("soldiers arriving, or coming home from a failed attack, never change a region's morale", () => {
  const { world, a, homeA, second } = neighbours()
  homeA.morale = 30
  second.morale = 90
  second.soldiers = 0
  second.popMax = 100 // room for the arrivals
  const sent = acceptOrder(world, a.id, { type: "move", fromRegionId: homeA.id, targetRegionId: second.id, unit: "soldiers", soldiers: 10 })
  assert.ok(sent.ok, sent.ok ? "" : sent.message)
  while (world.tick < sent.order.resolvesAtTick) advanceTick(world)
  assert.equal(second.soldiers, 10, "the soldiers arrived")
  assert.equal(second.morale, 90, "an empty garrison does not take the arrivals' morale")
  assert.equal(homeA.morale, 30, "and the region they left keeps its own")

  second.soldiers = 10
  second.morale = 50
  const more = acceptOrder(world, a.id, { type: "move", fromRegionId: homeA.id, targetRegionId: second.id, unit: "soldiers", soldiers: 10 })
  assert.ok(more.ok, more.ok ? "" : more.message)
  while (world.tick < more.order.resolvesAtTick) advanceTick(world)
  assert.equal(second.soldiers, 20)
  assert.equal(second.morale, 50, "nor does a larger one blend with the existing soldiers")
})

test("bandit chance runs from 1% at 5 soldiers to 6% at none, and nothing above that", () => {
  assert.equal(BANDIT_MAX_SOLDIERS, 5)
  const expected = [6, 5, 4, 3, 2, 1].map((percent) => percent / 100)
  for (let soldiers = 0; soldiers <= 5; soldiers++) assert.ok(Math.abs(banditChance(soldiers) - expected[soldiers]!) < 1e-12, `${soldiers} soldiers`)
  assert.equal(banditChance(6), 0)
  assert.equal(banditChance(40), 0)
  assert.equal(banditChance(-3), 0.06, "a nonsense count counts as none")
})

/** A claimed plains region in a world where nothing random happens unless a test calls for it. */
function troubleRegion(setup: Partial<Region>) {
  const world = quietWorld()
  const { nation, region } = claim(world)
  Object.assign(region, { terrain: "plains", popMax: 500, farmers: 0, ...setup })
  return { world, nation, region }
}

/** Counts how often bandits appear over many ticks, clearing them each time so every tick is a fresh chance. */
function banditSpawns(region: Region, world: World, ticks: number): number {
  let spawns = 0
  for (let tick = 0; tick < ticks; tick++) {
    world.tick = tick
    world.conflicts = []
    maybeSpawnThreats(world, region)
    if (world.conflicts.some((conflict) => conflict.kind === "bandits")) spawns += 1
  }
  return spawns
}

test("bandits appear at the soldier-dependent rate, and only where 20 workers and farmers live", () => {
  assert.equal(UNREST_MIN_PEOPLE, 20)
  for (const [soldiers, percent] of [[0, 6], [2, 4], [5, 1]] as const) {
    const { world, region } = troubleRegion({ workers: 30, soldiers, morale: 70 })
    const spawns = banditSpawns(region, world, 20000)
    assert.ok(Math.abs(spawns / 20000 - percent / 100) < 0.008, `${soldiers} soldiers: ${spawns / 200}% of ticks, expected ${percent}%`)
  }
  const strong = troubleRegion({ workers: 30, soldiers: 6, morale: 70 })
  assert.equal(banditSpawns(strong.region, strong.world, 5000), 0, "6 soldiers keep them away")

  const few = troubleRegion({ workers: 19, farmers: 0, soldiers: 0, morale: 70 })
  assert.equal(banditSpawns(few.region, few.world, 5000), 0, "19 people are too few")
  const mixed = troubleRegion({ workers: 10, farmers: 10, soldiers: 0, morale: 70 })
  assert.ok(banditSpawns(mixed.region, mixed.world, 5000) > 100, "10 workers and 10 farmers make 20")
  const farmersOnly = troubleRegion({ workers: 0, farmers: 25, soldiers: 0, morale: 70 })
  assert.ok(banditSpawns(farmersOnly.region, farmersOnly.world, 5000) > 100, "farmers count too")
})

test("each tick bandits steal 1 to 5 of one resource the region holds, and wealth is left alone", () => {
  const { world, nation, region } = troubleRegion({ workers: 30, soldiers: 10, morale: 70 })
  world.conflicts = [{ id: "b", kind: "bandits", regionId: region.id, intensity: 100000 }]
  const wealth = nation.wealth
  const kinds = new Set<string>()
  const amounts = new Set<number>()
  for (let tick = 1; tick <= 400; tick++) {
    world.tick = tick
    region.resources = { food: 100, timber: 100, ore: 100, stone: 100 }
    applyEnvironment(world)
    const lost = Object.entries(region.resources).filter(([, left]) => left < 100)
    assert.equal(lost.length, 1, "exactly one resource is touched")
    const [kind, left] = lost[0]!
    kinds.add(kind)
    amounts.add(100 - left)
    assert.ok(100 - left >= 1 && 100 - left <= BANDIT_STEAL_MAX)
  }
  assert.deepEqual([...kinds].sort(), ["food", "ore", "stone", "timber"])
  assert.deepEqual([...amounts].sort(), [1, 2, 3, 4, 5])
  assert.equal(nation.wealth, wealth, "they take goods, not wealth")

  // Only what is there can be taken.
  world.conflicts = [{ id: "b2", kind: "bandits", regionId: region.id, intensity: 100000 }]
  region.resources = { food: 0, timber: 0, ore: 2, stone: 0 }
  world.tick = 1000
  applyEnvironment(world)
  assert.ok(region.resources.ore >= 0 && region.resources.ore <= 1 && region.resources.food === 0, "a stock of 2 loses 1 or 2, never goes negative")
  region.resources = { food: 0, timber: 0, ore: 0, stone: 0 }
  world.tick = 1001
  applyEnvironment(world)
  assert.ok(!world.log.some((entry) => entry.tick === 1001 && entry.text.includes("steal")), "an empty region has nothing to steal")
})

test("a riot needs 20 workers and farmers and morale under 28, and costs health and soldiers but not morale", () => {
  assert.equal(RIOT_MORALE_BELOW, 28)
  const riots = (region: Region, world: World, ticks: number): number => {
    let started = 0
    for (let tick = 0; tick < ticks; tick++) {
      world.tick = tick
      world.conflicts = []
      maybeSpawnThreats(world, region)
      if (world.conflicts.some((conflict) => conflict.kind === "riot")) started += 1
    }
    return started
  }
  const angry = troubleRegion({ workers: 30, soldiers: 10, morale: 20 })
  const rate = riots(angry.region, angry.world, 20000) / 20000
  assert.ok(Math.abs(rate - 0.08) < 0.01, `8% a tick (${rate})`)
  const content = troubleRegion({ workers: 30, soldiers: 10, morale: 28 })
  assert.equal(riots(content.region, content.world, 5000), 0, "28 is not under 28")
  const small = troubleRegion({ workers: 12, farmers: 7, soldiers: 10, morale: 5 })
  assert.equal(riots(small.region, small.world, 5000), 0, "19 people are too few")
  const mixed = troubleRegion({ workers: 12, farmers: 8, soldiers: 10, morale: 5 })
  assert.ok(riots(mixed.region, mixed.world, 5000) > 200, "12 workers and 8 farmers make 20")

  // What a riot does each tick, with the soldiers' deaths counted separately.
  const { world, region } = troubleRegion({ workers: 30, soldiers: 100000, morale: 20, health: 100 })
  world.conflicts = [{ id: "r", kind: "riot", regionId: region.id, intensity: 100000 }]
  const lossSeen = new Set<number>()
  let kills = 0
  const ticks = 5000
  for (let tick = 1; tick <= ticks; tick++) {
    world.tick = tick
    region.health = 100
    region.morale = 20
    const soldiers = region.soldiers
    applyEnvironment(world)
    lossSeen.add(100 - region.health)
    const died = soldiers - region.soldiers
    assert.ok(died === 0 || died === 1)
    kills += died
    assert.equal(region.morale, 20 - SOLDIER_DEATH_MORALE_LOSS * died, "morale falls only by the soldier lost")
  }
  assert.deepEqual([...lossSeen].sort(), Array.from({ length: RIOT_HEALTH_LOSS_MAX }, (_, i) => i + 1), "1 to 3 health a tick")
  assert.ok(Math.abs(kills / ticks - RIOT_SOLDIER_KILL_CHANCE) < 0.02, `a soldier dies 10% of ticks (${kills / ticks})`)

  // No soldiers, no deaths, no morale change.
  const bare = troubleRegion({ workers: 30, soldiers: 0, morale: 20, health: 100 })
  bare.world.conflicts = [{ id: "r", kind: "riot", regionId: bare.region.id, intensity: 100000 }]
  for (let tick = 1; tick <= 200; tick++) {
    bare.world.tick = tick
    bare.world.conflicts = bare.world.conflicts.filter((conflict) => conflict.kind === "riot") // keep bandits out of it
    applyEnvironment(bare.world)
  }
  assert.equal(bare.region.morale, 20, "the riot itself no longer wears morale down")
  assert.ok(bare.region.health < 100)
})

test("morale mends during a riot but not during bandits, and a fed region's riot dies out", () => {
  const riot = troubleRegion({ workers: 30, soldiers: 0, morale: 20, health: 50 })
  riot.region.resources.food = 50
  riot.world.conflicts = [{ id: "r", kind: "riot", regionId: riot.region.id, intensity: 36 }]
  recoverQuietRegions(riot.world)
  assert.equal(riot.region.morale, 21, "morale recovers a point")
  assert.equal(riot.region.health, 50, "health does not, while the riot lasts")

  const bandits = troubleRegion({ workers: 30, soldiers: 0, morale: 20, health: 50 })
  bandits.region.resources.food = 50
  bandits.world.conflicts = [{ id: "b", kind: "bandits", regionId: bandits.region.id, intensity: 36 }]
  recoverQuietRegions(bandits.world)
  assert.equal(bandits.region.morale, 20)
  assert.equal(bandits.region.health, 50)

  const hungry = troubleRegion({ workers: 30, soldiers: 0, morale: 20, health: 50 })
  hungry.region.resources.food = 0
  hungry.world.conflicts = [{ id: "r", kind: "riot", regionId: hungry.region.id, intensity: 36 }]
  recoverQuietRegions(hungry.world)
  assert.equal(hungry.region.morale, 20, "no food, no recovery")

  // A whole riot, in a region that keeps its food: it ends, in a few dozen ticks.
  const { world, region } = troubleRegion({ workers: 30, soldiers: 10, morale: 20, health: 80 })
  world.conflicts = [{ id: "r", kind: "riot", regionId: region.id, intensity: 36 }]
  let ticks = 0
  while (world.conflicts.some((conflict) => conflict.kind === "riot") && ticks < 400) {
    ticks += 1
    world.tick += 1
    region.resources.food = 50
    world.conflicts = world.conflicts.filter((conflict) => conflict.kind === "riot")
    applyEnvironment(world)
    recoverQuietRegions(world)
  }
  assert.ok(ticks < 150, `the riot ended after ${ticks} ticks`)
  assert.ok(region.morale >= 50, "it ends because morale got back to 50")
})

test("a region's population counts workers away on orders, and it is the figure the population max limits", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  region.popMax = region.workers + region.soldiers + region.farmers + 3
  const idle = buildInfo(world, nation.id)!.ownRegions[0]!
  assert.equal(idle.onJobs, 0)
  assert.equal(idle.population, region.workers + region.soldiers + region.farmers)
  const total = idle.population

  const result = acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, focus: "farm", workers: 10 })
  assert.ok(result.ok)
  const busy = buildInfo(world, nation.id)!.ownRegions[0]!
  assert.equal(busy.workers, idle.workers - 10, "the idle count drops")
  assert.equal(busy.onJobs, 10)
  assert.equal(busy.population, total, "but the population does not")
  // The cap counts them too: 3 places are free, and an enlistment-sized batch of 4 cannot be fitted in.
  const move = acceptOrder(world, nation.id, { type: "trade", targetRegionId: region.id, wealth: 40, unit: "workers" })
  assert.equal(move.ok, false)
  assert.match(formatInfo(buildInfo(world, nation.id)!), new RegExp(`population ${total}/${region.popMax} \\(including 10 workers on orders\\)`))
})

test("hot regions get rain half as often as other regions, and every terrain drifts 30% up, 30% down", () => {
  const world = quietWorld()
  const terrains = ["plains", "coast", "forest", "hills", "desert", "mountains"] as const
  const regions = terrains.map((terrain, index) => {
    const region = world.regions[index]!
    region.terrain = terrain
    return region
  })
  const ticks = 20000
  const rain = { hot: 0, temperate: 0 }
  const up = new Map<number, number>()
  const down = new Map<number, number>()
  for (let i = 0; i < ticks; i++) {
    world.tick = i + 1
    for (const region of regions) region.temperature = 35
    applyEnvironment(world)
    if (regions[0]!.condition === "rain") rain.hot++
    for (const region of regions) region.temperature = 20
    applyEnvironment(world)
    if (regions[0]!.condition === "rain") rain.temperate++
    for (const region of regions) region.temperature = 20
    applyEnvironment(world)
    for (const region of regions) {
      if (region.temperature === 21) up.set(region.id, (up.get(region.id) ?? 0) + 1)
      if (region.temperature === 19) down.set(region.id, (down.get(region.id) ?? 0) + 1)
    }
  }
  const close = (count: number, expected: number): void => assert.ok(Math.abs(count / ticks - expected) < 0.012, `${count / ticks} is not near ${expected}`)
  close(rain.hot, 0.07)
  close(rain.temperate, 0.14)
  for (const region of regions) {
    close(up.get(region.id) ?? 0, 0.3)
    close(down.get(region.id) ?? 0, 0.3)
  }
})
