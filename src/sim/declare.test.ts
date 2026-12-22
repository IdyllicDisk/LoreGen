import assert from "node:assert/strict"
import { test } from "node:test"
import {
  DECLARE_TICKS,
  WAR_MORALE_PENALTY,
  acceptOrder,
  advanceTick,
  atWar,
  buildInfo,
  candidatesFor,
  claimNation,
  createWorld,
  formatInfo,
  makePeace,
  normalizeWorld,
  respondToAllianceRequest,
  warCooldownReason,
} from "./index.js"
import { governmentOf } from "./complex/state.js"
import type { Nation, OrderDraft, Region, World } from "./index.js"

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
}

/** Two players: Alpha's homeland borders Beta's, and Alpha also holds a second region. Everyone's morale is 60. */
function neighbours(): { world: World; a: Nation; b: Nation; homeA: Region; second: Region; border: Region; far: Region } {
  const world = quietWorld()
  const first = claimNation(world, "Alpha Realm")
  assert.ok(first.ok)
  const homeA = first.region
  const free = (region: Region) => region.ownerId === null
  const border = world.regions.find((region) => homeA.neighbors.includes(region.id) && free(region))!
  const second = claimNation(world, "Beta Realm", border.id)
  assert.ok(second.ok)
  const mine = world.regions.find((region) => homeA.neighbors.includes(region.id) && free(region))!
  mine.ownerId = first.nation.id
  // Beta holds a region far away too, so it survives losing its homeland.
  const far = world.regions.find((region) => free(region) && !homeA.neighbors.includes(region.id) && !border.neighbors.includes(region.id))!
  far.ownerId = second.nation.id
  // A third realm keeps the game going: if every survivor were allied, the game would end.
  claimNation(world, "Gamma Realm")
  Object.assign(homeA, { soldiers: 120, training: 90, health: 100, morale: 100 })
  Object.assign(border, { soldiers: 0, defense: 0 })
  for (const region of world.regions) region.morale = 60
  return { world, a: first.nation, b: second.nation, homeA, second: mine, border, far }
}

const declare = (world: World, from: Nation, to: Nation, stance: "war" | "peace" | "alliance", ticks?: number) =>
  acceptOrder(world, from.id, { type: "declare", stance, targetRegionId: -1, allyNationId: to.id, ...(ticks ? { ticks } : {}) } as OrderDraft)

function runTicks(world: World, n: number): void {
  for (let i = 0; i < n; i++) advanceTick(world)
}

const allied = (x: Nation, y: Nation) => x.alliances.some((item) => item.nationId === y.id)

test("another nation's land can only be attacked once war is declared on it; unclaimed land at any time", () => {
  const { world, a, b, homeA, border } = neighbours()
  const refused = acceptOrder(world, a.id, { type: "attack", fromRegionId: homeA.id, targetRegionId: border.id, soldiers: 10 })
  assert.equal(refused.ok, false)
  assert.match(refused.ok ? "" : refused.message, /belongs to Beta Realm, and you are not at war with them\. Declare war first\./)
  assert.equal(homeA.soldiers, 120, "no soldiers set out")

  const empty = world.regions.find((region) => homeA.neighbors.includes(region.id) && region.ownerId === null)
  if (empty) assert.ok(acceptOrder(world, a.id, { type: "attack", fromRegionId: homeA.id, targetRegionId: empty.id, soldiers: 5 }).ok, "unclaimed land needs no war")

  a.alliances.push({ nationId: b.id, endsTick: 1000 })
  b.alliances.push({ nationId: a.id, endsTick: 1000 })
  assert.equal(acceptOrder(world, a.id, { type: "attack", fromRegionId: homeA.id, targetRegionId: border.id, soldiers: 10 }).ok, false, "nor an ally's")
})

test("declaring war on an ally takes 4 ticks; then the war is on, the alliance is broken, and every region of the declarer loses 10 morale", () => {
  const { world, a, b, homeA, second, border, far } = neighbours()
  a.alliances.push({ nationId: b.id, endsTick: 1000 })
  b.alliances.push({ nationId: a.id, endsTick: 1000 })
  homeA.morale = 4
  const order = declare(world, a, b, "war")
  assert.ok(order.ok, order.ok ? "" : order.message)
  assert.match(order.message, /You are allied, so when it is declared the alliance ends and every region of yours loses 10 morale/)
  assert.equal(DECLARE_TICKS, 4)
  assert.equal(order.order.duration, DECLARE_TICKS)
  assert.equal(atWar(world, a.id, b.id), false, "not until it is declared")
  const twice = declare(world, a, b, "war")
  assert.match(twice.ok ? "" : twice.message, /already declaring war on Beta Realm/)
  runTicks(world, DECLARE_TICKS)
  assert.equal(order.order.status, "resolved")
  assert.ok(atWar(world, a.id, b.id) && atWar(world, b.id, a.id))
  assert.equal(allied(a, b) || allied(b, a), false, "the alliance is over on both sides")
  assert.equal(WAR_MORALE_PENALTY, 10)
  assert.deepEqual([homeA.morale, second.morale], [0, 50], "every region of the declarer, never below zero")
  assert.deepEqual([border.morale, far.morale], [60, 60], "the other side is untouched")
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text === "Alpha Realm declares war on Beta Realm."))
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text.startsWith("The alliance between Alpha Realm and Beta Realm is broken: Alpha Realm declared war on Beta Realm.")))
  const again = declare(world, a, b, "war")
  assert.match(again.ok ? "" : again.message, /already at war with Beta Realm/)

  // Now the attack is allowed, and the war shows on both nations' panels.
  assert.ok(acceptOrder(world, a.id, { type: "attack", fromRegionId: homeA.id, targetRegionId: border.id, soldiers: 10 }).ok)
  assert.deepEqual(buildInfo(world, b.id)!.status.wars, [{ name: "Alpha Realm", declaredByUs: false, sinceTick: world.tick }])
  assert.deepEqual(buildInfo(world, a.id)!.status.wars.map((war) => war.declaredByUs), [true])
  assert.match(formatInfo(buildInfo(world, a.id)!), /At war with: Beta Realm since tick/)
})

test("declaring war on a nation you are not allied with costs no morale", () => {
  const { world, a, b, homeA, second } = neighbours()
  const order = declare(world, a, b, "war")
  assert.ok(order.ok)
  assert.doesNotMatch(order.message, /morale/)
  runTicks(world, DECLARE_TICKS)
  assert.ok(atWar(world, a.id, b.id))
  assert.deepEqual([homeA.morale, second.morale], [60, 60])
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text === "You declared war on Beta Realm."))
  assert.ok(!world.log.some((entry) => entry.text.includes("costs every region")))
})

test("a war never cools by itself: it lasts until peace", () => {
  const { world, a, b } = neighbours()
  assert.ok(declare(world, a, b, "war").ok)
  runTicks(world, 300)
  assert.ok(atWar(world, a.id, b.id))
  assert.equal(world.conflicts.length, 0, "wars are not conflicts, and nothing can quell them")
})

test("peace can only be declared during a war; a player answers it, and accepting ends the war", () => {
  const { world, a, b } = neighbours()
  const none = declare(world, a, b, "peace")
  assert.equal(none.ok, false)
  assert.match(none.ok ? "" : none.message, /You are not at war with Beta Realm/)

  world.wars.push({ a: a.id, b: b.id, declaredBy: a.id, startedTick: 0 })
  const offer = declare(world, b, a, "peace")
  assert.ok(offer.ok, offer.ok ? "" : offer.message)
  runTicks(world, DECLARE_TICKS)
  assert.ok(atWar(world, a.id, b.id), "an offer is not peace until it is accepted")
  const request = buildInfo(world, a.id)!.status.allianceRequests[0]!
  assert.deepEqual([request.kind, request.fromName], ["peace", "Beta Realm"])
  assert.deepEqual(buildInfo(world, b.id)!.status.proposals.map((item) => item.kind), ["peace"])
  const repeat = declare(world, b, a, "peace")
  assert.match(repeat.ok ? "" : repeat.message, /peace offer to Alpha Realm is still waiting/)

  assert.deepEqual(respondToAllianceRequest(world, a.id, request.id, true), { ok: true, message: "You made peace with Beta Realm. Your war is over." })
  assert.equal(atWar(world, a.id, b.id), false)
  assert.equal(allied(a, b), false, "peace brings no alliance")
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text === "Beta Realm and Alpha Realm make peace: their war is over."))
})

test("a declined peace offer keeps the war on and cannot be repeated straight away", () => {
  const { world, a, b } = neighbours()
  world.wars.push({ a: a.id, b: b.id, declaredBy: a.id, startedTick: 0 })
  assert.ok(declare(world, a, b, "peace").ok)
  runTicks(world, DECLARE_TICKS)
  const request = buildInfo(world, b.id)!.status.allianceRequests[0]!
  assert.equal(respondToAllianceRequest(world, b.id, request.id, false).message, "You declined Alpha Realm's peace offer.")
  assert.ok(atWar(world, a.id, b.id))
  assert.ok(world.log.some((entry) => entry.audience === a.id && entry.text === "Beta Realm declined your peace offer."))
  const again = declare(world, a, b, "peace")
  assert.match(again.ok ? "" : again.message, /declined your last peace offer/)
  assert.ok(declare(world, a, b, "alliance", 50).ok, "a declined peace offer does not hold back an alliance proposal")
})

test("bots accept peace and alliances at once", () => {
  const world = quietWorld()
  const claimed = claimNation(world, "Alpha Realm")
  assert.ok(claimed.ok)
  const a = claimed.nation
  const bot = world.nations.find((nation) => nation.isBot)!
  world.wars.push({ a: a.id, b: bot.id, declaredBy: a.id, startedTick: 0 })
  assert.ok(declare(world, a, bot, "peace").ok)
  runTicks(world, DECLARE_TICKS)
  assert.equal(atWar(world, a.id, bot.id), false)
  assert.ok(declare(world, a, bot, "alliance", 60).ok)
  runTicks(world, DECLARE_TICKS)
  assert.ok(allied(a, bot) && allied(bot, a))
})

test("alliances may be proposed during a war, and agreeing one ends the war; declaring war again ends the alliance", () => {
  const { world, a, b } = neighbours()
  world.wars.push({ a: a.id, b: b.id, declaredBy: b.id, startedTick: 0 })
  assert.ok(declare(world, a, b, "alliance", 80).ok)
  runTicks(world, DECLARE_TICKS)
  const request = buildInfo(world, b.id)!.status.allianceRequests[0]!
  assert.equal(request.kind, "alliance")
  assert.ok(respondToAllianceRequest(world, b.id, request.id, true).ok)
  assert.ok(allied(a, b))
  assert.equal(atWar(world, a.id, b.id), false, "allies are not at war")

  // Either side can end it by declaring war, which also costs that side the morale.
  assert.ok(declare(world, b, a, "war").ok)
  runTicks(world, DECLARE_TICKS)
  assert.equal(allied(a, b), false)
  assert.ok(atWar(world, a.id, b.id))
  assert.equal(world.wars[0]!.declaredBy, b.id)
})

test("peace made while an army marches calls the attack off, and the soldiers come home", () => {
  const { world, a, b, homeA, border } = neighbours()
  world.wars.push({ a: a.id, b: b.id, declaredBy: a.id, startedTick: 0 })
  const attack = acceptOrder(world, a.id, { type: "attack", fromRegionId: homeA.id, targetRegionId: border.id, soldiers: 30 })
  assert.ok(attack.ok)
  assert.equal(homeA.soldiers, 90)
  world.wars = []
  while (world.tick < attack.order.resolvesAtTick) advanceTick(world)
  assert.equal(attack.order.status, "interrupted")
  assert.equal(border.ownerId, b.id, "no battle was fought")
  assert.equal(homeA.soldiers, 120)
  assert.ok(world.log.some((entry) => entry.audience === a.id && /called off: you are not at war with Beta Realm\. 30 soldiers returned/.test(entry.text)))
})

test("declarations name a nation that still holds land, never yourself, and say which stance", () => {
  const { world, a, b } = neighbours()
  const ask = (draft: Partial<OrderDraft>) => acceptOrder(world, a.id, { type: "declare", targetRegionId: -1, ...draft } as OrderDraft)
  assert.match((ask({ stance: "war", allyNationId: a.id }) as { message: string }).message, /yourself/)
  assert.match((ask({ stance: "war" }) as { message: string }).message, /which nation/)
  assert.match((ask({ allyNationId: b.id }) as { message: string }).message, /war, peace, alliance or surrender/)
  assert.match((ask({ stance: "alliance", allyNationId: b.id }) as { message: string }).message, /how long the alliance lasts/)
  for (const region of world.regions) if (region.ownerId === b.id) region.ownerId = null
  assert.match((ask({ stance: "war", allyNationId: b.id }) as { message: string }).message, /wiped out/)
})

test("bots must declare war before attacking another nation's land: next to a weak neighbour, an aggressive bot goes to war", () => {
  let provoked = 0
  for (let seed = 1; seed < 60 && provoked < 3; seed++) {
    const world = createWorld({ seed })
    const bot = world.nations.find((nation) => nation.isBot)!
    if (governmentOf(world, bot.id).aggression < 0.6) continue
    const home = world.regions.find((region) => region.ownerId === bot.id)!
    const spot = world.regions.find((region) => home.neighbors.includes(region.id) && region.ownerId === null)
    if (!spot) continue
    const claimed = claimNation(world, "Prey Realm", spot.id)
    assert.ok(claimed.ok)
    Object.assign(spot, { soldiers: 1, training: 0, health: 40, morale: 20 })
    provoked++
    let declaredAt: number | null = null
    for (let i = 0; i < 150 && !world.gameOver; i++) {
      advanceTick(world)
      if (declaredAt === null && atWar(world, bot.id, claimed.nation.id)) declaredAt = world.tick
      for (const order of world.orders) {
        if (order.type !== "attack" || order.status !== "active" || order.nationId !== bot.id || order.startedTick !== world.tick) continue
        const owner = world.regions[order.targetRegionId]!.ownerId
        assert.ok(owner === null || atWar(world, bot.id, owner), "a bot attacks another nation only at war with it")
      }
    }
    assert.ok(declaredAt !== null, `seed ${seed}: the aggressive bot declared war on its weak neighbour`)
    assert.equal(world.wars.find((war) => war.a === bot.id || war.b === bot.id)?.declaredBy ?? bot.id, bot.id)
  }
  assert.ok(provoked >= 1)
})

test("a bot that wants another nation's land declares war on it first", () => {
  for (let seed = 1; seed < 300; seed++) {
    const world = quietWorld()
    world.seed = seed
    const bot = world.nations.find((nation) => nation.isBot)!
    const home = world.regions.find((region) => region.ownerId === bot.id)!
    const spot = world.regions.find((region) => home.neighbors.includes(region.id) && region.ownerId === null)
    if (!spot) continue
    const claimed = claimNation(world, "Prey Realm", spot.id)
    assert.ok(claimed.ok)
    Object.assign(spot, { soldiers: 0, workers: 1, farmers: 0, popMax: 300, defense: 0 })
    for (const region of world.regions.filter((item) => item.ownerId === bot.id)) Object.assign(region, { soldiers: 120, training: 95, health: 100, morale: 100 })
    for (const region of world.regions) region.resources.food = 9999
    const options = candidatesFor(world, bot)
    if (!options.some((candidate) => candidate.draft.type === "declare" && candidate.draft.stance === "war")) continue
    assert.ok(!options.some((candidate) => candidate.draft.type === "attack" && candidate.draft.targetRegionId === spot.id), "no attack before the war")
    bot.warDeclared = { [claimed.nation.id]: world.tick }
    assert.ok(!candidatesFor(world, bot).some((candidate) => candidate.draft.stance === "war" && candidate.draft.allyNationId === claimed.nation.id), "nor a war it must still wait for")
    world.wars.push({ a: bot.id, b: claimed.nation.id, declaredBy: bot.id, startedTick: 0 })
    assert.ok(candidatesFor(world, bot).some((candidate) => candidate.draft.type === "attack" && candidate.draft.targetRegionId === spot.id), "at war, it attacks")
    return
  }
  assert.fail("no bot wanted a neighbour's land")
})

test("a nation wiped off the map fights no more wars", () => {
  const { world, a, b } = neighbours()
  world.wars.push({ a: a.id, b: b.id, declaredBy: a.id, startedTick: 0 })
  for (const region of world.regions) if (region.ownerId === b.id) region.ownerId = a.id
  advanceTick(world)
  assert.deepEqual(world.wars, [])
})

test("a bot losing a war offers peace, and a player can accept it", () => {
  for (let seed = 1; seed < 300; seed++) {
    const world = quietWorld()
    world.seed = seed
    const bot = world.nations.find((nation) => nation.isBot)!
    const home = world.regions.find((region) => region.ownerId === bot.id)!
    const spot = world.regions.find((region) => home.neighbors.includes(region.id) && region.ownerId === null)
    if (!spot) continue
    const claimed = claimNation(world, "Strong Realm", spot.id)
    assert.ok(claimed.ok)
    spot.soldiers = 500
    world.wars.push({ a: claimed.nation.id, b: bot.id, declaredBy: claimed.nation.id, startedTick: 0 })
    world.tick = 200 // a long war
    const offer = candidatesFor(world, bot).find((candidate) => candidate.draft.type === "declare" && candidate.draft.stance === "peace")
    if (!offer) continue
    assert.ok(acceptOrder(world, bot.id, offer.draft).ok)
    runTicks(world, DECLARE_TICKS)
    const request = buildInfo(world, claimed.nation.id)!.status.allianceRequests.find((item) => item.kind === "peace")
    assert.ok(request, "the offer reaches the player")
    assert.ok(respondToAllianceRequest(world, claimed.nation.id, request.id, true).ok)
    assert.equal(atWar(world, bot.id, claimed.nation.id), false)
    return
  }
  assert.fail("no bot sued for peace")
})

test("after declaring war a nation must wait 40 ticks before it declares war on the same nation again", () => {
  const { world, a, b } = neighbours()
  assert.ok(declare(world, a, b, "war").ok)
  assert.equal(warCooldownReason(world, a.id, b.id), null, "the wait starts when the war is declared, not when the order is given")
  runTicks(world, DECLARE_TICKS)
  const declared = world.tick
  assert.ok(makePeace(world, a, b))
  const refused = declare(world, a, b, "war")
  assert.deepEqual([refused.ok, refused.message], [false, `You declared war on Beta Realm on tick ${declared}. You can declare war on them again from tick ${declared + 40}.`])
  assert.equal(world.orders.filter((order) => order.status === "active").length, 0, "and takes no slot")
  // Only that nation is spared, only from war, and only the one that declared is held back.
  const third = claimNation(world, "Delta Realm")
  assert.ok(third.ok)
  assert.equal(warCooldownReason(world, a.id, third.nation.id), null)
  assert.equal(warCooldownReason(world, b.id, a.id), null)
  assert.ok(declare(world, a, b, "alliance", 50).ok)
  // The wait survives a save.
  assert.ok(warCooldownReason(normalizeWorld(JSON.parse(JSON.stringify(world)) as World), a.id, b.id))
  world.tick = declared + 39
  assert.ok(warCooldownReason(world, a.id, b.id))
  world.tick = declared + 40
  assert.equal(warCooldownReason(world, a.id, b.id), null)
  assert.ok(declare(world, a, b, "war").ok)
})

test("a declaration that finds the war already on starts no wait", () => {
  const { world, a, b } = neighbours()
  assert.ok(declare(world, a, b, "war").ok)
  assert.ok(declare(world, b, a, "war").ok)
  runTicks(world, DECLARE_TICKS)
  assert.deepEqual([a, b].map((nation) => nation.warDeclared !== undefined).sort(), [false, true])
})
