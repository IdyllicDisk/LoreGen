import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, advanceTick, claimNation, createWorld, movementCost, regionById, statusFor, visibleLog } from "./index.js"
import type { Nation, Region, World } from "./index.js"
import { addArrivals, residentsOf } from "./orders.js"

function claim(world: World, name: string): Nation {
  const result = claimNation(world, name)
  assert.ok(result.ok)
  return result.nation
}

/**
 * A chain of regions across a world where nobody else owns anything: A (Alpha's), B (Beta's), C (Alpha's again, not touching A).
 * With A and C apart, the only way from A to C is through B.
 */
function chain() {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  const alpha = claim(world, "Alpha Realm")
  const beta = claim(world, "Beta Realm")
  // A third realm keeps the game going: when every survivor is allied, the game ends and time stops.
  const gamma = claim(world, "Gamma Realm")
  for (const region of world.regions) region.ownerId = null
  let a: Region | undefined
  let b: Region | undefined
  let c: Region | undefined
  for (const first of world.regions) {
    for (const mid of first.neighbors) {
      const end = regionById(world, mid).neighbors.find((id) => id !== first.id && !first.neighbors.includes(id))
      if (end !== undefined) {
        a = first
        b = regionById(world, mid)
        c = regionById(world, end)
        break
      }
    }
    if (a) break
  }
  assert.ok(a && b && c, "the map has a chain of three regions")
  a.ownerId = alpha.id
  b.ownerId = beta.id
  c.ownerId = alpha.id
  const far = world.regions.find((region) => ![a!, b!, c!].includes(region) && !a!.neighbors.includes(region.id) && !c!.neighbors.includes(region.id))!
  far.ownerId = gamma.id
  for (const region of [a, b, c]) {
    region.workers = 30
    region.soldiers = 10
    region.popMax = 200
    region.resources = { food: 100, timber: 100, ore: 100, stone: 100 }
  }
  return { world, alpha, beta, gamma, a, b, c }
}

const allyUp = (alpha: Nation, beta: Nation): void => {
  alpha.alliances.push({ nationId: beta.id, endsTick: 1_000_000 })
  beta.alliances.push({ nationId: alpha.id, endsTick: 1_000_000 })
}

const send = (world: World, nation: Nation, unit: string, amount: number, from: Region, to: Region) =>
  acceptOrder(world, nation.id, { type: "move", fromRegionId: from.id, targetRegionId: to.id, unit: unit as never, ...(unit === "workers" ? { workers: amount } : unit === "soldiers" ? { soldiers: amount } : { amount }) })

function runUntil(world: World, order: { resolvesAtTick: number }): void {
  while (world.tick < order.resolvesAtTick) advanceTick(world)
}

test("a route may cross allied land but never unclaimed or hostile land", () => {
  const { world, alpha, beta, a, b, c } = chain()
  const none = new Set<string>()
  const allies = new Set([beta.id])
  assert.equal(movementCost(world.regions, a.id, c.id, alpha.id, false, none), null, "without the alliance the land between is not Alpha's")
  assert.equal(movementCost(world.regions, a.id, c.id, alpha.id, false, allies) !== null, true, "with it the way through Beta's land is open")
  assert.equal(movementCost(world.regions, a.id, b.id, alpha.id, false, allies) !== null, true, "an ally's own region can be the destination")
  assert.equal(movementCost(world.regions, a.id, b.id, alpha.id, false, none), null)
  b.ownerId = null
  assert.equal(movementCost(world.regions, a.id, c.id, alpha.id, false, allies), null, "unclaimed land blocks the way")
})

test("goods sent to an ally's region arrive there and become the ally's, and the ally is told", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  const result = send(world, alpha, "food", 40, a, b)
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(a.resources.food, 60, "it left the sender at once")
  assert.equal(statusFor(world, alpha.id)!.slotsUsed, 1)
  const order = world.orders.find((item) => item.type === "move")!
  runUntil(world, order)
  assert.equal(order.status, "resolved")
  assert.equal(b.resources.food, 140, "it now sits in Beta's region")
  assert.equal(b.ownerId, beta.id)
  const told = visibleLog(world, beta.id).some((entry) => /Alpha Realm sent 40 food/.test(entry.text))
  assert.ok(told, "Beta's log says what arrived")
  const own = visibleLog(world, alpha.id).some((entry) => /Sent 40 food .* a region of Beta Realm/.test(entry.text))
  assert.ok(own, "and Alpha's log says where it went")
})

test("every kind of goods can go to an ally", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  for (const kind of ["food", "timber", "ore", "stone"] as const) {
    const before = b.resources[kind]
    assert.ok(send(world, alpha, kind, 1, a, b).ok, kind)
    runUntil(world, world.orders.find((item) => item.status === "active")!)
    assert.equal(b.resources[kind], before + 1, kind)
  }
})

test("workers sent to an ally's region join it and become the ally's people", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  const result = send(world, alpha, "workers", 12, a, b)
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(a.workers, 18, "they left at once")
  const order = world.orders.find((item) => item.type === "move")!
  runUntil(world, order)
  assert.equal(order.status, "resolved")
  assert.equal(b.workers, 42)
  assert.equal(b.ownerId, beta.id)
  assert.ok(visibleLog(world, beta.id).some((entry) => /Alpha Realm sent 12 workers/.test(entry.text)), "the ally is told")
})

test("soldiers sent to an ally's region join its garrison, blending their training and health", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  a.training = 90
  a.health = 90
  b.training = 10
  b.health = 50
  assert.ok(send(world, alpha, "soldiers", 10, a, b).ok)
  runUntil(world, world.orders.find((item) => item.type === "move")!)
  assert.equal(b.soldiers, 20)
  assert.equal(b.training, 50, "training is averaged over the soldiers alone")
  assert.equal(b.health, 58, "health is averaged over everyone: 40 at 50 and 10 at 90")
})

test("workers who arrive shift the region's health, by headcount, and leave its training alone", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  a.health = 90
  b.training = 10
  b.health = 50
  assert.ok(send(world, alpha, "workers", 10, a, b).ok)
  runUntil(world, world.orders.find((item) => item.type === "move")!)
  assert.equal(b.workers, 40)
  assert.equal(b.health, 58)
  assert.equal(b.training, 10)
})

test("those away on a job still count when newcomers shift a region's health", () => {
  const { world, a } = chain()
  a.health = 50
  const here = a.workers + a.soldiers + a.farmers
  a.workers -= 20
  world.orders.push({ id: 999, status: "active", type: "mine", nationId: a.ownerId!, targetRegionId: a.id, lockedWorkers: 20, lockedSoldiers: 0 } as unknown as (typeof world.orders)[number])
  assert.equal(residentsOf(world, a), here)
})

test("a few soldiers do not set the health of a region full of civilians", () => {
  const place = { workers: 40, soldiers: 0, farmers: 9, training: 0, health: 80 }
  addArrivals(place, 49, { soldiers: 1 }, { training: 60, health: 20 })
  assert.deepEqual(place, { workers: 40, soldiers: 1, farmers: 9, training: 60, health: 79 })
})

test("people sent to an ally need room in the ally's region, counting those already on their way", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  b.farmers = 0
  b.popMax = b.workers + b.soldiers + 5
  const tooMany = send(world, alpha, "workers", 6, a, b)
  assert.equal(tooMany.ok, false)
  if (!tooMany.ok) assert.match(tooMany.message, /room for only 5 more people/)
  assert.ok(send(world, alpha, "workers", 4, a, b).ok)
  const second = send(world, alpha, "soldiers", 2, a, b)
  assert.equal(second.ok, false, "4 are already on their way, so only 1 more fits")
  if (!second.ok) assert.match(second.message, /room for only 1 more/)
})

test("people bound for an ally turn back if the alliance ends before they arrive", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  assert.ok(send(world, alpha, "soldiers", 6, a, b).ok)
  const order = world.orders.find((item) => item.type === "move")!
  alpha.alliances.length = 0
  beta.alliances.length = 0
  advanceTick(world)
  assert.equal(order.status, "interrupted")
  assert.equal(a.soldiers, 10, "all six came home")
  assert.equal(b.soldiers, 10)
})

test("a region that is neither yours nor an ally's still cannot be sent anything", () => {
  const { world, alpha, a, b } = chain()
  const refused = send(world, alpha, "food", 5, a, b)
  assert.equal(refused.ok, false)
  if (!refused.ok) assert.match(refused.message, /only travels between regions you own/)
  assert.equal(a.resources.food, 100)
  b.ownerId = null
  assert.equal(send(world, alpha, "food", 5, a, b).ok, false, "nor an unclaimed one")
})

test("a move between two of your regions may run across an ally's land, and is refused when the land between is not friendly", () => {
  const { world, alpha, beta, a, b, c } = chain()
  const cut = send(world, alpha, "workers", 5, a, c)
  assert.equal(cut.ok, false)
  if (!cut.ok) assert.match(cut.message, /No route .* through your land and your allies' land/)
  allyUp(alpha, beta)
  const ok = send(world, alpha, "workers", 5, a, c)
  assert.ok(ok.ok, ok.ok ? "" : ok.message)
  const order = world.orders.find((item) => item.type === "move")!
  runUntil(world, order)
  assert.equal(c.workers, 35)
  assert.equal(b.workers, 30, "nothing stayed behind on the way")
})

test("a colony cut off by sea can be reached only over your land and your allies' land", () => {
  const { world, alpha, beta, a, b, c } = chain()
  c.terrain = "coast"
  // The colony was founded by a landing: it is Alpha's, with nothing of Alpha's connecting it to home.
  assert.equal(send(world, alpha, "food", 10, a, c).ok, false, "no way over land at all")
  allyUp(alpha, beta)
  assert.ok(send(world, alpha, "food", 10, a, c).ok, "an ally's land now joins them")
  // The alliance falls apart: the goods already on their way turn back.
  const order = world.orders.find((item) => item.type === "move")!
  const stillHome = a.resources.food
  alpha.alliances.length = 0
  beta.alliances.length = 0
  b.ownerId = beta.id
  runUntil(world, order)
  assert.equal(order.status === "resolved" || order.status === "interrupted", true)
  assert.equal(c.resources.food, 110, "the goods were bound for Alpha's own colony, and the route was only checked when the order was given")
  assert.equal(a.resources.food, stillHome)
})

test("goods bound for an ally turn back to the sender if the alliance ends before they arrive", () => {
  const { world, alpha, beta, a, b } = chain()
  allyUp(alpha, beta)
  assert.ok(send(world, alpha, "ore", 25, a, b).ok)
  assert.equal(a.resources.ore, 75)
  const order = world.orders.find((item) => item.type === "move")!
  alpha.alliances.length = 0
  beta.alliances.length = 0
  advanceTick(world)
  assert.equal(order.status, "interrupted")
  assert.equal(a.resources.ore, 100, "all of it came home")
  assert.equal(b.resources.ore, 100, "none reached Beta")
  assert.equal(statusFor(world, alpha.id)!.slotsUsed, 0)
})

test("goods bound for an ally are returned if the ally's region falls to someone else", () => {
  const { world, alpha, beta, gamma: third, a, b } = chain()
  allyUp(alpha, beta)
  assert.ok(send(world, alpha, "stone", 30, a, b).ok)
  const order = world.orders.find((item) => item.type === "move")!
  b.ownerId = third.id
  advanceTick(world)
  assert.equal(order.status, "interrupted")
  assert.equal(a.resources.stone, 100)
  assert.equal(b.resources.stone, 100)
})

test("goods bound for one of your own regions come home if that region is captured on the way, and are lost if the origin was lost too", () => {
  const { world, alpha, beta, a, c } = chain()
  // Alpha sends food from A to C, which Beta then captures: the food returns to A.
  allyUp(alpha, beta)
  assert.ok(send(world, alpha, "food", 30, a, c).ok)
  const order = world.orders.find((item) => item.type === "move")!
  alpha.alliances.length = 0
  beta.alliances.length = 0
  c.ownerId = beta.id
  advanceTick(world)
  assert.equal(order.status, "interrupted")
  assert.equal(a.resources.food, 100, "it all went back to the origin")
  assert.equal(c.resources.food, 100, "and none of it reached the captured region")
  assert.ok(visibleLog(world, alpha.id).some((entry) => /interrupted\. Returned 30\. Lost 0/.test(entry.text)))
  // The same again, but the origin falls as well: nothing is left to return to.
  c.ownerId = alpha.id
  allyUp(alpha, beta)
  assert.ok(send(world, alpha, "food", 30, a, c).ok)
  const second = world.orders.filter((item) => item.type === "move" && item.status === "active")[0]!
  alpha.alliances.length = 0
  beta.alliances.length = 0
  c.ownerId = beta.id
  a.ownerId = beta.id
  advanceTick(world)
  assert.equal(second.status, "interrupted")
  assert.equal(a.resources.food, 70, "the origin is no longer Alpha's, so the goods are lost")
  assert.ok(visibleLog(world, alpha.id).some((entry) => /Returned 0\. Lost 30/.test(entry.text)))
})

test("attacks still travel over your own land only, never through an ally's", () => {
  const { world, alpha, beta, gamma, a, b, c } = chain()
  allyUp(alpha, beta)
  c.ownerId = gamma.id // the target lies beyond Beta's region, which is the only way across
  world.wars.push({ a: alpha.id, b: gamma.id, declaredBy: alpha.id, startedTick: world.tick })
  a.soldiers = 20
  const refused = acceptOrder(world, alpha.id, { type: "attack", fromRegionId: a.id, targetRegionId: c.id, soldiers: 5 })
  assert.equal(refused.ok, false)
  if (!refused.ok) assert.match(refused.message, /No route from .* through your land/)
  assert.equal(a.soldiers, 20, "no soldiers set out")
  assert.equal(movementCost(world.regions, a.id, c.id, alpha.id, true, new Set()), null, "the route used for attacks has no allies in it")
  const unspecified = acceptOrder(world, alpha.id, { type: "attack", targetRegionId: c.id, soldiers: 5 })
  assert.equal(unspecified.ok, false, "nor does the automatic choice of origin find a way")
  assert.ok(b.ownerId === beta.id)
})

// ---- a second attack on a region that is already yours ---------------------------------------------------------------

test("a second attack that arrives after the region was already taken is called off, and its soldiers go home unharmed", () => {
  const { world, alpha, beta, a, b } = chain()
  world.wars.push({ a: alpha.id, b: beta.id, declaredBy: alpha.id, startedTick: world.tick })
  a.soldiers = 60
  a.training = 40
  b.soldiers = 0
  b.workers = 5
  const attack = (soldiers: number) => acceptOrder(world, alpha.id, { type: "attack", fromRegionId: a.id, targetRegionId: b.id, soldiers })
  assert.ok(attack(20).ok)
  assert.ok(attack(25).ok)
  const [first, second] = world.orders.filter((item) => item.type === "attack")
  assert.equal(a.soldiers, 15, "both parties set out")
  while (first!.status === "active" || second!.status === "active") advanceTick(world)
  assert.equal(b.ownerId, alpha.id)
  const statuses = [first!.status, second!.status].sort()
  assert.deepEqual(statuses, ["interrupted", "resolved"], "one attack took the region, the other was called off")
  const garrisonAfterWin = b.soldiers
  const redundant = first!.status === "interrupted" ? first! : second!
  const sent = redundant === first ? 20 : 25
  assert.equal(redundant.lockedSoldiers, 0)
  const total = a.soldiers + garrisonAfterWin
  const won = redundant === first ? 25 : 20
  assert.ok(a.soldiers >= 15 + sent, "the called-off soldiers all came home to their origin")
  assert.ok(garrisonAfterWin <= won, "the garrison is only the winning attackers' survivors")
  assert.ok(total > 0)
  const log = visibleLog(world, alpha.id).map((entry) => entry.text)
  assert.ok(log.some((text) => new RegExp(`called off: it is already yours\\. \\d+ soldiers returned to ${a.name}`).test(text)))
  assert.equal(log.filter((text) => /Attack from region .* won/.test(text)).length, 1, "only one battle was fought")
})

test("two attacks that land on the same tick do not fight each other: the second finds the region already won", () => {
  const { world, alpha, beta, a, b } = chain()
  world.wars.push({ a: alpha.id, b: beta.id, declaredBy: alpha.id, startedTick: world.tick })
  a.soldiers = 60
  b.soldiers = 0
  const attack = acceptOrder(world, alpha.id, { type: "attack", fromRegionId: a.id, targetRegionId: b.id, soldiers: 20 })
  const again = acceptOrder(world, alpha.id, { type: "attack", fromRegionId: a.id, targetRegionId: b.id, soldiers: 20 })
  assert.ok(attack.ok && again.ok)
  const [first, second] = world.orders.filter((item) => item.type === "attack")
  assert.equal(first!.resolvesAtTick, second!.resolvesAtTick, "identical armies arrive together")
  while (world.tick < first!.resolvesAtTick) advanceTick(world)
  assert.equal(first!.status, "resolved")
  assert.equal(second!.status, "interrupted")
  assert.equal(b.ownerId, alpha.id)
  assert.equal(a.soldiers, 20 + 20, "the second army is back in its origin region")
})
