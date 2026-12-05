import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, advanceTick, canCancel, cancelTickFor, claimNation, createWorld, requestCancel, slotsUsed, statusFor } from "./index.js"
import type { GameOrder, Nation, Region, World } from "./index.js"

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false, economy: false })
}

function claim(world: World, name = "Ardent"): { nation: Nation; home: Region } {
  const result = claimNation(world, name)
  assert.ok(result.ok)
  return { nation: result.nation, home: result.region }
}

/** Opens a develop order and moves the clock until it has exactly `left` ticks to run. */
function developWithLeft(world: World, nation: Nation, home: Region, left: number): GameOrder {
  const accepted = acceptOrder(world, nation.id, { type: "develop", targetRegionId: home.id, workers: 10, focus: "farm" })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  const order = accepted.order
  // Land quality varies, so give the order a fixed length rather than whatever the formula happened to give.
  order.duration = left + 3
  order.resolvesAtTick = world.tick + left + 3
  while (order.resolvesAtTick - world.tick > left) advanceTick(world)
  return order
}

test("a cancelled order is called off after half of its remaining ticks, rounded up", () => {
  for (const [left, wait] of [[2, 1], [3, 2], [4, 2], [5, 3], [6, 3]] as const) {
    const world = quietWorld()
    const { nation, home } = claim(world)
    const order = developWithLeft(world, nation, home, left)
    assert.equal(cancelTickFor(world, order), world.tick + wait, `${left} ticks left`)
    const asked = requestCancel(world, nation.id, order.id)
    assert.ok(asked.ok, asked.message)
    assert.equal(order.cancelAtTick, world.tick + wait)
  }
})

test("until it is called off, a cancelled order still fills its slot; then the slot and the workers come back", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const before = home.workers
  const order = developWithLeft(world, nation, home, 5)
  assert.equal(home.workers, before - 10)
  assert.ok(requestCancel(world, nation.id, order.id).ok)
  const due = order.cancelAtTick!
  assert.equal(due - world.tick, 3, "5 ticks left means 3 ticks of waiting")

  while (world.tick < due - 1) {
    advanceTick(world)
    assert.equal(order.status, "active")
    assert.equal(slotsUsed(world, nation.id), 1, "the slot is still taken")
    const shown = statusFor(world, nation.id)!.orders.find((item) => item.id === order.id)!
    assert.equal(shown.cancelAtTick, due, "the view marks it as cancelled so the client can strike it through")
    assert.equal(shown.cancellable, false)
  }
  advanceTick(world)
  assert.equal(world.tick, due)
  assert.equal(order.status, "interrupted")
  assert.equal(order.cancelled, true)
  assert.equal(slotsUsed(world, nation.id), 0, "the slot is free")
  assert.equal(home.workers, before, "the workers are home")
  assert.ok(world.log.some((entry) => entry.audience === nation.id && /cancelled/.test(entry.text)), "the nation is told")
  assert.equal(statusFor(world, nation.id)!.orders.length, 0)
})

test("a cancelled order never pays out", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const order = developWithLeft(world, nation, home, 6)
  const wealth = nation.wealth
  assert.ok(requestCancel(world, nation.id, order.id).ok)
  while (world.tick < order.resolvesAtTick + 2) advanceTick(world)
  assert.equal(nation.wealth, wealth, "the harvest never came in")
  assert.equal(order.status, "interrupted")
})

test("an order with fewer than 2 ticks left, an assembly, a stranger's order and a second cancel are all refused", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const rival = claim(world, "Rival")
  const order = developWithLeft(world, nation, home, 1)
  assert.equal(canCancel(world, order), false)
  const late = requestCancel(world, nation.id, order.id)
  assert.equal(late.ok, false)
  assert.match(late.message, /next tick/)

  const world2 = quietWorld()
  const a = claim(world2)
  const b = claim(world2, "Rival")
  const open = developWithLeft(world2, a.nation, a.home, 4)
  const stranger = requestCancel(world2, b.nation.id, open.id)
  assert.equal(stranger.ok, false)
  assert.match(stranger.message, /no such order/)
  assert.equal(open.cancelAtTick, undefined, "a stranger changed nothing")
  assert.ok(requestCancel(world2, a.nation.id, open.id).ok)
  const again = requestCancel(world2, a.nation.id, open.id)
  assert.equal(again.ok, false)
  assert.match(again.message, /already being cancelled/)
  for (const bad of [undefined, null, 7, {}]) assert.equal(requestCancel(world2, a.nation.id, bad).ok, false)
  assert.equal(rival.nation.name, "Rival")

  const assemble: GameOrder = { ...open, id: "x-assemble", type: "assemble", cancelAtTick: undefined }
  assert.equal(canCancel(world2, assemble), false, "a boat's crew and cargo are already aboard")
})

test("cancelling an attack sends the soldiers back to where they set out", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  home.soldiers = 20
  const target = world.regions.find((region) => region.ownerId === null && home.neighbors.includes(region.id))!
  const accepted = acceptOrder(world, nation.id, { type: "attack", targetRegionId: target.id, soldiers: 8 })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  assert.equal(home.soldiers, 12)
  const order = accepted.order
  if (order.resolvesAtTick - world.tick < 2) return
  assert.ok(requestCancel(world, nation.id, order.id).ok)
  while (order.status === "active") advanceTick(world)
  assert.equal(order.cancelled, true)
  assert.equal(home.soldiers, 20, "all 8 marched home")
  assert.equal(target.ownerId, null, "nothing was conquered")
})

test("a cancellation survives a save and reload", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const order = developWithLeft(world, nation, home, 4)
  assert.ok(requestCancel(world, nation.id, order.id).ok)
  const copy = JSON.parse(JSON.stringify(world)) as World
  assert.equal(copy.orders.find((item) => item.id === order.id)!.cancelAtTick, order.cancelAtTick)
})
