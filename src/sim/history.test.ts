import assert from "node:assert/strict"
import { test } from "node:test"
import { PAST_COMMAND_LIMIT, acceptOrder, advanceTick, buildInfo, claimNation, createWorld, normalizeWorld, requestCancel, statusFor } from "./index.js"
import type { GameOrder, Nation, Region, World } from "./index.js"

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false, economy: false })
}

function claim(world: World, name = "Ardent"): { nation: Nation; home: Region } {
  const result = claimNation(world, name)
  assert.ok(result.ok)
  return { nation: result.nation, home: result.region }
}

function develop(world: World, nation: Nation, home: Region, workers = 5): GameOrder {
  const accepted = acceptOrder(world, nation.id, { type: "develop", targetRegionId: home.id, workers, focus: "farm" })
  assert.ok(accepted.ok, accepted.ok ? "" : accepted.message)
  return accepted.order
}

function runUntilDone(world: World, order: GameOrder): void {
  for (let i = 0; i < 200 && order.status === "active"; i++) advanceTick(world)
  assert.notEqual(order.status, "active")
}

test("a finished command moves from 'in progress' to the history, with the line the card showed", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const order = develop(world, nation, home)
  const shown = statusFor(world, nation.id)!.orders[0]!.text
  assert.deepEqual(statusFor(world, nation.id)!.history, [], "nothing has finished yet")
  runUntilDone(world, order)
  assert.equal(statusFor(world, nation.id)!.orders.length, 0)
  const history = statusFor(world, nation.id)!.history
  assert.equal(history.length, 1)
  assert.equal(history[0]!.id, order.id)
  assert.equal(history[0]!.text, shown, "the same words as the nation card used")
  assert.equal(history[0]!.outcome, "finished")
  assert.equal(history[0]!.endedTick, order.resolvesAtTick)
  assert.equal(history[0]!.startedTick, order.startedTick)
  // However long the order lingers in the world afterwards, it is recorded once.
  for (let i = 0; i < 40; i++) advanceTick(world)
  assert.equal(statusFor(world, nation.id)!.history.length, 1)
})

test("the history lists the most recent command first and the oldest last", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const ids: string[] = []
  for (const workers of [2, 3, 4]) {
    const order = develop(world, nation, home, workers)
    ids.push(order.id)
    runUntilDone(world, order)
  }
  const history = statusFor(world, nation.id)!.history
  assert.deepEqual(history.map((item) => item.id), [...ids].reverse())
  for (let i = 1; i < history.length; i++) assert.ok(history[i - 1]!.endedTick >= history[i]!.endedTick, "never older above newer")
  assert.match(history[0]!.text, /with 4 workers/)
  assert.match(history[2]!.text, /with 2 workers/)
})

test("a cancelled command and a stopped command are marked as such", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const first = develop(world, nation, home)
  first.duration = 12
  first.resolvesAtTick = world.tick + 12
  advanceTick(world)
  assert.ok(requestCancel(world, nation.id, first.id).ok)
  runUntilDone(world, first)
  const second = develop(world, nation, home)
  second.status = "interrupted"
  advanceTick(world)
  const history = statusFor(world, nation.id)!.history
  assert.deepEqual(history.map((item) => item.outcome), ["interrupted", "cancelled"])
  assert.equal(history[1]!.endedTick, first.cancelAtTick)
})

test("a nation sees only its own history, and bots keep none", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: true, populationGrowth: false, economy: false })
  const { nation, home } = claim(world, "Ardent")
  const other = claim(world, "Barrow")
  const order = develop(world, nation, home)
  runUntilDone(world, order)
  assert.equal(statusFor(world, nation.id)!.history.length, 1)
  assert.equal(statusFor(world, other.nation.id)!.history.length, 0)
  for (let i = 0; i < 60; i++) advanceTick(world)
  for (const bot of world.nations.filter((item) => item.isBot)) assert.equal(bot.pastCommands, undefined, `${bot.name} keeps no record`)
})

test("only the most recent commands are kept, and they survive a save", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  for (let i = 0; i < PAST_COMMAND_LIMIT + 20; i++) {
    const order = develop(world, nation, home, 1)
    // Finish it by hand, handing the worker back as a real resolution would.
    order.status = "resolved"
    order.resolvesAtTick = world.tick
    home.workers += order.lockedWorkers
    order.lockedWorkers = 0
    advanceTick(world)
  }
  const history = statusFor(world, nation.id)!.history
  assert.equal(history.length, PAST_COMMAND_LIMIT)
  assert.ok(history[0]!.endedTick >= history.at(-1)!.endedTick)
  const loaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.deepEqual(statusFor(loaded, nation.id)!.history, history)
  assert.deepEqual(buildInfo(loaded, nation.id)!.status.history, history)
})
