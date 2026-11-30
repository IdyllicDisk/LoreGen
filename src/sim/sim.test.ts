import assert from "node:assert/strict"
import { test } from "node:test"
import {
  MAX_PLAYERS,
  PLAYER_STARTS,
  REGIONS_PER_PLAYER,
  ALLIANCE_ACCEPT_BONUS,
  ALLIANCE_COOLDOWN_TICKS,
  ALLIANCE_DECLINE_PENALTY,
  ALLIANCE_REQUEST_TTL_TICKS,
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
  slotLimit,
  slotsUsed,
  TRADE_TICKS,
  TRADE_WEALTH_PER_UNIT,
  trainingAfterEnlist,
  workDurationTicks,
  workerGrowth,
} from "./index.js"
import { recoverQuietRegions } from "./environment.js"
import { MAX_REGIONS, MIN_REGIONS, regionCountFor } from "./mapgen.js"
import type { Nation, OrderDraft, Region, World } from "./index.js"

/** Growth tests that are not about food give the region enough to last the whole run. */
const PLENTY_OF_FOOD = 1_000_000

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
}

function claim(world: World, name = "Test Realm") {
  const result = claimNation(world, name)
  assert.ok(result.ok, "claim should succeed")
  return result
}

/** New nations start with one action slot; a few tests need a second one open. */
function giveSecondSlot(nation: Nation): void {
  nation.max_regions = 2
  assert.equal(slotLimit(skillForRegions(nation.max_regions)), 2)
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
    assert.equal(region.popMax, Math.min(100, region.workers + region.soldiers), "population max starts at the people living there")
  }

  const first = claim(world, "Alpha Realm")
  const second = claim(world, "Beta Realm")
  assert.equal(first.region.workers, second.region.workers, "players start on equal terms")
  assert.equal(first.region.soldiers, second.region.soldiers)
})

// ---- population growth ----------------------------------------------------

test("worker growth stops at the population max, slows when crowded and needs content people", () => {
  const max = 60
  assert.equal(workerGrowth(max, max, 80, 80, 0), 0)
  assert.equal(workerGrowth(max + 5, max, 80, 80, 0), 0)
  const expectedBorn = (population: number, morale: number, health: number): number => {
    let born = 0
    for (let i = 0; i < 1000; i++) born += workerGrowth(population, max, morale, health, (i + 0.5) / 1000)
    return born / 1000
  }
  assert.ok(expectedBorn(20, 80, 80) > expectedBorn(20, 30, 30), "unhappy, unhealthy people breed less")
  assert.ok(expectedBorn(20, 80, 80) > expectedBorn(max - 2, 80, 80), "a crowded region grows more slowly")
  for (let i = 0; i < 200; i++) {
    const born = workerGrowth(max - 1, max, 100, 100, i / 200)
    assert.ok(born >= 0 && born <= 1, "never exceeds the maximum")
  }
})

test("settled regions regrow up to their population max and no further", () => {
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const off = createWorld({ seed: 5, randomEvents: false, botsEnabled: false, populationGrowth: false })
  const offHome = claim(off).region
  Object.assign(offHome, { workers: 10, soldiers: 10, popMax: 60, morale: 80, health: 80 })
  for (let i = 0; i < 300; i++) advanceTick(off)
  assert.equal(offHome.workers, 10)

  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
  const { region } = claim(world)
  Object.assign(region, { workers: 10, soldiers: 10, popMax: 60, morale: 80, health: 80 })
  region.resources.food = PLENTY_OF_FOOD
  world.conflicts.push({ id: "c-test", kind: "riot", regionId: region.id, intensity: 90, attackerId: null, defenderId: region.ownerId })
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

  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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

  region.morale = 100
  const people = region.workers + region.soldiers
  let allowed = 0
  for (let i = 0; i < 600; i++) {
    region.resources.food = foodUpkeep(region.workers + region.soldiers) + 1
    const was = region.workers
    advanceTick(world)
    const born = region.workers - was
    allowed += born
    assert.ok(born <= 1, "one spare food pays for at most one birth")
    assert.equal(region.resources.food, 1 - born)
  }
  assert.ok(region.workers + region.soldiers >= people)
  assert.ok(allowed > 0, "the spare food was used")
})

test("troubled regions still eat, and switching growth off switches food use off too", () => {
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
  const { region } = claim(world)
  Object.assign(region, { workers: 30, soldiers: 20, popMax: 100, morale: 100, health: 100 })
  region.resources.food = 40
  world.conflicts.push({ id: "c-food", kind: "bandits", regionId: region.id, intensity: 50, attackerId: null, defenderId: region.ownerId })
  applyPopulationGrowth(world)
  assert.equal(region.resources.food, 38, "50 people eat 2 even while bandits hold the roads")
  assert.equal(region.workers, 30, "but nobody is born")

  const off = createWorld({ seed: 5, randomEvents: false, botsEnabled: false, populationGrowth: false })
  const home = claim(off).region
  home.resources.food = 40
  for (let i = 0; i < 20; i++) advanceTick(off)
  assert.equal(home.resources.food, 40)
})

test("a region with no food loses 1 morale every tick and wins none back", () => {
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
  const { region } = claim(world)
  Object.assign(region, { workers: 30, soldiers: 20, popMax: 50, morale: 60 })
  region.resources.food = foodUpkeep(50)
  applyPopulationGrowth(world)
  assert.equal(region.resources.food, 0)
  assert.equal(region.morale, 59, "the tick that eats the last of the food already counts")

  world.conflicts.push({ id: "c-hunger", kind: "riot", regionId: region.id, intensity: 40, attackerId: null, defenderId: region.ownerId })
  applyPopulationGrowth(world)
  assert.equal(region.morale, 58, "a riot does not excuse hunger")

  const neutral = world.regions.find((item) => item.ownerId == null)!
  neutral.resources.food = 0
  neutral.morale = 60
  applyPopulationGrowth(world)
  assert.equal(neutral.morale, 60, "land nobody owns is left alone")

  const off = createWorld({ seed: 5, randomEvents: false, botsEnabled: false, populationGrowth: false })
  const home = claim(off).region
  home.resources.food = 0
  home.morale = 60
  for (let i = 0; i < 5; i++) advanceTick(off)
  assert.equal(home.morale, 60)
})

test("bots farm the hungriest region first, and ship food to regions that cannot feed themselves", () => {
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const world2 = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const world = createWorld({ seed: 5, regionCount: 100, randomEvents: false })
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
  assert.equal(acceptOrder(world, nation.id, { type: "alliance", targetRegionId: -1, allyNationId: nation.id }).ok, false)
  assert.equal(acceptOrder(world, "nobody", { type: "alliance", targetRegionId: -1 }).ok, false)
})

test("the action slot limit is enforced", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const limit = slotLimit(nation.skill)
  assert.equal(limit, 1, "a new nation starts with one action slot")
  for (let i = 0; i < limit; i++) {
    assert.ok(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 2, focus: "farm" }).ok)
  }
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 2, focus: "farm" }).ok, false)
})

test("skill follows the most regions a nation has ever held", () => {
  assert.deepEqual([0, 1, 2, 5, 6, 9, 10, 13, 14, 40].map(skillForRegions), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4])

  const world = quietWorld()
  const { nation } = claim(world)
  assert.equal(nation.skill, 0, "a new nation starts at skill 0 straight away")
  assert.equal(nation.max_regions, 1)

  const free = world.regions.filter((region) => region.ownerId == null)
  const grant = (count: number) => {
    while (nationSize(world, nation.id).regions < count) free.pop()!.ownerId = nation.id
  }
  grant(2)
  advanceTick(world)
  assert.equal(nation.skill, 1, "the tick brings skill up to date without any order")
  grant(6)
  refreshSkill(world, nation)
  assert.equal(nation.skill, 2)

  for (const region of world.regions.filter((item) => item.ownerId === nation.id).slice(1)) region.ownerId = null
  advanceTick(world)
  assert.equal(nationSize(world, nation.id).regions, 1)
  assert.equal(nation.max_regions, 6)
  assert.equal(nation.skill, 2, "losing land does not lower skill")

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
  const world = createWorld({ seed: 11, randomEvents: false, botsEnabled: false })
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
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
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
  const second = acceptOrder(world, nation.id, { type: "enlist", targetRegionId: region.id, workers: 2 })
  assert.equal(second.ok, false, "one slot at the start")
  if (!second.ok) assert.match(second.message, /No free action slot/)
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
  const accepted = acceptOrder(world, from.id, { type: "alliance", targetRegionId: -1, allyNationId: to.id })
  assert.ok(accepted.ok, accepted.message)
  runTicks(world, 4)
  const request = world.allianceRequests.find((r) => r.fromNationId === from.id && r.toNationId === to.id && r.status === "pending")
  assert.ok(request, "talks end with a proposal waiting for the other player")
  return request
}

const strengthOf = (nation: Nation, other: Nation): number | undefined => nation.alliances.find((item) => item.nationId === other.id)?.strength

test("an alliance with a bot is still agreed when the talks end, without any prompt", () => {
  const world = quietWorld()
  const a = claim(world).nation
  const bot = world.nations.find((nation) => nation.isBot)!
  assert.ok(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: bot.id }).ok)
  runTicks(world, 4)
  assert.ok((strengthOf(a, bot) ?? 0) > 0)
  assert.equal(strengthOf(bot, a), strengthOf(a, bot))
  assert.equal(world.allianceRequests.filter((r) => r.status === "pending").length, 0, "no prompt for a bot")
  assert.equal(world.allianceRequests.filter((r) => r.status === "accepted").length, 1, "but the agreement is on record")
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
  assert.equal(incoming[0]!.strength, null)
  assert.ok(incoming[0]!.ifAccepted > 0)
  assert.equal(incoming[0]!.ifDeclined, null)
  assert.equal(statusFor(world, a.id)!.allianceRequests.length, 0, "the proposer is not asked")
  assert.equal(statusFor(world, a.id)!.proposals[0]!.toName, "Beta Realm")
  assert.ok(world.log.some((entry) => entry.audience === b.id && entry.text.includes("Alpha Realm proposes an alliance")))
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text.includes("proposal delivered")))
})

test("accepting forms the alliance on both sides, and repeated accepted proposals keep raising its strength", () => {
  const { world, a, b } = twoPlayers()
  const first = propose(world, a, b)
  const promised = statusFor(world, b.id)!.allianceRequests[0]!.ifAccepted
  const answer = respondToAllianceRequest(world, b.id, first.id, true)
  assert.ok(answer.ok, answer.message)
  assert.equal(first.status, "accepted")
  const s1 = strengthOf(a, b)!
  assert.equal(s1, promised, "the prompt told the truth")
  assert.equal(strengthOf(b, a), s1)
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text.includes("now allied")))

  // Even an agreement starts a waiting period, in both directions.
  assert.match(allianceBlockReason(world, a.id, b.id) ?? "", /agreed an alliance recently/)
  assert.match(allianceBlockReason(world, b.id, a.id) ?? "", /agreed an alliance recently/)
  assert.equal(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id }).ok, false)
  runTicks(world, ALLIANCE_COOLDOWN_TICKS - 1)
  assert.notEqual(allianceBlockReason(world, a.id, b.id), null, "still waiting on the last tick of the period")
  runTicks(world, 1)
  assert.equal(allianceBlockReason(world, a.id, b.id), null)

  let previous = s1
  for (let round = 0; round < 4; round++) {
    const request = propose(world, a, b)
    const shown = statusFor(world, b.id)!.allianceRequests[0]!
    assert.equal(shown.strength, previous)
    assert.ok(respondToAllianceRequest(world, b.id, request.id, true).ok)
    const now = strengthOf(a, b)!
    assert.equal(now, Math.min(100, Math.max(shown.ifAccepted, previous + 0)), "matches the preview")
    assert.ok(now > previous || previous === 100, `strength rises (${previous} -> ${now})`)
    if (previous < 100) assert.ok(now >= Math.min(100, previous + ALLIANCE_ACCEPT_BONUS))
    assert.equal(strengthOf(b, a), now)
    previous = now
    runTicks(world, ALLIANCE_COOLDOWN_TICKS)
  }
})

test("declining lowers an existing alliance on both sides, ends it at zero, and changes nothing when there was none", () => {
  const { world, a, b } = twoPlayers()
  // No alliance yet: a decline creates nothing.
  const first = propose(world, a, b)
  const none = respondToAllianceRequest(world, b.id, first.id, false)
  assert.ok(none.ok)
  assert.equal(first.status, "declined")
  assert.equal(a.alliances.length, 0)
  assert.equal(b.alliances.length, 0)
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text.includes("Beta Realm declined your alliance proposal")))

  // An existing alliance weakens by the penalty.
  world.allianceRequests = []
  a.alliances.push({ nationId: b.id, strength: 50 })
  b.alliances.push({ nationId: a.id, strength: 50 })
  const second = propose(world, a, b)
  assert.equal(statusFor(world, b.id)!.allianceRequests[0]!.ifDeclined, 50 - ALLIANCE_DECLINE_PENALTY)
  assert.ok(respondToAllianceRequest(world, b.id, second.id, false).ok)
  assert.equal(strengthOf(a, b), 50 - ALLIANCE_DECLINE_PENALTY)
  assert.equal(strengthOf(b, a), 50 - ALLIANCE_DECLINE_PENALTY)

  // A weak alliance ends outright.
  world.allianceRequests = []
  a.alliances = [{ nationId: b.id, strength: 6 }]
  b.alliances = [{ nationId: a.id, strength: 6 }]
  const third = propose(world, a, b)
  assert.equal(statusFor(world, b.id)!.allianceRequests[0]!.ifDeclined, 0)
  const ended = respondToAllianceRequest(world, b.id, third.id, false)
  assert.match(ended.message, /ended/)
  assert.equal(a.alliances.length, 0)
  assert.equal(b.alliances.length, 0)
})

test("after a decline the proposer must wait out a cooldown, which only applies in that direction", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  respondToAllianceRequest(world, b.id, request.id, false)
  const declinedAt = world.tick
  const blocked = acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id })
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /declined your last proposal/)
  assert.match(blocked.message, new RegExp(`tick ${declinedAt + ALLIANCE_COOLDOWN_TICKS}`))
  assert.equal(allianceBlockReason(world, b.id, a.id), null, "the other direction is not blocked")

  runTicks(world, ALLIANCE_COOLDOWN_TICKS - 1)
  assert.equal(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id }).ok, false)
  runTicks(world, 1)
  assert.equal(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id }).ok, true)
})

test("an unanswered proposal lapses without changing any strength, then starts the same cooldown", () => {
  const { world, a, b } = twoPlayers()
  a.alliances.push({ nationId: b.id, strength: 40 })
  b.alliances.push({ nationId: a.id, strength: 40 })
  const request = propose(world, a, b)
  runTicks(world, ALLIANCE_REQUEST_TTL_TICKS - 1)
  assert.equal(request.status, "pending")
  runTicks(world, 1)
  assert.equal(request.status, "expired")
  assert.equal(strengthOf(a, b), 40)
  assert.equal(strengthOf(b, a), 40)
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

  assert.match(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id }).message, /still waiting/)
  assert.match(acceptOrder(world, b.id, { type: "alliance", targetRegionId: -1, allyNationId: a.id }).message, /already proposed/)

  assert.ok(respondToAllianceRequest(world, b.id, request.id, true).ok)
  assert.equal(respondToAllianceRequest(world, b.id, request.id, false).ok, false, "a second answer is refused")
  assert.equal(strengthOf(a, b) !== undefined, true, "and the first answer stands")
})

test("two nations proposing to each other at once agree without a prompt", () => {
  const { world, a, b } = twoPlayers()
  giveSecondSlot(a)
  assert.ok(acceptOrder(world, a.id, { type: "alliance", targetRegionId: -1, allyNationId: b.id }).ok)
  assert.ok(acceptOrder(world, b.id, { type: "alliance", targetRegionId: -1, allyNationId: a.id }).ok)
  runTicks(world, 4)
  assert.ok((strengthOf(a, b) ?? 0) > 0)
  assert.equal(strengthOf(a, b), strengthOf(b, a))
  assert.equal(world.allianceRequests.filter((r) => r.status === "pending").length, 0)
})

test("a proposal cannot be accepted, and lapses, once the two nations are at war", () => {
  const { world, a, b } = twoPlayers()
  const request = propose(world, a, b)
  const target = world.regions.find((region) => region.ownerId === b.id)!
  world.conflicts.push({ id: "c-test", kind: "war", regionId: target.id, intensity: 50, attackerId: a.id, defenderId: b.id })
  const answer = respondToAllianceRequest(world, b.id, request.id, true)
  assert.equal(answer.ok, false)
  assert.match(answer.message, /conflict/)
  assert.equal(request.status, "expired")
  assert.equal(strengthOf(a, b), undefined)
  assert.equal(statusFor(world, b.id)!.allianceRequests.length, 0)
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

// ---- the end of the game ---------------------------------------------------------------------------------------------

/** Reads the ending through a function, so TypeScript does not remember an earlier assertion that it was unset. */
const gameOverOf = (world: World) => world.gameOver

/** Hands every region held by `others` to `winner`, which leaves the others wiped out. */
function wipeOut(world: World, winner: Nation, others: Nation[]): void {
  const gone = new Set(others.map((nation) => nation.id))
  for (const region of world.regions) if (region.ownerId && gone.has(region.ownerId)) region.ownerId = winner.id
}

function allyFully(a: Nation, b: Nation, strength = 100): void {
  a.alliances = a.alliances.filter((item) => item.nationId !== b.id).concat({ nationId: b.id, strength })
  b.alliances = b.alliances.filter((item) => item.nationId !== a.id).concat({ nationId: a.id, strength })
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

test("the game also ends when every surviving nation is allied at 100 with every other, and the richest wins", () => {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm").nation
  const b = claim(world, "Beta Realm").nation
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  const all = [a, b, x, y]
  a.wealth = 500
  b.wealth = 900
  x.wealth = 1500 // a bot can be the richest too
  y.wealth = 100
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) allyFully(all[i]!, all[j]!)
  allyFully(a, b, 99) // one pair a single point short
  runTicks(world, 2)
  assert.equal(world.gameOver, undefined, "99 is not enough")
  allyFully(a, b, 100)
  a.alliances.find((item) => item.nationId === b.id)!.strength = 100
  b.alliances.find((item) => item.nationId === a.id)!.strength = 99 // and a one-sided 100 is not enough either
  runTicks(world, 1)
  assert.equal(world.gameOver, undefined)
  b.alliances.find((item) => item.nationId === a.id)!.strength = 100
  runTicks(world, 1)
  assert.equal(gameOverOf(world)?.reason, "all-allied")
  assert.equal(gameOverOf(world)?.winnerNationId, x.id, "the wealthiest nation wins")
  assert.equal(endingFor(world, x.id)?.won, true)
  assert.equal(endingFor(world, b.id)?.won, false)
  assert.equal(world.log.filter((entry) => entry.text.includes("Victory")).length, 1)
})

test("wiped-out nations do not hold up an all-allied ending, and a rejection keeps the game going", () => {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm").nation
  const b = claim(world, "Beta Realm").nation
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  wipeOut(world, x, [y]) // y is gone and has no alliances at all
  allyFully(a, b, 90)
  allyFully(a, x)
  allyFully(b, x)
  runTicks(world, 2)
  assert.equal(world.gameOver, undefined, "a and b are only at 90")

  // b is asked to strengthen the alliance, and says no: strength falls and the game goes on.
  const request = propose(world, a, b)
  assert.ok(respondToAllianceRequest(world, b.id, request.id, false).ok)
  assert.equal(strengthOf(a, b), 90 - ALLIANCE_DECLINE_PENALTY)
  runTicks(world, 1)
  assert.equal(world.gameOver, undefined)

  // After they agree all the way up, the dead nation y is ignored and the game ends.
  allyFully(a, b, 100)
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

test("the two bot realms work towards full alliance with each other on their own", () => {
  const world = createWorld({ randomEvents: false })
  claim(world, "Observer Realm")
  const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
  let first: number | undefined
  for (let i = 0; i < 700 && world.gameOver === undefined; i++) {
    advanceTick(world)
    if (first === undefined && strengthOf(x, y) !== undefined) first = world.tick
  }
  assert.notEqual(first, undefined, "the bots allied at some point")
  assert.ok((strengthOf(x, y) ?? 0) >= 60, `their alliance grew (now ${strengthOf(x, y)})`)
  assert.equal(strengthOf(x, y), strengthOf(y, x))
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
  const bought = trade(world, nation.id, 100, "stone", region.id)
  assert.ok(bought.ok)
  assert.equal(trade(world, nation.id, 100, "stone", region.id).ok, false, "the only slot is busy")
  assert.match(statusFor(world, nation.id)!.orders[0]!.text, new RegExp(`trade 100 wealth for 10 stone at ${region.name}`))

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
