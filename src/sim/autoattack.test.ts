import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, chooseFromRegion, claimNation, createWorld } from "./index.js"
import { movementCost } from "./formulas.js"
import type { Region, World } from "./index.js"

/** A nation that owns the homeland and the regions around it, with every region's soldiers set to nought. */
function realm(): { world: World; nationId: string; owned: Region[]; target: Region } {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  const result = claimNation(world, "Marching Realm")
  assert.ok(result.ok)
  const home = world.regions.find((region) => region.ownerId === result.nation.id)!
  const byId = new Map(world.regions.map((region) => [region.id, region]))
  const owned = [home]
  for (let i = 0; i < owned.length && owned.length < 5; i++) {
    for (const next of owned[i]!.neighbors) {
      const region = byId.get(next)!
      if (region.ownerId === null && owned.length < 5 && !owned.includes(region)) {
        region.ownerId = result.nation.id
        owned.push(region)
      }
    }
  }
  assert.equal(owned.length, 5)
  for (const region of owned) region.soldiers = 0
  // The target is unclaimed land next to the far end of the chain.
  const target = world.regions.find((region) => region.ownerId === null && owned.some((own) => own.neighbors.includes(region.id)))!
  assert.ok(target)
  return { world, nationId: result.nation.id, owned, target }
}

const cost = (world: World, nationId: string, from: Region, target: Region) => movementCost(world.regions, from.id, target.id, nationId, true)!

test("an attack that names no starting region sets out from the closest region with enough idle soldiers", () => {
  const { world, nationId, owned, target } = realm()
  const byCost = [...owned].sort((a, b) => cost(world, nationId, a, target) - cost(world, nationId, b, target) || a.id - b.id)
  assert.ok(cost(world, nationId, byCost[0]!, target) < cost(world, nationId, byCost[byCost.length - 1]!, target), "the regions are at different distances")
  const [nearest, second] = byCost as [Region, Region]
  const farthest = byCost[byCost.length - 1]!

  farthest.soldiers = 40
  nearest.soldiers = 3
  assert.equal(chooseFromRegion(world, nationId, target.id, 5), farthest.id, "only the far region has 5")
  second.soldiers = 6
  assert.equal(chooseFromRegion(world, nationId, target.id, 5), second.id, "the closest of those that have enough, not the one with most")
  nearest.soldiers = 5
  assert.equal(chooseFromRegion(world, nationId, target.id, 5), nearest.id, "the nearest wins as soon as it has enough, however few it has over")
  assert.equal(chooseFromRegion(world, nationId, target.id, 41), null, "nobody has 41")
})

test("the attack order itself marches from the closest region, and a named region still wins", () => {
  const { world, nationId, owned, target } = realm()
  const byCost = [...owned].sort((a, b) => cost(world, nationId, a, target) - cost(world, nationId, b, target) || a.id - b.id)
  const nearest = byCost[0]!
  const farthest = byCost[byCost.length - 1]!
  nearest.soldiers = 8
  farthest.soldiers = 30
  const auto = acceptOrder(world, nationId, { type: "attack", targetRegionId: target.id, soldiers: 5 })
  assert.ok(auto.ok, auto.ok ? "" : auto.message)
  assert.equal(auto.order.fromRegionId, nearest.id)
  assert.equal(nearest.soldiers, 3)
  assert.equal(farthest.soldiers, 30)
  const named = acceptOrder(world, nationId, { type: "attack", targetRegionId: target.id, soldiers: 5, fromRegionId: farthest.id })
  assert.ok(named.ok, named.ok ? "" : named.message)
  assert.equal(named.order.fromRegionId, farthest.id)
  assert.equal(farthest.soldiers, 25)
})
