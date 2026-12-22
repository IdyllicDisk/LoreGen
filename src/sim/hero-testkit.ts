// Shared by the hero tests: a small world laid out in a row, and short ways to give orders in it.

import assert from "node:assert/strict"
import { acceptOrder, advanceTick, claimNation, createWorld } from "./index.js"
import { parseCommand } from "../model/parse.js"
import type { Hero, Nation, Region, World } from "./index.js"

/**
 * A row of plains regions, each joined to the next, 100 apart: 0 to 3 are Alpha's (its hero in 2), 4 to 7 Beta's (its hero in
 * 4), 8 is unclaimed. The two are at war. Every region has 10 soldiers at training 50, health 80, morale 60.
 */
export function row(): { world: World; a: Nation; b: Nation; r: Region[] } {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  world.economy = false
  world.nations = []
  for (const region of world.regions) {
    region.ownerId = null
    region.neighbors = [region.id - 1, region.id + 1].filter((id) => id >= 0 && id < world.regions.length)
    delete region.seaNeighbors
    Object.assign(region, { x: region.id * 100, y: 0, terrain: "plains", condition: "clear", soldiers: 10, workers: 10, farmers: 0, training: 50, health: 80, morale: 60, defense: 0, popMax: 100 })
  }
  const r = world.regions
  const a = claimNation(world, "Alpha Realm", 2)
  const b = claimNation(world, "Beta Realm", 4)
  assert.ok(a.ok && b.ok)
  for (const id of [0, 1, 3]) r[id]!.ownerId = a.nation.id
  for (const id of [5, 6, 7]) r[id]!.ownerId = b.nation.id
  for (const region of [r[2]!, r[4]!]) Object.assign(region, { soldiers: 10, workers: 10, training: 50, health: 80, morale: 60, popMax: 100 })
  world.wars.push({ a: a.nation.id, b: b.nation.id, declaredBy: a.nation.id, startedTick: 0 })
  return { world, a: a.nation, b: b.nation, r }
}

export const hero = (nation: Nation): Hero => {
  assert.ok(nation.hero, `${nation.name} has a hero`)
  return nation.hero
}

/** Gives an order by typing it, and insists that it is accepted. */
export function command(world: World, nation: Nation, text: string) {
  const parsed = parseCommand(text, world, nation.id)
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.message)
  const result = acceptOrder(world, nation.id, parsed.draft)
  assert.ok(result.ok, result.message)
  return result.order
}

export function refusal(world: World, nation: Nation, text: string): string {
  const parsed = parseCommand(text, world, nation.id)
  if (!parsed.ok) return parsed.message
  const result = acceptOrder(world, nation.id, parsed.draft)
  assert.equal(result.ok, false, `"${text}" should be refused`)
  return result.message
}

export function finish(world: World, order: { resolvesAtTick: number }): void {
  while (world.tick < order.resolvesAtTick) {
    assert.equal(world.gameOver, undefined, "the game goes on")
    advanceTick(world)
  }
}

/** Beta takes a region of Alpha's with an overwhelming force, from region 4. */
export function overrun(world: World, target: Region): void {
  world.nations[1]!.max_regions = 15
  world.regions[4]!.soldiers = 100
  const order = acceptOrder(world, world.nations[1]!.id, { type: "attack", targetRegionId: target.id, fromRegionId: 4, soldiers: 100 })
  assert.ok(order.ok, order.message)
  // The march is not what is tested here: it arrives on the next tick.
  order.order.resolvesAtTick = world.tick + 1
  advanceTick(world)
  assert.equal(target.ownerId, world.nations[1]!.id)
}
