import assert from "node:assert/strict"
import { test } from "node:test"
import {
  FOOD_GROWTH_REFERENCE,
  HARSH_WEATHER_HEALTH_LOSS,
  HEALTH_PER_BIRTH,
  HUNGER_HEALTH_LOSS_MAX,
  HUNGER_HEALTH_LOSS_MIN,
  acceptOrder,
  advanceTick,
  applyPopulationGrowth,
  claimNation,
  createWorld,
  harshWeather,
  hungerAtStart,
  hungerHealthLoss,
} from "./index.js"
import { feedBoats, recoverBoats } from "./boats.js"
import { applyEnvironment, recoverQuietRegions } from "./environment.js"
import { ASSEMBLE_TICKS } from "./formulas.js"
import type { Region, World } from "./index.js"
import type { Boat } from "./types.js"

/** A world with nothing happening on its own, and one realm whose home region has people but no farmers. */
function setup(patch: Partial<Region> = {}) {
  const world = createWorld({ seed: 11, randomEvents: false, botsEnabled: false, economy: false })
  for (const region of world.regions) region.farmers = 0
  const claimed = claimNation(world, "Test Realm")
  assert.ok(claimed.ok)
  const region = claimed.region
  Object.assign(region, { terrain: "plains", workers: 30, soldiers: 10, farmers: 0, popMax: 500, morale: 70, health: 60, ...patch })
  region.resources = { food: 0, timber: 0, ore: 0, stone: 0, ...(patch.resources ?? {}) }
  return { world, nation: claimed.nation, region }
}

function floatBoat(world: World, region: Region, nationId: string): Boat {
  region.terrain = "coast"
  region.resources.food = 500
  const result = acceptOrder(world, nationId, { type: "assemble", targetRegionId: region.id, workers: 15, soldiers: 5, farmers: 0, cargo: { food: 100 } })
  assert.ok(result.ok, result.ok ? "" : result.message)
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  return world.boats[world.boats.length - 1]!
}

test("hunger costs 3 to 6 health, every value of the span turning up", () => {
  assert.deepEqual([HUNGER_HEALTH_LOSS_MIN, HUNGER_HEALTH_LOSS_MAX], [3, 6])
  assert.deepEqual([hungerHealthLoss(0), hungerHealthLoss(0.2499), hungerHealthLoss(0.25), hungerHealthLoss(0.999), hungerHealthLoss(1)], [3, 3, 4, 6, 6])

  const { world, region } = setup()
  const seen = new Set<number>()
  for (let tick = 1; tick <= 400; tick++) {
    world.tick = tick
    region.health = 60
    region.resources.food = 0
    applyPopulationGrowth(world)
    seen.add(60 - region.health)
  }
  assert.deepEqual([...seen].sort(), [3, 4, 5, 6])
})

test("hunger is judged by the food a region held when the tick began", () => {
  // Began with food, ate it down to nothing: no health lost.
  const fed = setup({ resources: { food: 1, timber: 0, ore: 0, stone: 0 } })
  applyPopulationGrowth(fed.world)
  assert.equal(fed.region.resources.food, 0, "the region ate its last food")
  assert.equal(fed.region.health, 60, "it began the tick fed")

  // Began with none, then the harvest came in: health lost all the same.
  const harvest = setup({ farmers: 5, farmProgress: 1000, farmability: 1 })
  applyPopulationGrowth(harvest.world)
  assert.ok(harvest.region.resources.food > 0, "the harvest arrived")
  assert.ok(harvest.region.health <= 60 - HUNGER_HEALTH_LOSS_MIN && harvest.region.health >= 60 - HUNGER_HEALTH_LOSS_MAX, `lost 3 to 6 (health ${harvest.region.health})`)

  // A snapshot taken at the start of the tick wins over the stores at the moment of the call.
  const snap = setup({ resources: { food: 50, timber: 0, ore: 0, stone: 0 } })
  applyPopulationGrowth(snap.world, { regions: new Set([snap.region.id]), boats: new Set() })
  assert.ok(snap.region.health < 60, "marked hungry at the start, so it lost health")
  const was = setup()
  applyPopulationGrowth(was.world, { regions: new Set(), boats: new Set() })
  assert.equal(was.region.health, 60, "marked fed at the start, so it lost none")
})

test("a whole tick takes the snapshot before anything moves the stores, and unowned land is left alone", () => {
  const { world, region } = setup()
  world.populationGrowth = true
  const empty = world.regions.find((item) => item.ownerId === null)!
  empty.resources.food = 0
  empty.health = 70
  region.resources.food = 0
  advanceTick(world)
  assert.ok(60 - region.health >= HUNGER_HEALTH_LOSS_MIN && 60 - region.health <= HUNGER_HEALTH_LOSS_MAX)
  assert.equal(empty.health, 70, "nobody lives on land no nation holds")
  assert.deepEqual([...hungerAtStart(world).regions].sort(), [region.id])
})

test("health goes by the food held when the tick began, even if bandits empty the store during it", () => {
  const world = createWorld({ seed: 11, randomEvents: true, botsEnabled: false, economy: false })
  for (const region of world.regions) region.farmers = 0
  const claimed = claimNation(world, "Test Realm")
  assert.ok(claimed.ok)
  const region = claimed.region
  Object.assign(region, { terrain: "plains", workers: 30, soldiers: 10, farmers: 0, popMax: 500, morale: 70, health: 60 })
  region.resources = { food: 1, timber: 0, ore: 0, stone: 0 }
  world.conflicts = [{ id: "b", kind: "bandits", regionId: region.id, intensity: 100000 }]
  advanceTick(world)
  assert.ok(world.log.some((entry) => entry.tick === world.tick && entry.text.includes("steal")), "the bandits took the last food")
  assert.equal(region.resources.food, 0)
  assert.ok(60 - region.health <= HARSH_WEATHER_HEALTH_LOSS, `it began fed, so only the weather could cost health (${60 - region.health})`)
})

test("a region that began the tick with no food mends no health, and one that had food mends a point up to 80", () => {
  const hungry = setup({ health: 50 })
  recoverQuietRegions(hungry.world)
  assert.equal(hungry.region.health, 50)

  const fed = setup({ health: 50, resources: { food: 5, timber: 0, ore: 0, stone: 0 } })
  recoverQuietRegions(fed.world)
  assert.equal(fed.region.health, 51)
  fed.region.health = 80
  recoverQuietRegions(fed.world)
  assert.equal(fed.region.health, 80, "the calm ceiling is still 80")

  // Start-of-tick snapshot wins over the stores when the two disagree.
  const stocked = setup({ health: 50, resources: { food: 5, timber: 0, ore: 0, stone: 0 } })
  recoverQuietRegions(stocked.world, { regions: new Set([stocked.region.id]), boats: new Set() })
  assert.equal(stocked.region.health, 50)
})

test("snow, heat and storms cost an owned region a point of health a tick, other weather costs none", () => {
  assert.equal(HARSH_WEATHER_HEALTH_LOSS, 1)
  assert.deepEqual((["clear", "rain", "snow", "heat", "storm"] as const).map(harshWeather), [false, false, true, true, true])

  const seen = new Set<string>()
  for (const temperature of [-6, 38]) {
    const { world, region } = setup({ workers: 5, soldiers: 20, temperature })
    for (let tick = 1; tick <= 1500; tick++) {
      world.tick = tick
      world.conflicts = []
      region.health = 90
      region.temperature = temperature
      applyEnvironment(world)
      seen.add(region.condition)
      assert.equal(90 - region.health, harshWeather(region.condition) ? 1 : 0, `tick ${tick}: ${region.condition}`)
    }
  }
  for (const condition of ["clear", "rain", "snow", "heat", "storm"]) assert.ok(seen.has(condition), `${condition} came up`)

  // Land no nation holds is not worn down.
  const { world } = setup()
  const empty = world.regions.find((item) => item.ownerId === null)!
  empty.health = 90
  for (let tick = 1; tick <= 300; tick++) {
    world.tick = tick
    applyEnvironment(world)
  }
  assert.equal(empty.health, 90)
})

test("every worker born adds a point of health, to 100, and a region that began hungry gains nothing", () => {
  assert.equal(HEALTH_PER_BIRTH, 1)
  const food = FOOD_GROWTH_REFERENCE * 3
  const { world, region } = setup({ workers: 40, soldiers: 10, popMax: 500, morale: 100, health: 70, resources: { food, timber: 0, ore: 0, stone: 0 } })
  let births = 0
  for (let tick = 1; tick <= 60; tick++) {
    world.tick = tick
    region.resources.food = food
    region.health = 60 // far from the cap, and quality is not what is being measured
    const workers = region.workers
    applyPopulationGrowth(world)
    const born = region.workers - workers
    births += born
    assert.equal(region.health - 60, born * HEALTH_PER_BIRTH, `tick ${tick}: ${born} born`)
  }
  assert.ok(births >= 5, `workers were born (${births})`)

  // The cap is 100.
  const near = setup({ workers: 40, soldiers: 10, popMax: 500, morale: 100, health: 100, resources: { food, timber: 0, ore: 0, stone: 0 } })
  for (let tick = 1; tick <= 40; tick++) {
    near.world.tick = tick
    near.region.resources.food = food
    applyPopulationGrowth(near.world)
    assert.equal(near.region.health, 100)
  }

  // Began with no food, harvested, and bore workers: it lost its 3 to 6 and gained none back.
  const lean = setup({ workers: 40, soldiers: 10, farmers: 5, popMax: 500, morale: 100, health: 100 })
  let bornWhileHungry = 0
  for (let tick = 1; tick <= 200; tick++) {
    lean.world.tick = tick
    Object.assign(lean.region, { health: 100, farmProgress: 1000, farmability: 1, workers: 40 })
    lean.region.resources.food = 0
    applyPopulationGrowth(lean.world)
    bornWhileHungry += lean.region.workers - 40
    const lost = 100 - lean.region.health
    assert.ok(lost >= HUNGER_HEALTH_LOSS_MIN && lost <= HUNGER_HEALTH_LOSS_MAX, `tick ${tick}: lost ${lost}`)
  }
  assert.ok(bornWhileHungry > 0, "workers were born on those hungry ticks")
})

test("a boat that begins the tick with no food loses 3 to 6 health and mends none; one with food mends a point", () => {
  const { world, nation, region } = setup({ workers: 40, soldiers: 20, popMax: 200 })
  const boat = floatBoat(world, region, nation.id)
  const seen = new Set<number>()
  for (let tick = 1; tick <= 400; tick++) {
    world.tick = tick
    boat.health = 60
    boat.resources.food = 0
    feedBoats(world, hungerAtStart(world))
    seen.add(60 - boat.health)
  }
  assert.deepEqual([...seen].sort(), [3, 4, 5, 6])

  // Fed at the start, empty after eating: no health lost.
  boat.health = 60
  boat.resources.food = 1
  const crew = boat.workers + boat.soldiers + boat.farmers
  assert.ok(Math.floor(crew / 20) >= 1, "the crew eats at least a food")
  feedBoats(world, hungerAtStart(world))
  assert.equal(boat.resources.food, 0)
  assert.equal(boat.health, 60)

  boat.health = 50
  boat.resources.food = 0
  recoverBoats(world)
  assert.equal(boat.health, 50, "no food, no mending")
  boat.resources.food = 20
  recoverBoats(world)
  assert.equal(boat.health, 51)
  recoverBoats(world, { regions: new Set(), boats: new Set([boat.id]) })
  assert.equal(boat.health, 51, "hungry at the start of the tick, so it mends none")
})
