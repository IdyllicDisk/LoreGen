import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, advanceTick, claimNation, createWorld, regionById } from "./index.js"
import { compareOrderIds } from "./orders.js"
import { boatById } from "./boats.js"
import { ASSEMBLE_TICKS, seaPathLength, seaRoute } from "./formulas.js"
import type { GameOrder, Nation, Region, World } from "./index.js"

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false, economy: false })
}

function claim(world: World, name: string): { nation: Nation; home: Region } {
  const result = claimNation(world, name)
  assert.ok(result.ok)
  return { nation: result.nation, home: result.region }
}

/** Runs the clock until the order is no longer active. */
function settle(world: World, ...orders: GameOrder[]): void {
  for (let i = 0; i < 40 && orders.some((order) => order.status === "active"); i++) advanceTick(world)
}

test("order ids compare as numbers, so o9 comes before o10 and o99 before o100", () => {
  assert.ok(compareOrderIds("o9", "o10") < 0)
  assert.ok(compareOrderIds("o99", "o100") < 0)
  assert.ok(compareOrderIds("o100", "o99") > 0)
  assert.equal(compareOrderIds("o12", "o12"), 0)
  assert.deepEqual(["o100", "o9", "o10", "o99"].sort(compareOrderIds), ["o9", "o10", "o99", "o100"])
})

/**
 * Two nations that are not at war, each holding a region next to the same unclaimed target with no garrison, so the
 * first attack to arrive wins it.
 */
function twoAtOneTarget() {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm")
  const b = claim(world, "Beta Realm")
  const target = world.regions.find((region) => region.ownerId === null && region.neighbors.filter((id) => regionById(world, id).ownerId === null).length >= 2)!
  const [firstSide, secondSide] = target.neighbors.map((id) => regionById(world, id)).filter((region) => region.ownerId === null) as [Region, Region]
  firstSide.ownerId = a.nation.id
  secondSide.ownerId = b.nation.id
  for (const region of [firstSide, secondSide]) region.soldiers = 30
  target.soldiers = 0
  return { world, a: { ...a, side: firstSide }, b: { ...b, side: secondSide }, target }
}

function attack(world: World, nation: Nation, from: Region, target: Region): GameOrder {
  const result = acceptOrder(world, nation.id, { type: "attack", fromRegionId: from.id, targetRegionId: target.id, soldiers: 10 })
  assert.ok(result.ok, result.ok ? "" : result.message)
  return result.order
}

test("two attacks on the same unclaimed region on the same tick: the order given first wins, even across a digit boundary", () => {
  const { world, a, b, target } = twoAtOneTarget()
  const first = attack(world, a.nation, a.side, target)
  const second = attack(world, b.nation, b.side, target)
  first.id = "o9"
  second.id = "o10"
  first.resolvesAtTick = second.resolvesAtTick = world.tick + 2
  settle(world, first, second)
  assert.equal(target.ownerId, a.nation.id, "o9 was given before o10")
  assert.equal(first.status, "resolved")
  assert.equal(second.status, "interrupted", "the second finds the region taken by a nation it is not at war with")
  assert.equal(b.side.soldiers, 30, "its soldiers went home unharmed")
  assert.ok(world.log.some((entry) => entry.audience === b.nation.id && /not at war with Alpha Realm/.test(entry.text) && /returned to/.test(entry.text)))
})

test("the attack that arrives on the earlier tick wins, whatever its order id", () => {
  const { world, a, b, target } = twoAtOneTarget()
  const slow = attack(world, a.nation, a.side, target)
  const quick = attack(world, b.nation, b.side, target)
  slow.id = "o5"
  quick.id = "o6"
  slow.resolvesAtTick = world.tick + 3
  quick.resolvesAtTick = world.tick + 2
  settle(world, slow, quick)
  assert.equal(target.ownerId, b.nation.id)
  assert.equal(slow.status, "interrupted")
})

test("a called-off peaceful attack never hands its soldiers to the nation that took the region", () => {
  const { world, a, b, target } = twoAtOneTarget()
  const first = attack(world, a.nation, a.side, target)
  const second = attack(world, b.nation, b.side, target)
  first.id = "o1"
  second.id = "o2"
  first.resolvesAtTick = second.resolvesAtTick = world.tick + 2
  // Beta's starting region is lost while its soldiers march. Its homeland is still its own.
  b.side.ownerId = null
  const homeSoldiers = b.home.soldiers
  settle(world, first, second)
  assert.equal(target.ownerId, a.nation.id)
  const garrison = target.soldiers
  assert.equal(second.status, "interrupted")
  assert.ok(garrison <= 10, "Alpha's garrison is just Alpha's own survivors")
  assert.equal(b.home.soldiers, homeSoldiers + 10, "Beta's soldiers fell back on its nearest remaining region")
})

test("with no region left to go back to, a called-off attack disbands its soldiers", () => {
  const { world, a, b, target } = twoAtOneTarget()
  const first = attack(world, a.nation, a.side, target)
  const second = attack(world, b.nation, b.side, target)
  first.id = "o1"
  second.id = "o2"
  first.resolvesAtTick = second.resolvesAtTick = world.tick + 2
  for (const region of world.regions) if (region.ownerId === b.nation.id) region.ownerId = null
  settle(world, first, second)
  assert.equal(target.ownerId, a.nation.id)
  assert.ok(target.soldiers <= 10, "nothing was handed to Alpha")
  assert.ok(world.log.some((entry) => entry.audience === b.nation.id && /10 soldiers disbanded/.test(entry.text)))
})

/** Two nations with coast homes and one boat each, afloat off their homes. */
function twoBoats() {
  const world = quietWorld()
  const a = claim(world, "Alpha Realm")
  const b = claim(world, "Beta Realm")
  for (const { nation, home } of [a, b]) {
    home.terrain = "coast"
    Object.assign(home, { workers: 40, soldiers: 20, popMax: 200, resources: { food: 500, timber: 80, ore: 40, stone: 30 } })
    const result = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 10, soldiers: 5, farmers: 0, cargo: { food: 100 } })
    assert.ok(result.ok, result.ok ? "" : result.message)
  }
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  const boatOf = (nation: Nation) => world.boats.find((boat) => boat.nationId === nation.id)!
  return { world, a: { ...a, boat: boatOf(a.nation) }, b: { ...b, boat: boatOf(b.nation) } }
}

/** A shore that both boats can sail to, whose route from Beta's home has `between` regions in the middle (or at least that many). */
function sharedShore(world: World, a: Region, b: Region, between: number, exact = false): Region {
  const found = world.regions.find((region) => {
    if (region.id === a.id || region.id === b.id || world.boats.some((boat) => boat.regionId === region.id)) return false
    const fromB = seaRoute(world.regions, b.id, region.id)
    const fromA = seaRoute(world.regions, a.id, region.id)
    if (!fromA || !fromB) return false
    // Keep the two routes apart in the middle, so that neither boat's route runs through the other's home.
    if (fromB.route.includes(a.id) || fromA.route.includes(b.id)) return false
    const middle = fromB.route.length - 2
    return exact ? middle === between : middle >= between
  })
  assert.ok(found, "the world has such a shore")
  return found
}

/** Both boats sail to the shore; Alpha's order was given first and arrives with Beta's. Returns Beta's order. */
function race(world: World, a: { nation: Nation; boat: { id: number } }, b: { nation: Nation; boat: { id: number } }, shore: Region): { alpha: GameOrder; beta: GameOrder } {
  const first = acceptOrder(world, a.nation.id, { type: "sail", boatId: a.boat.id, targetRegionId: shore.id })
  const second = acceptOrder(world, b.nation.id, { type: "sail", boatId: b.boat.id, targetRegionId: shore.id })
  assert.ok(first.ok && second.ok, "both are accepted, because the shore is empty when they set out")
  assert.ok(first.ok && second.ok)
  first.order.id = "o9"
  second.order.id = "o10"
  first.order.resolvesAtTick = second.order.resolvesAtTick = world.tick + 2
  settle(world, first.order, second.order)
  return { alpha: first.order, beta: second.order }
}

test("seaRoute gives the route the length is measured along", () => {
  const { world, a, b } = twoBoats()
  const shore = sharedShore(world, a.home, b.home, 1)
  const found = seaRoute(world.regions, b.home.id, shore.id)!
  assert.equal(found.route[0], b.home.id)
  assert.equal(found.route[found.route.length - 1], shore.id)
  assert.equal(found.length, seaPathLength(world.regions, b.home.id, shore.id))
  for (let i = 1; i < found.route.length; i++) assert.ok(regionById(world, found.route[i - 1]!).neighbors.includes(found.route[i]!), "each step is between neighbours")
  assert.deepEqual(seaRoute(world.regions, shore.id, shore.id), { length: 0, route: [shore.id] })
})

test("a boat turned away from a shore taken in peace puts in at the last free shore on its route", () => {
  const { world, a, b } = twoBoats()
  const shore = sharedShore(world, a.home, b.home, 1)
  const route = seaRoute(world.regions, b.home.id, shore.id)!.route
  const crew = b.boat.workers + b.boat.soldiers
  const { alpha, beta } = race(world, a, b, shore)
  assert.equal(world.boats.find((boat) => boat.id === a.boat.id)!.regionId, shore.id, "the first boat arrived")
  assert.equal(alpha.status, "resolved")
  assert.equal(beta.status, "interrupted")
  assert.equal(b.boat.regionId, route[route.length - 2], "Beta's boat stopped one shore short")
  assert.equal(b.boat.workers + b.boat.soldiers, crew, "no battle, nobody lost")
  const told = world.log.find((entry) => entry.audience === b.nation.id && /could not take the shores/.test(entry.text))
  assert.ok(told && /last free shore/.test(told.text) && told.text.includes(`region ${route[route.length - 2]}`), String(told?.text))
  assert.ok(!world.log.some((entry) => entry.audience === "public" && /sank/.test(entry.text)))
})

test("if the shore before the destination is taken as well, the boat goes one further back, and stays put if every shore is taken", () => {
  const { world, a, b } = twoBoats()
  const shore = sharedShore(world, a.home, b.home, 2)
  const route = seaRoute(world.regions, b.home.id, shore.id)!.route
  const middle = route.slice(1, -1)
  const blocker = (regionId: number, id: number): void => {
    world.boats.push({ ...a.boat, id, nationId: "stranger", regionId, workers: 1, soldiers: 0 })
  }
  blocker(middle[middle.length - 1]!, 901)
  race(world, a, b, shore)
  assert.equal(b.boat.regionId, middle[middle.length - 2], "the nearest shore was taken, so the one before it")

  const second = twoBoats()
  const far = sharedShore(second.world, second.a.home, second.b.home, 1, true)
  const only = seaRoute(second.world.regions, second.b.home.id, far.id)!.route[1]!
  second.world.boats.push({ ...second.a.boat, id: 902, nationId: "stranger", regionId: only, workers: 1, soldiers: 0 })
  race(second.world, second.a, second.b, far)
  assert.equal(second.b.boat.regionId, second.b.home.id, "no free shore on the way, so it stays where it set out from")
})

test("a boat whose destination is next door has no shore between, and stays where it set out from", () => {
  const { world, a, b } = twoBoats()
  const shore = sharedShore(world, a.home, b.home, 0, true)
  race(world, a, b, shore)
  assert.equal(b.boat.regionId, b.home.id)
})
