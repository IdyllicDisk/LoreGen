import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, claimNation, createWorld, isEliminated } from "./index.js"
import type { World } from "./index.js"
import type { Boat } from "./types.js"

test("a nation is eliminated only when it has no region, no boat and no order in progress", () => {
  const world: World = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  const result = claimNation(world, "Fading Realm")
  assert.ok(result.ok)
  const id = result.nation.id
  const home = result.region
  assert.equal(isEliminated(world, id), false, "it holds a region")

  const order = acceptOrder(world, id, { type: "develop", targetRegionId: home.id, workers: 5, focus: "farm" })
  assert.ok(order.ok)
  home.ownerId = null
  assert.equal(isEliminated(world, id), false, "no land, but people are out on an order")

  order.order.status = "resolved"
  assert.equal(isEliminated(world, id), true, "no land, no boat, no order")

  world.boats.push({ id: 999, nationId: id, regionId: home.id } as Boat)
  assert.equal(isEliminated(world, id), false, "a boat keeps it in the game")
  world.boats.pop()

  order.order.status = "interrupted"
  assert.equal(isEliminated(world, id), true, "an interrupted order is not in progress")
  assert.equal(isEliminated(world, "nobody"), true, "a nation that never existed has nothing")
})
