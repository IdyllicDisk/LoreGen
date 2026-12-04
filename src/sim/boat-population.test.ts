import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, advanceTick, claimNation, createWorld, economyOf, normalizeWorld, reservedHeadcount, regionById, buildInfo } from "./index.js"
import { boatPeopleByRegion } from "./boats.js"
import { ASSEMBLE_TICKS, LAND_TICKS, taxIncome } from "./formulas.js"
import type { Nation, Region, World } from "./index.js"
import type { Boat } from "./types.js"

function seaside() {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  for (const region of world.regions) {
    region.popMax = Math.max(1, region.popMax - region.farmers)
    region.farmers = 0
  }
  const result = claimNation(world, "Seafarers")
  assert.ok(result.ok)
  const nation: Nation = result.nation
  const home = world.regions.find((region) => region.ownerId === nation.id)!
  home.terrain = "coast"
  home.workers = 40
  home.soldiers = 20
  home.farmers = 6
  home.popMax = 66
  home.resources = { food: 500, timber: 80, ore: 40, stone: 30 }
  home.morale = 60
  return { world, nation, home }
}

const total = (region: Region) => region.workers + region.soldiers + region.farmers

function launch(world: World, nation: Nation, home: Region): Boat {
  const result = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 10, soldiers: 5, farmers: 2 })
  assert.ok(result.ok, result.ok ? "" : result.message)
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  return world.boats[world.boats.length - 1]!
}

test("people aboard a boat still count towards the region they set out from, for taxes", () => {
  const { world, nation, home } = seaside()
  nation.tax = 100
  const before = economyOf(world, nation).income
  assert.equal(before, taxIncome(66, home.morale, 100))
  const boat = launch(world, nation, home)
  assert.equal(total(home), 66 - 17, "17 left the region's own count")
  assert.deepEqual([...boatPeopleByRegion(world, boat)], [[home.id, 17]])
  assert.equal(economyOf(world, nation).income, taxIncome(66, home.morale, 100), "the 17 aboard are taxed with the region")
})

test("people aboard use up the region's population max, so nobody is born into their room", () => {
  const { world, nation, home } = seaside()
  home.popMax = 66
  const boat = launch(world, nation, home)
  assert.equal(reservedHeadcount(world).get(home.id), 17)
  assert.equal(reservedHeadcount(world, boat.id).get(home.id), undefined, "a boat can be left out of the reckoning")
  world.populationGrowth = true
  const workers = home.workers
  for (let i = 0; i < 5; i++) advanceTick(world)
  assert.equal(home.workers, workers, "the region is full, so no workers are born while the people are away")
  const move = acceptOrder(world, nation.id, { type: "trade", targetRegionId: home.id, unit: "workers", wealth: 10 })
  assert.equal(move.ok, false)
  if (!move.ok) assert.match(move.message, /full/)
  assert.match(JSON.stringify(buildInfo(world, nation.id)!.ownRegions[0]), /"aboard":17/)
})

test("the boat's people can land back at a full region they set out from", () => {
  const { world, nation, home } = seaside()
  const boat = launch(world, nation, home)
  const order = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.ok(order.ok, order.ok ? "" : order.message)
  for (let i = 0; i < LAND_TICKS; i++) advanceTick(world)
  assert.equal(world.boats.length, 0)
  assert.equal(total(home), 66)
})

test("landing somewhere else moves the people's count to that region", () => {
  const { world, nation, home } = seaside()
  const other = regionById(world, home.neighbors[0]!)
  other.ownerId = nation.id
  other.terrain = "coast"
  other.workers = 5
  other.soldiers = 0
  other.farmers = 0
  other.popMax = 30
  const boat = launch(world, nation, home)
  boat.regionId = other.id
  assert.equal(reservedHeadcount(world).get(home.id), 17)
  assert.equal(reservedHeadcount(world).get(other.id), undefined, "while afloat they count at home, not where the boat is")
  const order = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.ok(order.ok, order.ok ? "" : order.message)
  for (let i = 0; i < LAND_TICKS; i++) advanceTick(world)
  assert.equal(world.boats.length, 0)
  assert.equal(total(other), 22)
  assert.equal(total(home), 49)
  assert.equal(reservedHeadcount(world).get(home.id), undefined)
})

test("a region too full to take the people refuses the landing even when others have room", () => {
  const { world, nation, home } = seaside()
  const other = regionById(world, home.neighbors[0]!)
  other.ownerId = nation.id
  other.terrain = "coast"
  other.workers = 20
  other.soldiers = 0
  other.farmers = 0
  other.popMax = 30
  const boat = launch(world, nation, home)
  boat.regionId = other.id
  const order = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.equal(order.ok, false)
  if (!order.ok) assert.match(order.message, /room for only 10 more/)
})

test("people loaded at different regions count to each, losses come off the latest loaded first, and a fallen origin counts for nothing", () => {
  const { world, nation, home } = seaside()
  const other = regionById(world, home.neighbors[0]!)
  other.ownerId = nation.id
  const boat = launch(world, nation, home)
  boat.origins = [{ regionId: home.id, people: 10 }, { regionId: other.id, people: 7 }]
  assert.deepEqual([...boatPeopleByRegion(world, boat)].sort(), [[home.id, 10], [other.id, 7]].sort())
  boat.workers -= 4
  assert.deepEqual([...boatPeopleByRegion(world, boat)].sort(), [[home.id, 10], [other.id, 3]].sort())
  other.ownerId = null
  assert.deepEqual([...boatPeopleByRegion(world, boat)], [[home.id, 10]])
  assert.equal(reservedHeadcount(world).get(other.id), undefined)
})

test("workers away fishing are still counted with the boat's origin", () => {
  const { world, nation, home } = seaside()
  const boat = launch(world, nation, home)
  const fish = acceptOrder(world, nation.id, { type: "fish", targetRegionId: -1, boatId: boat.id, workers: 6 })
  assert.ok(fish.ok, fish.ok ? "" : fish.message)
  assert.equal(boat.workers, 4)
  assert.equal(boatPeopleByRegion(world, boat).get(home.id), 17)
})

test("a boat loaded in two goes keeps count by the shore it was loaded at, and old saves are given a home", () => {
  const { world, nation, home } = seaside()
  const boat = launch(world, nation, home)
  const more = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 3 })
  assert.ok(more.ok, more.ok ? "" : more.message)
  assert.deepEqual(boat.origins, [{ regionId: home.id, people: 20 }])
  const old = JSON.parse(JSON.stringify(world)) as World
  for (const item of old.boats) delete item.origins
  const loaded = normalizeWorld(old)
  assert.deepEqual(loaded.boats[0]!.origins, [{ regionId: boat.regionId, people: boat.workers + boat.soldiers + boat.farmers }])
})
