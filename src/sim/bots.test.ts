import assert from "node:assert/strict"
import { test } from "node:test"
import {
  AXES,
  BOT_ALLIANCE_TICKS,
  MEMORY_TICKS,
  acceptOrder,
  advanceTick,
  botIntent,
  candidatesFor,
  claimNation,
  createWorld,
  interventionThreshold,
  mixProfiles,
  personality,
  respondToAllianceRequest,
} from "./index.js"
import { ensureBotMemory, governmentOf, regionalOf } from "./complex/state.js"
import { threatAssessment } from "./complex/strategy.js"
import type { Nation, Region, World } from "./index.js"

function quietWorld(seed = 260329): World {
  return createWorld({ seed, randomEvents: false, botsEnabled: false, populationGrowth: false })
}

function botOf(world: World, index = 0): { bot: Nation; regions: Region[] } {
  const bot = world.nations.filter((nation) => nation.isBot)[index]!
  return { bot, regions: world.regions.filter((region) => region.ownerId === bot.id) }
}

/** A player whose homeland borders one of the bot's regions. */
function playerNextTo(world: World, region: Region): { player: Nation; home: Region } {
  const spot = world.regions.find((item) => region.neighbors.includes(item.id) && item.ownerId === null)!
  const claimed = claimNation(world, "Player Realm", spot.id)
  assert.ok(claimed.ok)
  return { player: claimed.nation, home: claimed.region }
}

test("personalities are fixed by the seed, differ between governments, and stay between 0 and 1", () => {
  const one = personality(7, "government:a")
  assert.deepEqual(personality(7, "government:a"), one, "the same seed and key give the same character")
  assert.notDeepEqual(personality(7, "government:b"), one)
  assert.notDeepEqual(personality(8, "government:a"), one)
  assert.equal(Object.keys(one).length, AXES.length)
  const mixed = mixProfiles(one, personality(7, "region:3"))
  for (const axis of AXES) assert.ok(mixed[axis] >= 0 && mixed[axis] <= 1, axis)
  for (let i = 0; i < 50; i++) {
    const n = interventionThreshold(personality(i, "g"))
    assert.ok(n >= 1 && n <= 6, `threshold ${n}`)
  }
})

test("bot worlds play out the same way twice from the same seed", () => {
  const run = (): string => {
    const world = createWorld({ seed: 4242 })
    claimNation(world, "Watcher Realm")
    for (let i = 0; i < 150; i++) advanceTick(world)
    return JSON.stringify(world)
  }
  assert.equal(run(), run())
})

test("bots use the whole range of orders over a long game, and every one is placed through the rules", () => {
  const kinds = new Set<string>()
  for (const seed of [3, 11, 29]) {
    const world = createWorld({ seed })
    claimNation(world, "Watcher Realm")
    for (let i = 0; i < 300 && !world.gameOver; i++) {
      advanceTick(world)
      for (const order of world.orders) if (world.nations.find((nation) => nation.id === order.nationId)?.isBot) kinds.add(order.type)
    }
    for (const region of world.regions) {
      for (const value of [region.workers, region.soldiers, region.farmers, ...Object.values(region.resources)]) assert.ok(Number.isInteger(value) && value >= 0)
    }
  }
  for (const kind of ["develop", "mine", "enlist", "settle"]) assert.ok(kinds.has(kind), `bots ${kind} (saw ${[...kinds].join(", ")})`)
  assert.ok(kinds.size >= 6, `a varied repertoire: ${[...kinds].join(", ")}`)
})

test("a hungry bot region is fed first: farmed where it has workers, or sent food where it has none", () => {
  const world = quietWorld(5)
  world.populationGrowth = true // with nobody eating, nobody goes hungry
  const { bot, regions } = botOf(world)
  for (const region of regions) Object.assign(region, { workers: 20, soldiers: 6, farmers: 0, popMax: 100 })
  for (const region of regions) region.resources.food = 500
  const target = regions[1]!
  target.resources.food = 0
  const intent = botIntent(world, bot.id)
  assert.ok(intent)
  assert.equal(intent.targetRegionId, target.id)
  assert.ok((intent.type === "develop" && intent.focus === "farm") || (intent.type === "move" && intent.unit === "food"), JSON.stringify(intent))

  target.workers = 0
  const supply = candidatesFor(world, bot).find((candidate) => candidate.reason === "supply hungry region")
  assert.ok(supply, "a region with nobody to farm it is sent food")
  assert.equal(supply.draft.targetRegionId, target.id)
  assert.ok(acceptOrder(world, bot.id, supply.draft).ok)
  assert.ok(!candidatesFor(world, bot).some((candidate) => candidate.reason === "supply hungry region" && candidate.draft.targetRegionId === target.id), "food on its way is not sent twice")
})

test("bots remember each invasion once, failed or not, and forget it after 180 ticks", () => {
  const world = quietWorld()
  world.botsEnabled = true
  const { bot, regions } = botOf(world)
  const { player, home } = playerNextTo(world, regions[0]!)
  Object.assign(home, { soldiers: 60 })
  world.wars.push({ a: player.id, b: bot.id, declaredBy: player.id, startedTick: world.tick })
  const attack = acceptOrder(world, player.id, { type: "attack", fromRegionId: home.id, targetRegionId: regions[0]!.id, soldiers: 2 })
  assert.ok(attack.ok, attack.ok ? "" : attack.message)
  advanceTick(world)
  advanceTick(world)
  const memory = world.botMemory!
  const incidents = memory.incidents.filter((incident) => incident.orderId === attack.order.id)
  assert.equal(incidents.length, 1, "one entry per order, not per tick")
  assert.deepEqual([incidents[0]!.attacker, incidents[0]!.victim, incidents[0]!.response], [player.id, bot.id, false])
  assert.equal(MEMORY_TICKS, 180)
  while (world.tick <= incidents[0]!.tick + MEMORY_TICKS) advanceTick(world)
  advanceTick(world)
  assert.ok(!world.botMemory!.incidents.some((incident) => incident.orderId === attack.order.id), "forgotten")
})

test("a bot that was invaded strikes back even when it is not aggressive by nature", () => {
  // Find a world whose first bot is peaceful, so only the invasion can explain an attack.
  for (let seed = 1; seed < 400; seed++) {
    const world = quietWorld(seed)
    const { bot, regions } = botOf(world)
    if (governmentOf(world, bot.id).aggression >= 0.42) continue
    const front = regions[0]!
    const spot = world.regions.find((item) => front.neighbors.includes(item.id) && item.ownerId === null)
    if (!spot) continue
    const { player, home } = playerNextTo(world, front)
    Object.assign(front, { soldiers: 120, training: 95, health: 100, morale: 100 })
    for (const region of regions) region.resources.food = 9999
    Object.assign(home, { soldiers: 1, workers: 2, farmers: 0, training: 0, health: 30, morale: 10, defense: 0, popMax: 200 })
    home.terrain = "plains"
    const calm = candidatesFor(world, bot).filter((candidate) => candidate.draft.type === "attack" && candidate.draft.targetRegionId === home.id)
    assert.equal(calm.length, 0, "a peaceful bot leaves its neighbour alone")
    world.botMemory = { version: 1, incidents: [{ orderId: "o-x", tick: world.tick, attacker: player.id, victim: bot.id, regionId: front.id, vulnerable: false }], seen: {}, reserved: [] }
    assert.equal(threatAssessment(world, bot, player.id, governmentOf(world, bot.id)).own, true)
    // Not yet at war (say the war was made up and broken off): striking back means declaring war first.
    const declare = candidatesFor(world, bot).filter((candidate) => candidate.draft.type === "declare" && candidate.draft.allyNationId === player.id)
    assert.deepEqual(declare.map((candidate) => [candidate.draft.stance, candidate.reason]), [["war", "war: retaliation"]])
    world.wars.push({ a: player.id, b: bot.id, declaredBy: player.id, startedTick: world.tick })
    const angry = candidatesFor(world, bot).filter((candidate) => candidate.draft.type === "attack" && candidate.draft.targetRegionId === home.id)
    assert.ok(angry.length >= 1, "at war, it considers striking back")
    for (const candidate of angry) assert.equal(candidate.reason, "retaliation")
    return
  }
  assert.fail("no peaceful bot found")
})

test("bots never invade an unclaimed homeland that is waiting for a player", () => {
  for (const seed of [2, 9, 31]) {
    const world = createWorld({ seed })
    const reserved = new Set(world.playerStarts)
    for (let i = 0; i < 200 && !world.gameOver; i++) {
      advanceTick(world)
      for (const order of world.orders) {
        if (order.type !== "attack" || !world.nations.find((nation) => nation.id === order.nationId)?.isBot) continue
        const target = world.regions.find((region) => region.id === order.targetRegionId)!
        assert.ok(!(reserved.has(target.id) && target.ownerId === null), "a reserved homeland is left alone")
      }
    }
  }
})

test("an empty homeland slot is off limits to bots, though the same land unreserved would be taken", () => {
  for (let seed = 1; seed < 200; seed++) {
    const world = quietWorld(seed)
    const { bot, regions } = botOf(world)
    for (const region of regions) Object.assign(region, { soldiers: 100, training: 95, health: 100, morale: 100 })
    for (const region of world.regions) region.resources.food = 9999
    const memory = ensureBotMemory(world)
    memory.reserved = []
    const target = candidatesFor(world, bot).find((candidate) => candidate.draft.type === "attack" && world.regions[candidate.draft.targetRegionId]!.ownerId === null)
    if (!target) continue
    memory.reserved = [target.draft.targetRegionId]
    assert.ok(
      !candidatesFor(world, bot).some((candidate) => candidate.draft.type === "attack" && candidate.draft.targetRegionId === target.draft.targetRegionId),
      "reserved for a player, it is left alone",
    )
    return
  }
  assert.fail("no bot wanted unclaimed land")
})

test("bots only seek alliances they may propose, always for 100 ticks, and never with a nation that declared war on them", () => {
  const world = quietWorld()
  const { bot, regions } = botOf(world)
  const { player } = playerNextTo(world, regions[0]!)
  const offers = () => candidatesFor(world, bot).filter((candidate) => candidate.draft.type === "declare" && candidate.draft.stance === "alliance" && candidate.draft.allyNationId === player.id)
  for (const offer of offers()) assert.equal(offer.draft.ticks, BOT_ALLIANCE_TICKS)
  // Once a proposal is open, or was just refused, or the two are at war, the bot does not propose again.
  assert.ok(acceptOrder(world, player.id, { type: "declare", stance: "alliance", targetRegionId: -1, allyNationId: "nobody" }).ok === false)
  world.allianceRequests.push({ id: "r-open", fromNationId: bot.id, toNationId: player.id, lengthTicks: 100, createdTick: world.tick, expiresTick: world.tick + 12, status: "pending" })
  assert.equal(offers().length, 0, "not while a proposal is open")
  respondToAllianceRequest(world, player.id, "r-open", false)
  assert.equal(offers().length, 0, "not right after a refusal")
  world.allianceRequests = []
  world.wars.push({ a: player.id, b: bot.id, declaredBy: player.id, startedTick: world.tick })
  assert.equal(offers().length, 0, "not to a nation that has declared war on it")
})

test("a bot attacks an ally only if the government and region care little for honour and loyalty", () => {
  let checked = 0
  for (let seed = 1; seed < 120; seed++) {
    const world = quietWorld(seed)
    const [x, y] = world.nations.filter((nation) => nation.isBot) as [Nation, Nation]
    const home = world.regions.find((region) => region.ownerId === x.id)!
    const nextId = home.neighbors.find((id) => world.regions[id]!.ownerId === null)
    if (nextId === undefined) continue
    const next = world.regions[nextId]!
    next.ownerId = y.id
    Object.assign(next, { soldiers: 0, workers: 1, farmers: 0, popMax: 200, defense: 0 })
    Object.assign(home, { soldiers: 100, training: 95, health: 100, morale: 100 })
    for (const region of world.regions) region.resources.food = 9999
    x.alliances = [{ nationId: y.id, endsTick: 1000 }]
    y.alliances = [{ nationId: x.id, endsTick: 1000 }]
    const p = mixProfiles(governmentOf(world, x.id), regionalOf(world, home))
    const betrayal = candidatesFor(world, x).some((candidate) => candidate.draft.type === "attack" && candidate.draft.targetRegionId === next.id)
    if (p.honor > 0.3 || p.loyalty > 0.3) assert.equal(betrayal, false, `seed ${seed}: an honourable or loyal bot keeps faith`)
    checked++
  }
  assert.ok(checked > 50)
})

test("bots send soldiers against bandits in their own land", () => {
  const world = quietWorld()
  const { bot, regions } = botOf(world)
  const region = regions[0]!
  region.soldiers = 20
  world.conflicts.push({ id: "c-b", kind: "bandits", regionId: region.id, intensity: 60 })
  const quell = candidatesFor(world, bot).find((candidate) => candidate.draft.type === "quell")
  assert.ok(quell, "quelling is considered")
  assert.equal(quell.draft.targetRegionId, region.id)
  assert.ok((quell.draft.soldiers ?? 0) >= 1 && (quell.draft.soldiers ?? 0) <= 10)
  assert.ok(acceptOrder(world, bot.id, quell.draft).ok)
})

test("on random maps every bot gets its own character, drawn afresh with each world's seed", () => {
  const values = (axis: "aggression" | "isolation" | "honor" | "trust") => {
    const seen: number[] = []
    for (let seed = 1; seed <= 40; seed++) {
      const world = createWorld({ seed: seed * 7919, map: "random", botsEnabled: false })
      const bots = world.nations.filter((nation) => nation.isBot)
      assert.equal(bots.length, 2)
      const [x, y] = bots.map((bot) => governmentOf(world, bot.id)) as [ReturnType<typeof governmentOf>, ReturnType<typeof governmentOf>]
      assert.notDeepEqual(x, y, "the two bots of a world differ")
      seen.push(x[axis])
    }
    return seen
  }
  for (const axis of ["aggression", "isolation", "honor", "trust"] as const) {
    const seen = values(axis)
    assert.ok(Math.min(...seen) < 0.2 && Math.max(...seen) > 0.8, `${axis} ranges from low to high across worlds`)
    assert.ok(new Set(seen.map((value) => value.toFixed(3))).size >= 35, `${axis} is different in nearly every world`)
  }
})
