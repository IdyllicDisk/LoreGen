import assert from "node:assert/strict"
import { test } from "node:test"
import {
  acceptOrder,
  advanceTick,
  applyPopulationGrowth,
  buildInfo,
  claimNation,
  createWorld,
  foodUpkeep,
  nationSize,
  publicMap,
  regionById,
  slotLimit,
  statusFor,
} from "./index.js"
import { boatAt, boatById } from "./boats.js"
import { ASSEMBLE_TICKS, LAND_TICKS, developDurationTicks, farmQuality, farmYieldAmount, SAIL_LENGTH_PER_TICK, SAIL_MIN_TICKS, pathLength, sailDuration, seaPathLength, STARVATION_MORALE_LOSS } from "./formulas.js"
import { applyEnvironment, recoverQuietRegions } from "./environment.js"
import { parseCommand } from "../model/parse.js"
import type { Nation, OrderDraft, Region, World } from "./index.js"
import type { Boat } from "./types.js"

function quietWorld(): World {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false, economy: false })
  for (const region of world.regions) {
    region.popMax = Math.max(1, region.popMax - region.farmers)
    region.farmers = 0
  }
  return world
}

function claim(world: World, name: string): Nation {
  const result = claimNation(world, name)
  assert.ok(result.ok)
  return result.nation
}

/** A realm with a coast home region, stocked, with every slot free. */
function seaside() {
  const world = quietWorld()
  const nation = claim(world, "Seafarers")
  const home = world.regions.find((region) => region.ownerId === nation.id)!
  home.terrain = "coast"
  home.workers = 40
  home.soldiers = 20
  home.farmers = 6
  home.popMax = 200
  home.resources = { food: 500, timber: 80, ore: 40, stone: 30 }
  home.morale = 60
  return { world, nation, home }
}

const assemble = (world: World, nation: Nation, home: Region, extra: Partial<OrderDraft> = {}) =>
  acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 10, soldiers: 5, farmers: 2, cargo: { food: 100, timber: 20 }, ...extra })

function floatBoat(world: World, nation: Nation, home: Region, extra: Partial<OrderDraft> = {}): Boat {
  const result = assemble(world, nation, home, extra)
  assert.ok(result.ok, result.ok ? "" : result.message)
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  const boat = world.boats[world.boats.length - 1]!
  assert.equal(boat.readyTick, undefined, "the boat is finished")
  return boat
}

function runUntil(world: World, order: { resolvesAtTick: number }): void {
  while (world.tick < order.resolvesAtTick) advanceTick(world)
}

test("assemble boat takes people and cargo from a coast region you own, and defaults anything left out to 0", () => {
  const { world, nation, home } = seaside()
  const result = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 4 })
  assert.ok(result.ok)
  assert.equal(world.boats.length, 1)
  const boat = world.boats[0]!
  assert.deepEqual([boat.workers, boat.soldiers, boat.farmers], [4, 0, 0])
  assert.deepEqual(boat.resources, { food: 0, timber: 0, ore: 0, stone: 0 })
  assert.equal(home.workers, 36)
})

test("assemble boat moves every listed number off the region and onto the boat", () => {
  const { world, nation, home } = seaside()
  const result = acceptOrder(world, nation.id, {
    type: "assemble",
    targetRegionId: home.id,
    workers: 10,
    soldiers: 5,
    farmers: 2,
    cargo: { food: 100, timber: 20, ore: 7, stone: 3 },
  })
  assert.ok(result.ok)
  const boat = world.boats[0]!
  assert.deepEqual([boat.workers, boat.soldiers, boat.farmers], [10, 5, 2])
  assert.deepEqual(boat.resources, { food: 100, timber: 20, ore: 7, stone: 3 })
  assert.deepEqual([home.workers, home.soldiers, home.farmers], [30, 15, 4])
  assert.deepEqual(home.resources, { food: 400, timber: 60, ore: 33, stone: 27 })
})

test("a boat afloat sees the region it lies off as a neighbouring region, and loses it when it leaves", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const info = () => buildInfo(world, nation.id)!
  // Out at sea, off a region far from anything the realm holds and no neighbour of it.
  const shore = world.regions.find((region) => region.ownerId === null && !home.neighbors.includes(region.id) && region.id !== home.id)!
  boat.regionId = shore.id
  assert.ok(info().borderRegions.some((sheet) => sheet.id === shore.id), "the shore is on the border list, with its card")
  assert.ok(!info().ownRegions.some((sheet) => sheet.id === shore.id), "it is not made yours")
  assert.ok(!buildInfo(world, claim(world, "Strangers").id)!.borderRegions.some((sheet) => sheet.id === shore.id), "another realm's view is unchanged")

  // Listed once, even when it is also a neighbour of the realm's land.
  const near = world.regions.find((region) => region.id === home.neighbors[0])!
  boat.regionId = near.id
  assert.equal(info().borderRegions.filter((sheet) => sheet.id === near.id).length, 1)

  // A boat off the realm's own shore adds nothing, and the sheet is not duplicated among its own regions.
  boat.regionId = home.id
  assert.ok(!info().borderRegions.some((sheet) => sheet.id === home.id))
  assert.equal(info().ownRegions.filter((sheet) => sheet.id === home.id).length, 1)

  // Once the boat is gone, so is the view.
  boat.regionId = shore.id
  world.boats = world.boats.filter((item) => item.id !== boat.id)
  assert.ok(!info().borderRegions.some((sheet) => sheet.id === shore.id))
})

test("assemble boat is refused without a worker, soldier or farmer, even with cargo", () => {
  const { world, nation, home } = seaside()
  for (const draft of [{}, { cargo: { food: 50 } }, { workers: 0, soldiers: 0, farmers: 0 }]) {
    const result = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, ...draft })
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.message, /at least 1 worker, soldier or farmer/)
  }
  assert.equal(world.boats.length, 0)
  assert.equal(home.resources.food, 500)
  assert.equal(slotLimit(nation.skill), 2)
  assert.equal(statusFor(world, nation.id)!.slotsUsed, 0)
})

test("assemble boat is refused on inland, unowned or short-handed regions, and for bad numbers, and changes nothing", () => {
  const { world, nation, home } = seaside()
  const inland = regionById(world, home.neighbors[0]!)
  inland.ownerId = nation.id
  inland.terrain = "plains"
  const foreign = world.regions.find((region) => region.id !== home.id && region.ownerId === null)!
  foreign.terrain = "coast"
  const cases: [OrderDraft, RegExp][] = [
    [{ type: "assemble", targetRegionId: inland.id, workers: 1 }, /coast/],
    [{ type: "assemble", targetRegionId: foreign.id, workers: 1 }, /not yours/],
    [{ type: "assemble", targetRegionId: 9999, workers: 1 }, /Unknown region/],
    [{ type: "assemble", targetRegionId: home.id, workers: 41 }, /idle workers/],
    [{ type: "assemble", targetRegionId: home.id, soldiers: 21 }, /idle soldiers/],
    [{ type: "assemble", targetRegionId: home.id, farmers: 7 }, /farmers/],
    [{ type: "assemble", targetRegionId: home.id, workers: 1, cargo: { food: 501 } }, /food/],
    [{ type: "assemble", targetRegionId: home.id, workers: 1, cargo: { stone: 31 } }, /stone/],
    [{ type: "assemble", targetRegionId: home.id, workers: -1, soldiers: 3 }, /whole number/],
    [{ type: "assemble", targetRegionId: home.id, workers: 1.5 }, /whole number/],
    [{ type: "assemble", targetRegionId: home.id, workers: 1, cargo: { ore: -4 } }, /whole number/],
  ]
  for (const [draft, pattern] of cases) {
    const result = acceptOrder(world, nation.id, draft)
    assert.equal(result.ok, false, JSON.stringify(draft))
    if (!result.ok) assert.match(result.message, pattern)
  }
  assert.equal(world.boats.length, 0)
  assert.equal(home.workers, 40)
  assert.equal(home.resources.food, 500)
})

test("a boat is invisible and idle while it is assembled, appears on the public map after 2 ticks, and holds a slot meanwhile", () => {
  const { world, nation, home } = seaside()
  assert.ok(assemble(world, nation, home).ok)
  assert.equal(statusFor(world, nation.id)!.slotsUsed, 1)
  assert.equal(publicMap(world).boats.length, 0)
  const boat = world.boats[0]!
  const refused = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: home.neighbors[0]! })
  assert.equal(refused.ok, false)
  advanceTick(world)
  assert.equal(publicMap(world).boats.length, 0)
  advanceTick(world)
  const shown = publicMap(world).boats
  assert.equal(shown.length, 1)
  assert.equal(shown[0]!.regionId, home.id)
  assert.equal(shown[0]!.ownerId, nation.id)
  assert.equal(statusFor(world, nation.id)!.slotsUsed, 0)
  assert.equal(buildInfo(world, nation.id)!.ownBoats[0]!.workers, 10)
})

test("only one boat can lie off a shore: another nation's boat blocks assembling, and so does a boat still being built", () => {
  const { world, nation, home } = seaside()
  assert.ok(assemble(world, nation, home).ok)
  const early = assemble(world, nation, home, { cargo: { food: 1 } })
  assert.equal(early.ok, false)
  if (!early.ok) assert.match(early.message, /still being assembled/)
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  world.boats[0]!.nationId = claim(world, "Rivals").id
  const taken = assemble(world, nation, home, { cargo: { food: 1 } })
  assert.equal(taken.ok, false)
  if (!taken.ok) assert.match(taken.message, /Another nation's boat/)
})

test("assembling again where one of your boats lies loads it: people and goods go aboard, the same boat stays", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const before = { workers: boat.workers, soldiers: boat.soldiers, farmers: boat.farmers, food: boat.resources.food, ore: boat.resources.ore }
  const region = { workers: home.workers, soldiers: home.soldiers, farmers: home.farmers, food: home.resources.food, ore: home.resources.ore }
  home.training = 80
  boat.training = 20
  const result = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 3, soldiers: 5, farmers: 1, cargo: { food: 50, ore: 9 } })
  assert.ok(result.ok, result.ok ? "" : result.message)
  if (result.ok) assert.match(result.message, /Load Boat \d+/)
  assert.equal(world.boats.length, 1, "no second boat")
  assert.deepEqual([boat.workers, boat.soldiers, boat.farmers], [before.workers + 3, before.soldiers + 5, before.farmers + 1])
  assert.deepEqual([boat.resources.food, boat.resources.ore], [before.food + 50, before.ore + 9])
  assert.deepEqual([home.workers, home.soldiers, home.farmers, home.resources.food, home.resources.ore], [region.workers - 3, region.soldiers - 5, region.farmers - 1, region.food - 50, region.ore - 9])
  assert.equal(boat.training, Math.round((before.soldiers * 20 + 5 * 80) / (before.soldiers + 5)), "arriving soldiers blend into the boat's training")
  assert.equal(statusFor(world, nation.id)!.slotsUsed, 1, "loading takes a slot")
  assert.match(statusFor(world, nation.id)!.orders[0]!.text, /^load Boat/)
})

test("a boat that is being loaded is busy until the loading is done", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const result = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, cargo: { food: 5 } })
  assert.ok(result.ok)
  const order = world.orders.find((item) => item.type === "assemble" && item.status === "active")!
  const busy = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: home.neighbors[0]! })
  assert.equal(busy.ok, false)
  if (!busy.ok) assert.match(busy.message, /already has an order/)
  const again = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, cargo: { food: 5 } })
  assert.equal(again.ok, false)
  runUntil(world, order)
  assert.equal(order.status, "resolved")
  assert.equal(boatById(world, boat.id)!.readyTick, undefined)
  assert.ok(acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: home.neighbors[0]! }).ok, "free again")
})

test("loading needs no new people when the boat already has a crew, but must name something to load", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home, { workers: 2, soldiers: 0, farmers: 0, cargo: {} })
  const empty = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.match(empty.message, /Say what to load/)
  const cargo = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, cargo: { timber: 10, stone: 4 } })
  assert.ok(cargo.ok, cargo.ok ? "" : cargo.message)
  assert.deepEqual([boat.resources.timber, boat.resources.stone], [10, 4])
  assert.equal(boat.workers, 2)
})

test("loading is refused when the region lacks what is asked, and changes nothing", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const food = home.resources.food
  const result = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 1, cargo: { food: food + 1 } })
  assert.equal(result.ok, false)
  assert.equal(home.resources.food, food)
  assert.equal(boat.workers, 10)
  assert.equal(statusFor(world, nation.id)!.slotsUsed, 0)
})

test("a boat off a neighbouring region lets two rival nations see each other's boats, and no one else", () => {
  const { world, nation, home } = seaside()
  const mine = floatBoat(world, nation, home, { workers: 7, soldiers: 3, farmers: 0, cargo: { food: 40 } })
  const neighbour = regionById(world, home.neighbors[0]!)
  const { enemy, boat: theirs } = enemyAt(world, neighbour, 2)
  assert.deepEqual(buildInfo(world, nation.id)!.ownBoats.map((b) => b.id), [mine.id])
  assert.ok(acceptOrder(world, enemy.id, { type: "fish", targetRegionId: -1, boatId: theirs.id, workers: 2 }).ok, "their boat is busy fishing")
  const seen = buildInfo(world, nation.id)!.borderBoats
  assert.deepEqual(seen.map((b) => b.id), [theirs.id])
  assert.equal(seen[0]!.workers + seen[0]!.fishing, 5)
  assert.equal(seen[0]!.food, 50)
  assert.equal(seen[0]!.ownerName, enemy.name)
  assert.equal(seen[0]!.order, null, "their orders stay hidden")
  assert.equal(seen[0]!.busy, false)
  const back = buildInfo(world, enemy.id)!.borderBoats
  assert.deepEqual(back.map((b) => b.id), [mine.id], "and they see mine")
  assert.equal(back[0]!.soldiers, 3)
  const stranger = claim(world, "Strangers")
  assert.deepEqual(buildInfo(world, stranger.id)!.borderBoats, [])
  // Move their boat two shores away: no longer beside.
  const far = world.regions.find((r) => r.id !== home.id && !home.neighbors.includes(r.id))!
  theirs.regionId = far.id
  assert.deepEqual(buildInfo(world, nation.id)!.borderBoats, [])
})

test("fish takes as long and yields as much as a farm Develop, puts the catch aboard the boat, and does not wear the shore", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  home.farmability = 0.8
  home.temperature = 20
  const before = { food: boat.resources.food, regionFood: home.resources.food, farmability: home.farmability, wealth: nation.wealth }
  const populationBefore = nationSize(world, nation.id).population
  const result = acceptOrder(world, nation.id, { type: "fish", targetRegionId: -1, boatId: boat.id, workers: 6 })
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(boat.workers, 4, "6 of the 10 workers went fishing")
  assert.equal(nationSize(world, nation.id).population, populationBefore, "fishing workers still count as the nation's people")
  const order = world.orders.find((item) => item.boatId === boat.id && item.type === "fish")!
  const expected = farmYieldAmount(6, 0.8, 20, 0)
  assert.equal(order.resolvesAtTick - world.tick, developDurationTicks(6, farmQuality(0.8, 20)), "the same duration as developing a farm")
  runUntil(world, order)
  assert.equal(order.status, "resolved")
  assert.equal(boat.workers, 10)
  assert.equal(boat.resources.food, before.food + expected, "the catch came aboard the boat")
  assert.equal(home.resources.food, before.regionFood, "none of it went to the region")
  assert.equal(home.farmability, before.farmability, "fishing leaves the shore's farmability alone")
  assert.equal(nation.wealth, before.wealth + expected)
})

test("fish needs a boat of yours that is idle, and at least 1 idle worker aboard", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const cases: [Partial<OrderDraft>, RegExp][] = [
    [{ boatId: 999, workers: 1 }, /no boat 999/],
    [{ boatId: boat.id, workers: 0 }, /at least 1 worker/],
    [{ boatId: boat.id, workers: 11 }, /idle workers/],
    [{ workers: 1 }, /which boat/i],
  ]
  for (const [draft, pattern] of cases) {
    const result = acceptOrder(world, nation.id, { type: "fish", targetRegionId: -1, ...draft })
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.message, pattern)
  }
  assert.ok(acceptOrder(world, nation.id, { type: "fish", targetRegionId: -1, boatId: boat.id, workers: 2 }).ok)
  const busy = acceptOrder(world, nation.id, { type: "fish", targetRegionId: -1, boatId: boat.id, workers: 2 })
  assert.equal(busy.ok, false)
  if (!busy.ok) assert.match(busy.message, /already has an order/)
  const rival = claim(world, "Rivals")
  const stolen = acceptOrder(world, rival.id, { type: "fish", targetRegionId: -1, boatId: boat.id, workers: 1 })
  assert.equal(stolen.ok, false)
  if (!stolen.ok) assert.match(stolen.message, /not yours/)
})

test("people aboard eat like people in a region, and nobody is born on a boat", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: true })
  const nation = claim(world, "Growing")
  const home = world.regions.find((region) => region.ownerId === nation.id)!
  home.terrain = "coast"
  home.workers = 40
  home.soldiers = 10
  home.farmers = 0
  home.popMax = 400
  home.resources.food = 5000
  const boat = floatBoat(world, nation, home, { workers: 20, soldiers: 0, farmers: 0, cargo: { food: 1000 } })
  const food = boat.resources.food
  const people = boat.workers
  for (let i = 0; i < 5; i++) advanceTick(world)
  assert.equal(boat.workers, people, "no births aboard")
  assert.equal(boat.resources.food, food - 5 * foodUpkeep(people))
})

test("a boat that runs out of food loses morale each tick", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home, { cargo: {} })
  boat.morale = 60
  applyPopulationGrowth(world)
  assert.equal(boat.morale, 60 - STARVATION_MORALE_LOSS)
  boat.resources.food = 10_000
  boat.morale = 60
  applyPopulationGrowth(world)
  assert.equal(boat.morale, 60, "a fed boat keeps its morale")
})

test("bandits and riots can start aboard a boat and bandits steal its cargo", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home, { workers: 25, soldiers: 0, farmers: 0, cargo: { food: 300, timber: 50 } })
  boat.morale = 10
  let riot = false
  let bandits = false
  for (let i = 0; i < 400 && !(riot && bandits); i++) {
    boat.morale = Math.min(boat.morale, 20)
    applyEnvironment(world)
    riot ||= world.conflicts.some((item) => item.boatId === boat.id && item.kind === "riot")
    bandits ||= world.conflicts.some((item) => item.boatId === boat.id && item.kind === "bandits")
    world.tick++
  }
  assert.ok(riot, "a riot broke out aboard")
  assert.ok(bandits, "bandits appeared aboard")
  for (let i = 0; i < 6; i++) {
    applyEnvironment(world)
    world.tick++
  }
  assert.ok(boat.resources.food < 300 || boat.resources.timber < 50, "bandits stole something")
  recoverQuietRegions(world)
})

test("sail takes longer the further the destination, from the length of the border paths between regions", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const far = world.regions
    .filter((region) => region.id !== home.id)
    .sort((a, b) => (seaPathLength(world.regions, home.id, b.id) ?? 0) - (seaPathLength(world.regions, home.id, a.id) ?? 0))[0]!
  const near = regionById(world, home.neighbors[0]!)
  const nearLength = seaPathLength(world.regions, home.id, near.id)!
  const farLength = seaPathLength(world.regions, home.id, far.id)!
  assert.ok(farLength > nearLength)
  assert.equal(sailDuration(nearLength), Math.max(SAIL_MIN_TICKS, Math.ceil(nearLength / SAIL_LENGTH_PER_TICK)))
  assert.ok(sailDuration(farLength) > sailDuration(nearLength))
  const result = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: far.id })
  assert.ok(result.ok, result.ok ? "" : result.message)
  const order = world.orders.find((item) => item.type === "sail")!
  assert.equal(order.resolvesAtTick - world.tick, sailDuration(farLength))
  assert.equal(boat.regionId, home.id, "the boat stays put while it sails")
  runUntil(world, order)
  assert.equal(boat.regionId, far.id)
  assert.equal(order.status, "resolved")
})

test("sail is refused to the same shore, to an unknown region, or onto your own boat", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const dest = regionById(world, home.neighbors[0]!)
  const same = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: home.id })
  assert.equal(same.ok, false)
  const unknown = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: 9999 })
  assert.equal(unknown.ok, false)
  dest.terrain = "coast"
  dest.ownerId = nation.id
  dest.workers = 5
  const second = floatBoat(world, nation, dest, { workers: 3, soldiers: 0, farmers: 0, cargo: {} })
  const own = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: dest.id })
  assert.equal(own.ok, false)
  if (!own.ok) assert.match(own.message, /already lies off/)
  assert.equal(boatAt(world, dest.id)!.id, second.id)
})

function enemyAt(world: World, dest: Region, soldiers: number): { enemy: Nation; boat: Boat } {
  const enemy = claim(world, "Corsairs")
  const base = world.regions.find((region) => region.ownerId === enemy.id)!
  base.terrain = "coast"
  base.soldiers = soldiers + 5
  base.workers = 10
  base.popMax = 200
  base.morale = 60
  base.resources.food = 300
  const result = acceptOrder(world, enemy.id, { type: "assemble", targetRegionId: base.id, workers: 5, soldiers, farmers: 0, cargo: { food: 50 } })
  assert.ok(result.ok, result.ok ? "" : result.message)
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  const boat = world.boats.find((item) => item.nationId === enemy.id)!
  boat.regionId = dest.id
  // The corsairs are at war with every player already in the world, so their boats and land can be fought.
  for (const other of world.nations) if (!other.isBot && other.id !== enemy.id) world.wars.push({ a: other.id, b: enemy.id, declaredBy: other.id, startedTick: world.tick })
  return { enemy, boat }
}

test("sailing next to an enemy boat attacks it with every soldier aboard, and a win sinks the other boat", () => {
  const { world, nation, home } = seaside()
  const mine = floatBoat(world, nation, home, { soldiers: 20, workers: 3, farmers: 0, cargo: { food: 50 } })
  const dest = regionById(world, home.neighbors[0]!)
  const { boat: theirs } = enemyAt(world, dest, 1)
  const result = acceptOrder(world, nation.id, { type: "sail", boatId: mine.id, targetRegionId: dest.id })
  assert.ok(result.ok)
  const order = world.orders.find((item) => item.type === "sail" && item.boatId === mine.id)!
  runUntil(world, order)
  assert.equal(order.status, "resolved")
  assert.equal(mine.regionId, dest.id)
  assert.equal(boatById(world, theirs.id), undefined, "the beaten boat went down")
  assert.ok(mine.soldiers <= 20 && mine.soldiers > 0)
})

test("a sail order fails when the attack on the boat there fails, and the boat stays where it was", () => {
  const { world, nation, home } = seaside()
  const mine = floatBoat(world, nation, home, { soldiers: 1, workers: 5, farmers: 0, cargo: {} })
  const dest = regionById(world, home.neighbors[0]!)
  const { boat: theirs } = enemyAt(world, dest, 18)
  const result = acceptOrder(world, nation.id, { type: "sail", boatId: mine.id, targetRegionId: dest.id })
  assert.ok(result.ok)
  const order = world.orders.find((item) => item.type === "sail" && item.boatId === mine.id)!
  runUntil(world, order)
  const outcome = order.status
  assert.notEqual(outcome, "active")
  assert.equal(mine.regionId, home.id, "the attack failed, so the boat did not arrive")
  assert.ok(boatById(world, theirs.id), "their boat still floats")
  assert.equal(mine.soldiers, 0, "the attackers died")
})

test("land at your own coast region brings every person and all cargo ashore and removes the boat", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const food = boat.resources.food
  const timber = boat.resources.timber
  const before = { workers: home.workers, soldiers: home.soldiers, farmers: home.farmers, food: home.resources.food, timber: home.resources.timber }
  const result = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.ok(result.ok, result.ok ? "" : result.message)
  const order = world.orders.find((item) => item.type === "land")!
  assert.equal(order.resolvesAtTick - world.tick, LAND_TICKS)
  const aboard = { workers: boat.workers, soldiers: boat.soldiers, farmers: boat.farmers }
  runUntil(world, order)
  assert.equal(order.status, "resolved")
  assert.equal(world.boats.length, 0)
  assert.equal(home.workers, before.workers + aboard.workers)
  assert.equal(home.soldiers, before.soldiers + aboard.soldiers)
  assert.equal(home.farmers, before.farmers + aboard.farmers)
  assert.equal(home.resources.food, before.food + food)
  assert.equal(home.resources.timber, before.timber + timber)
})

test("land is refused when the boat is not on the shores of a coast region", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const inland = regionById(world, home.neighbors[0]!)
  inland.terrain = "plains"
  boat.regionId = inland.id
  const result = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.message, /not on the shores of a coast region/)
  assert.equal(world.orders.filter((item) => item.type === "land").length, 0)
})

test("landing at a region you do not own is an attack with every soldier aboard; a win takes the region and everything comes ashore", () => {
  const { world, nation, home } = seaside()
  home.soldiers = 60
  const boat = floatBoat(world, nation, home, { soldiers: 30, workers: 4, farmers: 2, cargo: { food: 60 } })
  const target = regionById(world, home.neighbors[0]!)
  target.terrain = "coast"
  target.ownerId = null
  target.soldiers = 0
  target.workers = 0
  target.farmers = 0
  boat.regionId = target.id
  const result = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.ok(result.ok, result.ok ? "" : result.message)
  const order = world.orders.find((item) => item.type === "land")!
  runUntil(world, order)
  assert.equal(order.status, "resolved")
  assert.equal(target.ownerId, nation.id)
  assert.ok(target.soldiers > 0)
  assert.equal(target.workers, 4)
  assert.equal(target.farmers, 2)
  assert.ok(target.resources.food >= 60 - 5)
  assert.equal(world.boats.length, 0)
})

test("a failed landing leaves the boat afloat with its survivors and the region unchanged", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home, { soldiers: 2, workers: 4, farmers: 0, cargo: { food: 60 } })
  const { enemy } = enemyAt(world, home, 0)
  world.boats = world.boats.filter((item) => item.nationId !== enemy.id)
  const target = regionById(world, home.neighbors[0]!)
  target.terrain = "coast"
  target.ownerId = enemy.id
  target.soldiers = 60
  target.training = 80
  target.morale = 90
  boat.regionId = target.id
  const result = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.ok(result.ok)
  const order = world.orders.find((item) => item.type === "land")!
  runUntil(world, order)
  assert.equal(target.ownerId, enemy.id)
  assert.ok(boatById(world, boat.id), "the boat is still there")
  assert.equal(boat.workers, 4)
  assert.equal(boat.resources.food <= 60, true)
})

test("landing at an enemy coast without soldiers is refused up front", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home, { soldiers: 0, workers: 4, farmers: 0, cargo: {} })
  const target = regionById(world, home.neighbors[0]!)
  target.terrain = "coast"
  target.ownerId = null
  boat.regionId = target.id
  const result = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.message, /no soldiers/)
})

test("a boat with nobody aboard is abandoned and drifts away", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home, { workers: 1, soldiers: 0, farmers: 0 })
  boat.workers = 0
  advanceTick(world)
  assert.equal(world.boats.length, 0)
})

test("boats count towards a nation's population", () => {
  const { world, nation, home } = seaside()
  const before = nationSize(world, nation.id).population
  floatBoat(world, nation, home)
  assert.equal(nationSize(world, nation.id).population, before, "the people now aboard still count")
})

test("old saves without boats load with an empty fleet", async () => {
  const { normalizeWorld } = await import("./index.js")
  const old = quietWorld() as unknown as Record<string, unknown>
  delete old.boats
  delete old.nextBoatId
  const fixed = normalizeWorld(old as unknown as World)
  assert.deepEqual(fixed.boats, [])
  assert.equal(fixed.nextBoatId, 1)
})

test("pathLength is symmetric and seaPathLength never beats the straight line", () => {
  const { world } = seaside()
  const [a, b] = [world.regions[0]!, world.regions[world.regions.length - 1]!]
  assert.equal(pathLength(a, b), pathLength(b, a))
  assert.ok(seaPathLength(world.regions, a.id, b.id)! >= pathLength(a, b) - 1e-6)
})

// ---- commands -------------------------------------------------------------------------------------------------------

test("the boat commands parse into drafts", () => {
  const { world, nation, home } = seaside()
  const parse = (text: string) => parseCommand(text, world, nation.id)
  const assembled = parse(`assemble boat at ${home.name} with 5 workers, 2 soldiers and 10 food`)
  assert.ok(assembled.ok)
  if (assembled.ok) {
    assert.equal(assembled.draft.type, "assemble")
    assert.equal(assembled.draft.targetRegionId, home.id)
    assert.equal(assembled.draft.workers, 5)
    assert.equal(assembled.draft.soldiers, 2)
    assert.equal(assembled.draft.farmers, undefined)
    assert.deepEqual(assembled.draft.cargo, { food: 10 })
  }
  const all = parse(`assemble boat at ${home.id} with 1 worker, 2 soldiers, 3 farmers, 4 food, 5 timber, 6 ore, 7 stone`)
  assert.ok(all.ok)
  if (all.ok) assert.deepEqual(all.draft.cargo, { food: 4, timber: 5, ore: 6, stone: 7 })
  const bare = parse(`assemble boat at ${home.name}`)
  assert.ok(bare.ok)
  const fish = parse("fish boat 3 with 5 workers")
  assert.ok(fish.ok)
  if (fish.ok) assert.deepEqual([fish.draft.type, fish.draft.boatId, fish.draft.workers], ["fish", 3, 5])
  const sail = parse(`sail boat 2 to ${home.name}`)
  assert.ok(sail.ok)
  if (sail.ok) assert.deepEqual([sail.draft.type, sail.draft.boatId, sail.draft.targetRegionId], ["sail", 2, home.id])
  const land = parse("land boat 7")
  assert.ok(land.ok)
  if (land.ok) assert.deepEqual([land.draft.type, land.draft.boatId], ["land", 7])
})

test("malformed boat commands say what is wrong", () => {
  const { world, nation, home } = seaside()
  const parse = (text: string) => parseCommand(text, world, nation.id)
  for (const text of [
    `assemble boat at ${home.name} with 5 workers and 3 workers`,
    `assemble boat at ${home.name} with lots of workers`,
    `assemble boat at Nowhere with 5 workers`,
    "assemble",
    "fish",
    "fish boat 3",
    "sail boat 3",
    "sail boat 3 to Nowhere",
    "land",
    "land boat",
  ]) {
    assert.equal(parse(text).ok, false, text)
  }
})

// ---- trouble ashore and at sea -------------------------------------------------------------------------------------

test("landing at your own region is refused when it has no room, and stops with the boat still afloat if the room goes while landing", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  const people = boat.workers + boat.soldiers + boat.farmers
  home.popMax = home.workers + home.soldiers + home.farmers + people - 1
  const full = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.equal(full.ok, false)
  if (!full.ok) assert.match(full.message, /room for only 16/)
  home.popMax = 500
  assert.ok(acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id }).ok)
  const order = world.orders.find((item) => item.type === "land")!
  const aboard = { workers: boat.workers, soldiers: boat.soldiers, farmers: boat.farmers, food: boat.resources.food }
  home.popMax = 1 // the room disappears while the boat is coming in
  runUntil(world, order)
  assert.equal(order.status, "interrupted")
  assert.ok(boatById(world, boat.id), "the boat is still afloat")
  assert.deepEqual({ workers: boat.workers, soldiers: boat.soldiers, farmers: boat.farmers, food: boat.resources.food }, aboard)
  assert.equal(statusFor(world, nation.id)!.slotsUsed, 0, "the slot is free again")
})

test("a boat sunk while another of its orders runs ends that order and frees the slot", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  assert.ok(acceptOrder(world, nation.id, { type: "fish", targetRegionId: -1, boatId: boat.id, workers: 3 }).ok)
  const order = world.orders.find((item) => item.type === "fish")!
  world.boats = world.boats.filter((item) => item.id !== boat.id) // sunk by someone else
  advanceTick(world)
  assert.equal(order.status, "interrupted")
  assert.equal(order.lockedWorkers, 0)
  assert.equal(statusFor(world, nation.id)!.slotsUsed, 0)
})

test("landing on another nation's coast needs a war on it: refused in peace or with an ally, an attack once at war", () => {
  const { world, nation, home } = seaside()
  home.soldiers = 60
  const boat = floatBoat(world, nation, home, { soldiers: 30, workers: 3, farmers: 0, cargo: {} })
  const rival = claim(world, "Allies")
  const shore = regionById(world, home.neighbors[0]!)
  shore.terrain = "coast"
  shore.ownerId = rival.id
  shore.soldiers = 0
  boat.regionId = shore.id
  const peace = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.equal(peace.ok, false)
  assert.match(peace.ok ? "" : peace.message, /not at war with them\. Declare war first/)
  nation.alliances.push({ nationId: rival.id, endsTick: 1_000_000 })
  rival.alliances.push({ nationId: nation.id, endsTick: 1_000_000 })
  assert.equal(acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id }).ok, false, "nor on an ally's")
  nation.alliances.length = 0
  rival.alliances.length = 0
  world.wars.push({ a: nation.id, b: rival.id, declaredBy: nation.id, startedTick: world.tick })
  const war = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.ok(war.ok, war.ok ? "" : war.message)
  // Peace made while the boat waits to land: the landing is called off.
  world.wars = []
  runUntil(world, war.order)
  assert.equal(shore.ownerId, rival.id)
  assert.equal(war.order.status, "interrupted")
})

test("sail is refused to a shore where the boat of a nation you are not at war with lies, and fights an enemy's there", () => {
  const { world, nation, home } = seaside()
  const mine = floatBoat(world, nation, home, { soldiers: 10, workers: 3, farmers: 0, cargo: {} })
  const dest = regionById(world, home.neighbors[0]!)
  const { enemy } = enemyAt(world, dest, 2)
  const wars = world.wars
  world.wars = []
  for (const allied of [true, false]) {
    if (allied) {
      nation.alliances.push({ nationId: enemy.id, endsTick: 1_000_000 })
      enemy.alliances.push({ nationId: nation.id, endsTick: 1_000_000 })
    }
    const refused = acceptOrder(world, nation.id, { type: "sail", boatId: mine.id, targetRegionId: dest.id })
    assert.equal(refused.ok, false)
    if (!refused.ok) assert.match(refused.message, /not at war with them/)
    nation.alliances.length = 0
    enemy.alliances.length = 0
  }
  world.wars = wars
  assert.ok(acceptOrder(world, nation.id, { type: "sail", boatId: mine.id, targetRegionId: dest.id }).ok)
})

test("boat orders take a slot like any other order, and a full set of slots refuses them", () => {
  const { world, nation, home } = seaside()
  const boat = floatBoat(world, nation, home)
  assert.ok(acceptOrder(world, nation.id, { type: "fish", targetRegionId: -1, boatId: boat.id, workers: 1 }).ok)
  assert.ok(acceptOrder(world, nation.id, { type: "develop", targetRegionId: home.id, focus: "farm", workers: 1 }).ok)
  const third = assemble(world, nation, home, { cargo: {} })
  assert.equal(third.ok, false)
  if (!third.ok) assert.match(third.message, /No free action slot/)
})
