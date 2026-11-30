import assert from "node:assert/strict"
import { test } from "node:test"
import { PLAYER_STARTS, acceptOrder, advanceTick, battleOutcome, botIntent, claimNation, createWorld, hashRandom, nationById, regionById, slotLimit, slotsUsed } from "./index.js"
import type { World } from "./index.js"

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false })
}

function claim(world: World, name = "Test Realm") {
  const result = claimNation(world, name)
  assert.ok(result.ok, "claim should succeed")
  return result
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

test("claiming a nation enforces name rules and the number of homelands", () => {
  const world = quietWorld()
  const first = claim(world, "Alpha Realm")
  assert.equal(first.region.id, PLAYER_STARTS[0])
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
  const foreign = regionById(world, 0)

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

test("a long simulation with bots and weather never corrupts the world", () => {
  const world = createWorld({ seed: 99 })
  claim(world, "Observer")
  for (let i = 0; i < 400; i++) advanceTick(world)
  assert.equal(world.tick, 400)
  assert.ok(world.log.length <= 400, "log is capped")
  for (const region of world.regions) {
    for (const value of [region.workers, region.soldiers, region.training, region.health, region.morale]) {
      assert.ok(Number.isFinite(value) && value >= 0, `${region.name} has a bad value ${value}`)
    }
  }
  for (const nation of world.nations) {
    assert.ok(Number.isFinite(nation.wealth) && nation.wealth >= 0, `${nation.name} wealth ${nation.wealth}`)
    assert.ok(nationById(world, nation.id))
  }
  assert.ok(world.orders.length < 200, "finished orders are pruned")
})
