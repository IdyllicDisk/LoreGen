import assert from "node:assert/strict"
import { test } from "node:test"
import {
  PLAYER_STARTS,
  acceptOrder,
  advanceTick,
  applyPopulationGrowth,
  battleOutcome,
  botIntent,
  claimNation,
  createWorld,
  generateRegions,
  hashRandom,
  nationById,
  playerStartsOf,
  regionById,
  slotLimit,
  slotsUsed,
  workerCapacity,
  workerGrowth,
} from "./index.js"
import type { Region, World } from "./index.js"

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
}

function claim(world: World, name = "Test Realm") {
  const result = claimNation(world, name)
  assert.ok(result.ok, "claim should succeed")
  return result
}

/** Breadth-first distance in hops between two regions, or Infinity. */
function hops(regions: Region[], from: number, to: number, allowed: (id: number) => boolean = () => true): number {
  const dist = new Map<number, number>([[from, 0]])
  const queue = [from]
  while (queue.length) {
    const current = queue.shift()!
    if (current === to) return dist.get(current)!
    for (const next of regions[current]!.neighbors) {
      if (dist.has(next) || !allowed(next)) continue
      dist.set(next, dist.get(current)! + 1)
      queue.push(next)
    }
  }
  return Infinity
}

test("hashRandom is deterministic and stays inside [0, 1)", () => {
  assert.equal(hashRandom(1, 2, "a"), hashRandom(1, 2, "a"))
  assert.notEqual(hashRandom(1, 2, "a"), hashRandom(1, 3, "a"))
  for (let i = 0; i < 500; i++) {
    const n = hashRandom(260329, i, `key:${i}`)
    assert.ok(n >= 0 && n < 1)
  }
})

test("two worlds with the same seed stay identical", () => {
  const a = createWorld({ seed: 7 })
  const b = createWorld({ seed: 7 })
  assert.deepEqual(a, b)
  for (let i = 0; i < 60; i++) {
    advanceTick(a)
    advanceTick(b)
  }
  assert.deepEqual(a, b)
})

test("a world survives a JSON round trip and then evolves identically", () => {
  const original = createWorld({ seed: 11 })
  claim(original, "Roundtrip")
  for (let i = 0; i < 25; i++) advanceTick(original)
  const copy = JSON.parse(JSON.stringify(original)) as World
  assert.deepEqual(copy, original)
  for (let i = 0; i < 25; i++) {
    advanceTick(original)
    advanceTick(copy)
  }
  assert.deepEqual(copy, original)
})

// ---- the generated map ----------------------------------------------------

test("every seed makes a connected, symmetric, spread-out map with unique names", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const world = createWorld({ seed: seed * 7919 })
    const regions = world.regions
    assert.equal(regions.length, 40, `seed ${seed}`)
    regions.forEach((region, index) => assert.equal(region.id, index, "ids are sequential"))
    assert.equal(new Set(regions.map((region) => region.name)).size, regions.length, `seed ${seed}: names are unique`)

    for (const region of regions) {
      assert.ok(region.neighbors.length >= 1, `seed ${seed}: ${region.name} is not stranded`)
      assert.ok(!region.neighbors.includes(region.id), "no self links")
      for (const other of region.neighbors) {
        assert.ok(regions[other]!.neighbors.includes(region.id), `seed ${seed}: link ${region.id}-${other} is two-way`)
      }
    }
    for (let id = 1; id < regions.length; id++) {
      assert.ok(hops(regions, 0, id) < Infinity, `seed ${seed}: region ${id} is reachable`)
    }
    let closest = Infinity
    for (let i = 0; i < regions.length; i++) {
      for (let j = i + 1; j < regions.length; j++) {
        closest = Math.min(closest, Math.hypot(regions[i]!.x - regions[j]!.x, regions[i]!.y - regions[j]!.y))
      }
    }
    assert.ok(closest >= 120, `seed ${seed}: regions are at least 120 apart (closest ${closest.toFixed(1)})`)
  }
})

test("the map is irregular, not a grid, and differs between seeds", () => {
  const a = generateRegions(1, 40)
  const b = generateRegions(2, 40)
  assert.deepEqual(a, generateRegions(1, 40), "same seed, same map")
  assert.notDeepEqual(
    a.map((region) => [region.x, region.y]),
    b.map((region) => [region.x, region.y]),
  )
  assert.ok(new Set(a.map((region) => region.y)).size > 25, "regions do not sit in a handful of rows")
  assert.ok(new Set(a.map((region) => region.x)).size > 25, "regions do not sit in a handful of columns")
  assert.ok(new Set(a.map((region) => region.neighbors.length)).size >= 3, "regions have varied numbers of neighbours")
  assert.ok(new Set(a.map((region) => region.terrain)).size >= 5, "terrain is varied")
  assert.ok(Math.max(...a.map((region) => region.x)) - Math.min(...a.map((region) => region.x)) > 1000, "the map is wide")
})

test("the region count option is honoured and clamped", () => {
  assert.equal(createWorld({ seed: 3, regionCount: 20 }).regions.length, 20)
  assert.equal(createWorld({ seed: 3, regionCount: 1 }).regions.length, 8)
  assert.equal(createWorld({ seed: 3, regionCount: 500 }).regions.length, 80)
})

test("homelands and bot realms start far apart on settleable land", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const world = createWorld({ seed: seed * 104729 })
    const starts = playerStartsOf(world)
    assert.equal(starts.length, PLAYER_STARTS.length)
    assert.equal(new Set(starts).size, starts.length)
    for (const id of starts) {
      const region = regionById(world, id)
      assert.equal(region.ownerId, null, "homelands start unclaimed")
      assert.ok(region.terrain !== "mountains" && region.terrain !== "desert", `seed ${seed}: homeland ${region.name} is ${region.terrain}`)
    }
    for (let i = 0; i < starts.length; i++) {
      for (let j = i + 1; j < starts.length; j++) {
        assert.ok(hops(world.regions, starts[i]!, starts[j]!) >= 2, `seed ${seed}: homelands ${starts[i]} and ${starts[j]} are never neighbours`)
      }
    }
    for (const bot of world.nations) {
      const owned = world.regions.filter((region) => region.ownerId === bot.id).map((region) => region.id)
      assert.ok(owned.length >= 2, `seed ${seed}: ${bot.name} holds a realm`)
      for (const id of owned) {
        assert.ok(hops(world.regions, owned[0]!, id, (next) => owned.includes(next)) < Infinity, `seed ${seed}: ${bot.name}'s land is connected`)
      }
    }
  }
})

test("starting soldiers and workers differ from region to region", () => {
  const world = createWorld({ seed: 260329 })
  const unclaimed = world.regions.filter((region) => region.ownerId === null)
  const workers = new Set(unclaimed.map((region) => region.workers))
  const soldiers = new Set(unclaimed.map((region) => region.soldiers))
  assert.ok(workers.size >= 6, `workers vary (${[...workers].sort((a, b) => a - b).join(",")})`)
  assert.ok(soldiers.size >= 6, `soldiers vary (${[...soldiers].sort((a, b) => a - b).join(",")})`)
  for (const region of unclaimed) {
    assert.ok(region.workers >= 3 && region.workers <= 14)
    assert.ok(region.soldiers >= 2 && region.soldiers <= 15)
  }
  const botRegions = world.regions.filter((region) => region.ownerId !== null)
  assert.ok(new Set(botRegions.map((region) => region.soldiers)).size > 1 || new Set(botRegions.map((region) => region.workers)).size > 1, "bot territories differ too")

  const first = claim(world, "Alpha Realm")
  const second = claim(world, "Beta Realm")
  assert.equal(first.region.workers, second.region.workers, "players start on equal terms")
  assert.equal(first.region.soldiers, second.region.soldiers)
})

// ---- population growth ----------------------------------------------------

test("worker growth stops at capacity, slows when crowded and needs content people", () => {
  const capacity = workerCapacity(0.8, 40)
  assert.ok(capacity > workerCapacity(0.2, 5), "good land and food feed more people")
  assert.equal(workerGrowth(capacity, capacity, 80, 80, 0), 0)
  assert.equal(workerGrowth(capacity + 5, capacity, 80, 80, 0), 0)

  const expectedBorn = (workers: number, morale: number, health: number): number => {
    let born = 0
    for (let i = 0; i < 1000; i++) born += workerGrowth(workers, capacity, morale, health, (i + 0.5) / 1000)
    return born / 1000
  }
  assert.ok(expectedBorn(10, 80, 80) > expectedBorn(10, 30, 30), "unhappy, unhealthy people breed less")
  assert.ok(expectedBorn(10, 80, 80) > expectedBorn(capacity - 2, 80, 80), "a crowded region grows more slowly")
  for (let i = 0; i < 200; i++) {
    const born = workerGrowth(capacity - 1, capacity, 100, 100, i / 200)
    assert.ok(born >= 0 && born <= 1, "never exceeds capacity")
  }
})

test("settled regions gain workers over time, up to their capacity and no further", () => {
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
  const { region } = claim(world)
  Object.assign(region, { workers: 10, farmability: 0.8, morale: 80, health: 80 })
  region.resources.food = 40
  const capacity = workerCapacity(region.farmability, region.resources.food)
  const unclaimed = world.regions.find((item) => item.ownerId === null)!
  const unclaimedBefore = unclaimed.workers

  for (let i = 0; i < 300; i++) advanceTick(world)
  assert.ok(region.workers > 10, `population grew (now ${region.workers})`)
  assert.ok(region.workers <= capacity, `stayed within capacity ${capacity}`)
  assert.equal(unclaimed.workers, unclaimedBefore, "unclaimed land does not grow")

  for (let i = 0; i < 4000; i++) advanceTick(world)
  assert.ok(region.workers <= capacity, "never overshoots, however long it runs")
  assert.ok(region.workers >= capacity - 3, "eventually fills the land")
})

test("growth can be switched off, and troubled regions do not grow", () => {
  const off = createWorld({ seed: 5, randomEvents: false, botsEnabled: false, populationGrowth: false })
  const offHome = claim(off).region
  Object.assign(offHome, { workers: 10, farmability: 0.8, morale: 80, health: 80 })
  for (let i = 0; i < 300; i++) advanceTick(off)
  assert.equal(offHome.workers, 10)

  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
  const { region } = claim(world)
  Object.assign(region, { workers: 10, farmability: 0.8, morale: 80, health: 80 })
  world.conflicts.push({ id: "c-test", kind: "riot", regionId: region.id, intensity: 90, attackerId: null, defenderId: region.ownerId })
  for (let i = 0; i < 50; i++) applyPopulationGrowth(world)
  assert.equal(region.workers, 10, "a riot stops growth")
  world.conflicts.length = 0
  for (let i = 0; i < 300; i++) {
    world.tick += 1
    applyPopulationGrowth(world)
  }
  assert.ok(region.workers > 10, "growth resumes once calm returns")
})

test("workers away on a develop order still count towards capacity", () => {
  const world = createWorld({ seed: 5, randomEvents: false, botsEnabled: false })
  const { nation, region } = claim(world)
  Object.assign(region, { workers: 40, farmability: 0.1, morale: 90, health: 90 })
  region.resources.food = 0
  const capacity = workerCapacity(region.farmability, region.resources.food)
  assert.ok(capacity < 40)
  assert.ok(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 30, focus: "timber" }).ok)
  assert.equal(region.workers, 10)
  for (let i = 0; i < 200; i++) {
    world.tick += 1
    applyPopulationGrowth(world)
  }
  assert.equal(region.workers, 10, "the 30 workers away already fill the land")
})

// ---- rules ----------------------------------------------------------------

test("claiming a nation enforces name rules and the number of homelands", () => {
  const world = quietWorld()
  const first = claim(world, "Alpha Realm")
  assert.equal(first.region.id, playerStartsOf(world)[0])
  assert.equal(first.region.ownerId, first.nation.id)

  assert.equal(claimNation(world, "ab").ok, false)
  assert.equal(claimNation(world, "x".repeat(25)).ok, false)
  assert.equal(claimNation(world, "<script>").ok, false)
  assert.equal(claimNation(world, "alpha realm").ok, false, "names are unique ignoring case")

  claim(world, "Beta Realm")
  claim(world, "Gamma Realm")
  claim(world, "Delta Realm")
  const fifth = claimNation(world, "Epsilon Realm")
  assert.equal(fifth.ok, false)
})

test("worlds saved before the generated map existed still load their original homelands", () => {
  const world = quietWorld()
  delete world.playerStarts
  assert.deepEqual(playerStartsOf(world), PLAYER_STARTS)
})

test("a develop order locks workers, finishes on time and pays out", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const startWealth = nation.wealth
  const startWorkers = region.workers

  const accepted = acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 10, focus: "farm" })
  assert.ok(accepted.ok)
  assert.equal(region.workers, startWorkers - 10)
  assert.equal(slotsUsed(world, nation.id), 1)

  const due = accepted.order.resolvesAtTick
  while (world.tick < due) advanceTick(world)

  assert.equal(slotsUsed(world, nation.id), 0)
  assert.equal(region.workers, startWorkers, "workers come home")
  assert.ok(nation.wealth > startWealth, "farming pays")
})

test("orders that break the rules are refused", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const foreign = world.regions.find((item) => item.ownerId !== nation.id)!

  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: foreign.id, workers: 1, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 9999, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 1.5, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: Number.NaN, focus: "farm" }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "attack", targetRegionId: region.id, soldiers: 5 }).ok, false)
  assert.equal(acceptOrder(world, nation.id, { type: "alliance", targetRegionId: -1, allyNationId: nation.id }).ok, false)
  assert.equal(acceptOrder(world, "nobody", { type: "alliance", targetRegionId: -1 }).ok, false)
})

test("the action slot limit is enforced", () => {
  const world = quietWorld()
  const { nation, region } = claim(world)
  const limit = slotLimit(nation.skill)
  assert.equal(limit, 2)
  for (let i = 0; i < limit; i++) {
    assert.ok(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 2, focus: "farm" }).ok)
  }
  assert.equal(acceptOrder(world, nation.id, { type: "develop", targetRegionId: region.id, workers: 2, focus: "farm" }).ok, false)
})

test("a strong, trained attacker beats a weak garrison and terrain helps the defender", () => {
  const base = {
    attackerTraining: 50,
    attackerHealth: 80,
    attackerMorale: 70,
    defenderTraining: 20,
    defenderHealth: 70,
    defenderMorale: 60,
    weather: "clear" as const,
  }
  const easy = battleOutcome({ ...base, attackers: 40, defenders: 8, terrain: "plains" })
  assert.equal(easy.success, true)
  assert.equal(easy.defenderLosses, 8)

  const equalStats = {
    ...base,
    defenderTraining: base.attackerTraining,
    defenderHealth: base.attackerHealth,
    defenderMorale: base.attackerMorale,
    attackers: 22,
    defenders: 20,
  }
  const plains = battleOutcome({ ...equalStats, terrain: "plains" })
  const mountains = battleOutcome({ ...equalStats, terrain: "mountains" })
  assert.ok(mountains.defenderPower > plains.defenderPower)
  assert.equal(plains.success, true, "a slight numerical edge wins on open ground")
  assert.equal(mountains.success, false, "the same edge fails against mountain defenders")
})

test("bot intents are legal orders when they exist", () => {
  const world = createWorld({ randomEvents: false })
  for (let i = 0; i < 40; i++) advanceTick(world)
  for (const nation of world.nations.filter((item) => item.isBot)) {
    const draft = botIntent(world, nation.id)
    if (!draft) continue
    assert.ok(["develop", "move", "attack", "alliance"].includes(draft.type))
  }
})

test("a long simulation with bots, weather and growth never corrupts the world", () => {
  for (const seed of [99, 12345, 777777]) {
    const world = createWorld({ seed })
    claim(world, "Observer")
    for (let i = 0; i < 400; i++) advanceTick(world)
    assert.equal(world.tick, 400)
    assert.ok(world.log.length <= 400, "log is capped")
    for (const region of world.regions) {
      for (const value of [region.workers, region.soldiers, region.training, region.health, region.morale]) {
        assert.ok(Number.isFinite(value) && value >= 0, `seed ${seed}: ${region.name} has a bad value ${value}`)
      }
      assert.ok(Number.isInteger(region.workers), "workers stay whole numbers")
    }
    for (const nation of world.nations) {
      assert.ok(Number.isFinite(nation.wealth) && nation.wealth >= 0, `${nation.name} wealth ${nation.wealth}`)
      assert.ok(nationById(world, nation.id))
    }
    assert.ok(world.orders.length < 200, "finished orders are pruned")
  }
})
