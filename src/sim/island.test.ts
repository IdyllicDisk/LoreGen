import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ISLAND_CHANCE,
  ISLAND_MAX_REGIONS,
  ISLAND_MIN_REGIONS,
  acceptOrder,
  advanceTick,
  announceDestroyed,
  claimNation,
  createWorld,
  generateRegions,
  islandSizeFor,
  mainlandOf,
  normalizeWorld,
  publicMap,
  regionById,
} from "./index.js"
import { ASSEMBLE_TICKS, sailDuration, seaPathLength, seaRoute } from "./formulas.js"
import { MAX_REGIONS, regionCountFor } from "./mapgen.js"
import type { Region, World } from "./index.js"

/** Seeds whose maps have an island, found by looking, in order. */
function islandSeeds(howMany: number): number[] {
  const seeds: number[] = []
  for (let seed = 1; seeds.length < howMany && seed < 20_000; seed++) if (islandSizeFor(seed) > 0) seeds.push(seed)
  return seeds
}

/** Region ids reachable from `from` by paths alone (sea links do not count). */
function byLand(regions: Region[], from: number): Set<number> {
  const seen = new Set<number>([from])
  const queue = [from]
  while (queue.length) {
    const current = queue.shift()!
    for (const next of regions[current]!.neighbors) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}

test("one seed in ten has an island, of 2 to 10 regions, and it is the same island every time", () => {
  assert.equal(ISLAND_CHANCE, 0.1)
  assert.deepEqual([ISLAND_MIN_REGIONS, ISLAND_MAX_REGIONS], [2, 10])
  const sizes = new Map<number, number>()
  const seeds = 5000
  let islands = 0
  for (let seed = 1; seed <= seeds; seed++) {
    const size = islandSizeFor(seed)
    if (size === 0) continue
    islands += 1
    assert.ok(size >= 2 && size <= 10, `seed ${seed}: ${size}`)
    sizes.set(size, (sizes.get(size) ?? 0) + 1)
  }
  // 10% of 5000 is 500; the draw is a hash, so allow it a few standard deviations (21) either side.
  assert.ok(islands > 420 && islands < 580, `${islands} islands in ${seeds} seeds`)
  assert.deepEqual([...sizes.keys()].sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8, 9, 10], "every size turns up")
  const seed = islandSeeds(1)[0]!
  assert.deepEqual(generateRegions(seed), generateRegions(seed))
})

test("the island stands apart: its own paths, none to the mainland, at least one coast, and its regions stay off the mainland's 100", () => {
  for (const seed of islandSeeds(60)) {
    const regions = generateRegions(seed)
    const size = islandSizeFor(seed)
    const mainland = regions.filter((region) => !region.island)
    const island = regions.filter((region) => region.island)
    assert.equal(island.length, size, `seed ${seed}`)
    assert.equal(mainland.length, regionCountFor(seed), `seed ${seed}: the mainland is the size the seed gives`)
    assert.ok(mainland.length <= MAX_REGIONS)
    regions.forEach((region, index) => assert.equal(region.id, index, "ids are sequential, the island's after the mainland's"))
    assert.deepEqual(
      island.map((region) => region.id),
      Array.from({ length: size }, (_, index) => mainland.length + index),
    )
    assert.equal(new Set(regions.map((region) => region.name)).size, regions.length, `seed ${seed}: names are unique`)

    assert.ok(island.some((region) => region.terrain === "coast"), `seed ${seed}: the island has a coast`)
    // Its regions are joined to one another, and no path leaves the island or reaches it.
    const reach = byLand(regions, island[0]!.id)
    assert.deepEqual([...reach].sort((a, b) => a - b), island.map((region) => region.id), `seed ${seed}: the island is one piece, and only the island`)
    for (const region of mainland) for (const other of region.neighbors) assert.ok(!regions[other]!.island, `seed ${seed}: no path from ${region.name} to the island`)
    assert.equal(byLand(regions, 0).size, mainland.length, `seed ${seed}: the mainland stays whole`)
    for (const region of regions) for (const other of region.neighbors) assert.ok(regions[other]!.neighbors.includes(region.id), "paths run both ways")

    // Nothing crowds anything else.
    let closest = Infinity
    for (let i = 0; i < regions.length; i++) {
      for (let j = i + 1; j < regions.length; j++) closest = Math.min(closest, Math.hypot(regions[i]!.x - regions[j]!.x, regions[i]!.y - regions[j]!.y))
    }
    assert.ok(closest >= 120, `seed ${seed}: regions are at least 120 apart (closest ${closest.toFixed(1)})`)
  }
  // Seeds without an island, or a map of a size asked for outright, are the plain mainland.
  const plain = generateRegions(2, 30)
  assert.equal(plain.length, 30)
  assert.ok(plain.every((region) => !region.island && region.seaNeighbors === undefined))
  assert.equal(generateRegions(islandSeeds(1)[0]!, 30).length, 30, "an exact count makes the mainland alone")
})

test("boats can cross between the island and the mainland, by sea links from coast to coast", () => {
  for (const seed of islandSeeds(60)) {
    const regions = generateRegions(seed)
    const island = regions.filter((region) => region.island)
    const mainland = regions.filter((region) => !region.island)
    const shores = island.filter((region) => region.terrain === "coast")
    for (const shore of shores) {
      assert.ok(shore.seaNeighbors && shore.seaNeighbors.length >= 1, `seed ${seed}: ${shore.name} has a sea link`)
      for (const other of shore.seaNeighbors!) {
        const harbour = regions[other]!
        assert.ok(!harbour.island && harbour.terrain === "coast", "it leads to a mainland coast")
        assert.ok(harbour.seaNeighbors!.includes(shore.id), "the link runs both ways")
        assert.ok(!shore.neighbors.includes(other), "and is not a path")
      }
    }
    for (const region of island) if (region.terrain !== "coast") assert.equal(region.seaNeighbors, undefined)
    // Every coast of the island can be sailed to from every coast of the mainland, and back.
    for (const from of mainland.filter((region) => region.terrain === "coast")) {
      for (const to of shores) {
        const there = seaRoute(regions, from.id, to.id)
        const back = seaRoute(regions, to.id, from.id)
        assert.ok(there && back, `seed ${seed}: ${from.name} to ${to.name}`)
        assert.ok(there!.route.some((id) => regions[id]!.island) && there!.route.some((id) => !regions[id]!.island))
        assert.ok(Math.abs(seaPathLength(regions, from.id, to.id)! - seaPathLength(regions, to.id, from.id)!) < 1e-6, "the same distance both ways")
      }
    }
  }
})

test("a boat sails from the mainland to the island and can land there", () => {
  const seed = islandSeeds(1)[0]!
  const world = createWorld({ seed, randomEvents: false, botsEnabled: false, economy: false })
  assert.ok(world.regions.some((region) => region.island))
  const claimed = claimNation(world, "Test Realm")
  assert.ok(claimed.ok)
  const nation = claimed.nation
  const shore = world.regions.find((region) => region.island && region.terrain === "coast")!
  const harbour = regionById(world, shore.seaNeighbors![0]!)
  assert.equal(harbour.ownerId, null)
  harbour.ownerId = nation.id
  Object.assign(harbour, { workers: 40, soldiers: 40, farmers: 6, popMax: 300, morale: 60, resources: { food: 500, timber: 80, ore: 40, stone: 30 } })

  const built = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: harbour.id, workers: 5, soldiers: 25, farmers: 0, cargo: { food: 100 } })
  assert.ok(built.ok, built.ok ? "" : built.message)
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  const boat = world.boats[world.boats.length - 1]!
  assert.equal(boat.regionId, harbour.id)

  const sailing = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: shore.id })
  assert.ok(sailing.ok, sailing.ok ? "" : sailing.message)
  const length = seaPathLength(world.regions, harbour.id, shore.id)!
  assert.equal(sailing.order.resolvesAtTick - world.tick, sailDuration(length))
  while (world.tick < sailing.order.resolvesAtTick) advanceTick(world)
  assert.equal(boat.regionId, shore.id, "the boat is off the island")

  const landing = acceptOrder(world, nation.id, { type: "land", targetRegionId: -1, boatId: boat.id })
  assert.ok(landing.ok, landing.ok ? "" : landing.message)
  // And back again.
  const home = acceptOrder(world, nation.id, { type: "sail", boatId: boat.id, targetRegionId: harbour.id })
  assert.equal(home.ok, false, "a boat busy landing sails nowhere")
})

test("nobody starts on the island, and it is shown on the map with its sea links", () => {
  for (const seed of islandSeeds(30)) {
    const world = createWorld({ seed, randomEvents: false })
    const island = world.regions.filter((region) => region.island)
    assert.ok(island.length >= 2)
    for (const id of world.playerStarts ?? []) assert.ok(!regionById(world, id).island, `seed ${seed}`)
    for (const nation of world.nations) {
      for (const region of world.regions.filter((item) => item.ownerId === nation.id)) assert.ok(!region.island, `seed ${seed}: ${nation.name} begins on the mainland`)
    }
    assert.equal(mainlandOf(world).length, world.regions.length - island.length)
  }
  const seed = islandSeeds(1)[0]!
  const world = createWorld({ seed, randomEvents: false })
  const view = publicMap(world)
  const shore = world.regions.find((region) => region.island && region.terrain === "coast")!
  const seen = view.regions.find((region) => region.id === shore.id)!
  assert.deepEqual(seen.sea, shore.seaNeighbors)
  assert.ok(!seen.neighbors.includes(shore.seaNeighbors![0]!), "the link is not a path")
  const plain = view.regions.find((region) => !region.sea && !world.regions[region.id]!.island)
  assert.ok(plain, "regions without a sea link say nothing of one")
})

// ---- the death message ------------------------------------------------------------------------------------------

function twoNations(): { world: World; id: string; name: string } {
  const world = createWorld({ seed: 11, randomEvents: false, botsEnabled: false, economy: false })
  const claimed = claimNation(world, "Test Realm")
  assert.ok(claimed.ok)
  return { world, id: claimed.nation.id, name: claimed.nation.name }
}

const destroyedMessages = (world: World, name: string) =>
  world.log.filter((entry) => entry.text === `The nation of ${name} has been destroyed.`)

test("a nation left with no region is announced in the public chat, once, and again if it rises and falls a second time", () => {
  const { world, id, name } = twoNations()
  for (let i = 0; i < 3; i++) advanceTick(world)
  assert.equal(world.log.filter((entry) => entry.text.includes("has been destroyed")).length, 0, "nobody is destroyed to begin with")

  const held = world.regions.filter((region) => region.ownerId === id)
  for (const region of held) region.ownerId = null
  advanceTick(world)
  const first = destroyedMessages(world, name)
  assert.equal(first.length, 1)
  assert.equal(first[0]!.audience, "public")
  assert.equal(first[0]!.tick, world.tick)
  for (let i = 0; i < 4; i++) advanceTick(world)
  assert.equal(destroyedMessages(world, name).length, 1, "said once, not every tick")

  held[0]!.ownerId = id
  advanceTick(world)
  assert.equal(destroyedMessages(world, name).length, 1, "holding land again says nothing")
  held[0]!.ownerId = null
  advanceTick(world)
  assert.equal(destroyedMessages(world, name).length, 2, "a second fall is announced again")
})

test("losing the last region to an attacker announces the fall, and holding one region left does not", () => {
  const { world, id, name } = twoNations()
  const bot = world.nations.find((nation) => nation.id !== id)!
  const mine = world.regions.filter((region) => region.ownerId === id)
  // Give all but one of the player's regions to the bot: still standing.
  for (const region of mine.slice(1)) region.ownerId = bot.id
  advanceTick(world)
  assert.equal(destroyedMessages(world, name).length, 0)
  mine[0]!.ownerId = bot.id
  advanceTick(world)
  assert.equal(destroyedMessages(world, name).length, 1)
  assert.equal(destroyedMessages(world, bot.name).length, 0, "the nation that took the land is not destroyed")
})

test("an old save's landless nation is not announced afresh, and announceDestroyed can be called on its own", () => {
  const { world, id, name } = twoNations()
  for (const region of world.regions) if (region.ownerId === id) region.ownerId = null
  const nation = world.nations.find((item) => item.id === id)!
  delete nation.destroyed
  normalizeWorld(world)
  assert.equal(nation.destroyed, true)
  announceDestroyed(world)
  assert.equal(destroyedMessages(world, name).length, 0, "already known to be gone")

  const fresh = twoNations()
  for (const region of fresh.world.regions) if (region.ownerId === fresh.id) region.ownerId = null
  announceDestroyed(fresh.world)
  assert.equal(destroyedMessages(fresh.world, fresh.name).length, 1)
})
