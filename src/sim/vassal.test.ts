import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ALLIANCE_COOLDOWN_TICKS,
  DECLARE_TICKS,
  REVOLT_DECLARATIONS,
  acceptOrder,
  advanceTick,
  atWar,
  buildInfo,
  checkEnding,
  claimNation,
  createWorld,
  economyOf,
  makeVassal,
  medianMorale,
  newHero,
  normalizeWorld,
  releaseVassalsOfFallen,
  removeNation,
  visibleLog,
  formatInfo,
  movementCost,
  nationSize,
  publicMap,
  refreshSkill,
  requestCancel,
  respondToAllianceRequest,
  skillForRegions,
  statusFor,
} from "./index.js"
import { alliesOf } from "./orders.js"
import { parseCommand } from "../model/parse.js"
import type { Nation, OrderDraft, Region, World } from "./index.js"

function quietWorld(): World {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  // Wealth only moves when a test says so.
  world.economy = false
  return world
}

/**
 * Three players. Alpha holds its homeland and a second region; Beta holds the region beside Alpha's homeland and one far away;
 * Gamma is a third realm. Everyone's morale is 60.
 */
function realm(): { world: World; a: Nation; b: Nation; g: Nation; homeA: Region; second: Region; border: Region; far: Region } {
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
  const far = world.regions.find((region) => free(region) && !homeA.neighbors.includes(region.id) && !border.neighbors.includes(region.id))!
  far.ownerId = second.nation.id
  const third = claimNation(world, "Gamma Realm")
  assert.ok(third.ok)
  Object.assign(homeA, { soldiers: 60, training: 90, health: 100, morale: 100 })
  Object.assign(border, { soldiers: 0, defense: 0 })
  for (const region of world.regions) region.morale = 60
  return { world, a: first.nation, b: second.nation, g: third.nation, homeA, second: mine, border, far }
}

type Stance = "war" | "peace" | "alliance" | "surrender"
const declare = (world: World, from: Nation, to: Nation, stance: Stance, ticks?: number) =>
  acceptOrder(world, from.id, { type: "declare", stance, targetRegionId: -1, allyNationId: to.id, ...(ticks ? { ticks } : {}) } as OrderDraft)

function runTicks(world: World, n: number): void {
  for (let i = 0; i < n; i++) advanceTick(world)
}

function startWar(world: World, declarer: Nation, other: Nation): void {
  world.wars.push({ a: declarer.id, b: other.id, declaredBy: declarer.id, startedTick: world.tick })
}

/** `loser` offers to surrender to `victor`, the offer arrives, and `victor` answers it. */
function surrender(world: World, loser: Nation, victor: Nation, accept = true): { ok: boolean; message: string } {
  const offered = declare(world, loser, victor, "surrender")
  assert.ok(offered.ok, offered.ok ? "" : offered.message)
  runTicks(world, DECLARE_TICKS)
  const request = buildInfo(world, victor.id)!.status.allianceRequests.find((item) => item.kind === "surrender")
  assert.ok(request, "the surrender reached the victor")
  return respondToAllianceRequest(world, victor.id, request.id, accept)
}

const nation = (world: World, id: string): Nation => world.nations.find((item) => item.id === id)!

test("a surrender is put to the victor as a card, and accepting it makes the nation a vassal and moves half its wealth", () => {
  const { world, a, b, border, far } = realm()
  startWar(world, a, b)
  a.wealth = 10
  b.wealth = 101
  const offered = declare(world, b, a, "surrender")
  assert.ok(offered.ok)
  assert.match(offered.ok ? offered.message : "", /Offering to surrender to Alpha Realm/)
  runTicks(world, DECLARE_TICKS)
  assert.equal(b.vassalOf, undefined, "an offer is not a surrender until it is accepted")
  const card = buildInfo(world, a.id)!.status.allianceRequests[0]!
  assert.deepEqual([card.kind, card.fromName], ["surrender", "Beta Realm"])
  assert.deepEqual(buildInfo(world, b.id)!.status.proposals.map((item) => item.kind), ["surrender"])
  assert.match((declare(world, b, a, "surrender") as { message: string }).message, /surrender to Alpha Realm is still waiting/)

  const answer = respondToAllianceRequest(world, a.id, card.id, true)
  assert.deepEqual(answer, { ok: true, message: "Beta Realm is now your vassal. Half of its wealth, 50, came to you." })
  assert.equal(b.vassalOf, a.id)
  assert.equal(b.wealth, 51, "half of 101, rounded down, was taken")
  assert.equal(a.wealth, 60)
  assert.equal(atWar(world, a.id, b.id), false, "the war between them is over")
  assert.equal(world.wars.length, 0)
  assert.equal(border.ownerId, b.id, "it keeps its land")
  assert.equal(far.ownerId, b.id)
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text === "Beta Realm has surrendered to Alpha Realm and is now its vassal."))
  assert.deepEqual([statusFor(world, b.id)!.overlord, statusFor(world, a.id)!.vassals], ["Alpha Realm", ["Beta Realm"]])
})

test("a declined surrender keeps the war on and cannot be repeated straight away", () => {
  const { world, a, b } = realm()
  startWar(world, a, b)
  const answer = surrender(world, b, a, false)
  assert.equal(answer.message, "You declined Beta Realm's surrender.")
  assert.equal(b.vassalOf, undefined)
  assert.ok(atWar(world, a.id, b.id))
  assert.ok(world.log.some((entry) => entry.audience === b.id && entry.text === "Alpha Realm declined your surrender."))
  const again = declare(world, b, a, "surrender")
  assert.match(again.ok ? "" : again.message, /declined your last surrender/)
})

test("a surrender needs a war, a player to take it, and a victor that is not itself a vassal", () => {
  const { world, a, b, g } = realm()
  assert.match((declare(world, b, a, "surrender") as { message: string }).message, /not at war with Alpha Realm/)
  startWar(world, a, b)
  const bot = { ...a, id: "bot", name: "Botland", isBot: true, alliances: [] } as Nation
  world.nations.push(bot)
  world.regions.find((region) => region.ownerId === null)!.ownerId = bot.id
  startWar(world, b, bot)
  const toBot = declare(world, b, bot, "surrender")
  assert.match(toBot.ok ? "" : toBot.message, /never takes a surrender/)
  const fromBot = acceptOrder(world, bot.id, { type: "declare", stance: "surrender", targetRegionId: -1, allyNationId: a.id } as OrderDraft)
  assert.match(fromBot.ok ? "" : fromBot.message, /Bots never surrender/)
  // Gamma surrenders to Alpha; then nobody may surrender to Gamma, who is Alpha's vassal.
  startWar(world, a, g)
  assert.ok(surrender(world, g, a).ok)
  startWar(world, a, b)
  const toVassal = declare(world, b, g, "surrender")
  assert.match(toVassal.ok ? "" : toVassal.message, /Gamma Realm is a vassal of Alpha Realm and cannot be dealt with directly\. Declare to Alpha Realm instead/)
})

test("a pending surrender lapses if the war ended first", () => {
  const { world, a, b } = realm()
  startWar(world, a, b)
  assert.ok(declare(world, b, a, "surrender").ok)
  runTicks(world, DECLARE_TICKS)
  const card = buildInfo(world, a.id)!.status.allianceRequests[0]!
  world.wars = []
  const late = respondToAllianceRequest(world, a.id, card.id, true)
  assert.equal(late.ok, false)
  assert.match(late.message, /no longer at war/)
  assert.equal(b.vassalOf, undefined)
  assert.equal(world.allianceRequests.find((item) => item.id === card.id)?.status, "expired")
})

test("a surrender card is void once its sender has become another nation's vassal", () => {
  const { world, a, b, g } = realm()
  // Beta offers to surrender to Alpha, then Gamma takes Beta's surrender first: Alpha's card is void.
  startWar(world, a, b)
  startWar(world, g, b)
  assert.ok(declare(world, b, a, "surrender").ok)
  runTicks(world, DECLARE_TICKS)
  const stale = buildInfo(world, a.id)!.status.allianceRequests.find((item) => item.kind === "surrender")!
  const first = declare(world, b, g, "surrender")
  assert.ok(first.ok)
  runTicks(world, DECLARE_TICKS)
  const cardG = buildInfo(world, g.id)!.status.allianceRequests.find((item) => item.kind === "surrender")!
  assert.ok(respondToAllianceRequest(world, g.id, cardG.id, true).ok)
  assert.equal(b.vassalOf, g.id)
  assert.equal(respondToAllianceRequest(world, a.id, stale.id, true).ok, false)
  assert.equal(b.vassalOf, g.id, "the vassal stays with the victor that took it first")
})

test("a vassal cannot enlist, attack, or declare anything to anyone but its victor", () => {
  const { world, a, b, g, border, far } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  border.workers = 30
  border.soldiers = 20
  startWar(world, a, g)
  const refused = (draft: OrderDraft) => {
    const result = acceptOrder(world, b.id, draft)
    assert.equal(result.ok, false)
    return result.ok ? "" : result.message
  }
  assert.equal(refused({ type: "enlist", targetRegionId: border.id, workers: 5 }), "Beta Realm is a vassal of Alpha Realm and cannot enlist soldiers.")
  assert.match(refused({ type: "attack", targetRegionId: far.id, fromRegionId: border.id, soldiers: 5 }), /cannot attack regions/)
  for (const stance of ["war", "peace", "alliance", "surrender"] as const) {
    assert.match(refused({ type: "declare", stance, targetRegionId: -1, allyNationId: g.id, ticks: 50 }), /cannot declare anything but war on Alpha Realm\.$/)
    // Of its victor it may ask nothing: only declare war on it.
    if (stance !== "war") assert.match(refused({ type: "declare", stance, targetRegionId: -1, allyNationId: a.id, ticks: 50 }), /cannot declare anything but war on Alpha Realm\.$/)
  }
  assert.equal(border.workers, 30, "refused orders take nothing")
  // It can still work its land.
  const develop = acceptOrder(world, b.id, { type: "develop", targetRegionId: border.id, workers: 5, focus: "farm" })
  assert.ok(develop.ok, develop.ok ? "" : develop.message)
  // And nobody can deal with it directly: not Alpha (its victor), not Gamma.
  assert.match((declare(world, a, b, "war") as { message: string }).message, /Beta Realm is your vassal/)
  assert.match((declare(world, g, b, "peace") as { message: string }).message, /vassal of Alpha Realm/)
  assert.match((declare(world, g, b, "alliance", 50) as { message: string }).message, /vassal of Alpha Realm/)
})

test("orders a vassal had under way that it may no longer give are called off when it surrenders", () => {
  const { world, a, b, g, border, far } = realm()
  startWar(world, a, b)
  startWar(world, b, g)
  b.max_regions = 15
  border.workers = 30
  border.soldiers = 20
  const enlist = acceptOrder(world, b.id, { type: "enlist", targetRegionId: border.id, workers: 10 })
  assert.ok(enlist.ok)
  assert.equal(border.workers, 20)
  // An attack on the far side: Gamma holds a region next to Beta's border region.
  const target = world.regions.find((region) => border.neighbors.includes(region.id) && region.ownerId === null)!
  target.ownerId = g.id
  const attack = acceptOrder(world, b.id, { type: "attack", targetRegionId: target.id, fromRegionId: border.id, soldiers: 15 })
  assert.ok(attack.ok, attack.ok ? "" : attack.message)
  assert.equal(border.soldiers, 5)
  // The surrender is accepted while both orders are still under way (the offer itself takes longer than they do).
  world.orders.forEach((order) => { order.resolvesAtTick = world.tick + 50 })
  makeVassal(world, a, b)
  advanceTick(world)
  const summaries = world.orders.filter((order) => order.nationId === b.id)
  assert.deepEqual(summaries.map((order) => order.status), ["interrupted", "interrupted"])
  assert.equal(border.workers, 30, "the workers who were to enlist came home")
  assert.equal(border.soldiers, 20, "the soldiers who marched came home")
  assert.equal(far.ownerId, b.id)
})

test("a victor may enlist, train and attack from its vassal's regions, which a vassal itself may not", () => {
  const { world, a, b, g, border } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  a.max_regions = 15
  border.workers = 30
  border.soldiers = 25
  border.training = 80
  const enlist = acceptOrder(world, a.id, { type: "enlist", targetRegionId: border.id, workers: 10 })
  assert.ok(enlist.ok, enlist.ok ? "" : enlist.message)
  assert.equal(border.workers, 20)
  // Alpha's regions never include Beta's: the order belongs to Alpha and fills one of Alpha's slots.
  assert.equal(world.orders.find((order) => order.targetRegionId === border.id)?.nationId, a.id)

  // Alpha is at war with Gamma, whose region lies next to Beta's: the attack sets out from Beta's land.
  startWar(world, a, g)
  const target = world.regions.find((region) => border.neighbors.includes(region.id) && region.ownerId === null)!
  target.ownerId = g.id
  const attack = acceptOrder(world, a.id, { type: "attack", targetRegionId: target.id, fromRegionId: border.id, soldiers: 20 })
  assert.ok(attack.ok, attack.ok ? "" : attack.message)
  assert.equal(border.soldiers, 5)
  // Alpha may not attack its own vassal's region, nor any region of its vassal's by the vassal's side.
  const own = acceptOrder(world, a.id, { type: "attack", targetRegionId: border.id, fromRegionId: world.regions.find((region) => region.ownerId === a.id)!.id, soldiers: 1 })
  assert.equal(own.ok, false)
  assert.match(own.ok ? "" : own.message, /already yours/)
})

test("a vassal stands where its victor stands: at war, at peace and allied", () => {
  const { world, a, b, g, border } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  assert.equal(atWar(world, b.id, g.id), false)

  startWar(world, a, g)
  assert.ok(atWar(world, b.id, g.id), "Alpha is at war with Gamma, so Beta is too")
  assert.ok(atWar(world, g.id, b.id))
  assert.equal(atWar(world, a.id, b.id), false, "a victor is never at war with its vassal")
  const status = statusFor(world, b.id)!
  assert.deepEqual(status.wars.map((item) => item.name), ["Gamma Realm"])
  assert.equal(status.wars[0]!.declaredByUs, true, "it shows the victor's war as its own")
  // Gamma may attack Beta's land, because it is at war with Beta's victor, and Beta's land may be attacked.
  const gamma = world.regions.find((region) => region.ownerId === g.id)!
  gamma.soldiers = 40
  const adjacent = world.regions.find((region) => region.ownerId === null && gamma.neighbors.includes(region.id))!
  adjacent.ownerId = b.id
  const attack = acceptOrder(world, g.id, { type: "attack", targetRegionId: adjacent.id, fromRegionId: gamma.id, soldiers: 20 })
  assert.ok(attack.ok, attack.ok ? "" : attack.message)

  // Peace for the victor is peace for the vassal.
  world.wars = []
  assert.equal(atWar(world, b.id, g.id), false)
  // And so is an alliance: the vassal may send goods into the ally's land, which a stranger could not.
  a.alliances.push({ nationId: g.id, endsTick: 500 })
  g.alliances.push({ nationId: a.id, endsTick: 500 })
  assert.ok(alliesOf(world, b).has(g.id))
  assert.ok(alliesOf(world, b).has(a.id))
  assert.ok(alliesOf(world, g).has(b.id), "the ally's side includes the vassal")
  border.resources.food = 50
  const next = world.regions.find((region) => border.neighbors.includes(region.id) && region.ownerId !== b.id && region.ownerId !== a.id)!
  next.ownerId = g.id
  const gift = acceptOrder(world, b.id, { type: "move", unit: "food", amount: 10, fromRegionId: border.id, targetRegionId: next.id })
  assert.ok(gift.ok, gift.ok ? "" : gift.message)
  assert.deepEqual(statusFor(world, b.id)!.alliances.map((item) => item.name), ["Gamma Realm"])
})

test("a victor declaring war, peace or alliance carries its vassals with it, and its surrender takes them along", () => {
  const { world, a, b, g, homeA } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  // The victor declares war: the public log names the vassal that must fight too.
  assert.ok(declare(world, a, g, "war").ok)
  runTicks(world, DECLARE_TICKS)
  assert.ok(world.log.some((entry) => entry.audience === "public" && /Alpha Realm declares war on Gamma Realm\. Its vassal Beta Realm must fight too\./.test(entry.text)))
  assert.ok(atWar(world, b.id, g.id))

  // Now Alpha surrenders to Gamma. Beta, its vassal, goes with it, and half of each treasury goes to Gamma.
  a.wealth = 200
  b.wealth = 40
  g.wealth = 7
  homeA.soldiers = 0
  assert.ok(surrender(world, a, g).ok)
  assert.equal(a.vassalOf, g.id)
  assert.equal(b.vassalOf, g.id, "Beta follows its victor into surrender")
  assert.equal(a.wealth, 100)
  assert.equal(b.wealth, 20)
  assert.equal(g.wealth, 7 + 100 + 20)
  assert.equal(atWar(world, a.id, g.id), false)
  assert.equal(atWar(world, b.id, g.id), false)
  assert.deepEqual(world.wars, [])
  assert.deepEqual(statusFor(world, g.id)!.vassals.sort(), ["Alpha Realm", "Beta Realm"])
})

test("a victor and its vassal may move through each other's regions, and the victor's attacks cross its vassal's land", () => {
  const { world, a, b, g, homeA, border } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  homeA.workers = 20
  border.workers = 20
  border.soldiers = 0
  homeA.popMax = 100
  border.popMax = 100
  // Alpha sends workers into Beta's region as it would its own: it is not a gift.
  const sent = acceptOrder(world, a.id, { type: "move", unit: "workers", workers: 5, fromRegionId: homeA.id, targetRegionId: border.id })
  assert.ok(sent.ok, sent.ok ? "" : sent.message)
  // Beta sends workers into Alpha's homeland.
  const back = acceptOrder(world, b.id, { type: "move", unit: "workers", workers: 5, fromRegionId: border.id, targetRegionId: homeA.id })
  assert.ok(back.ok, back.ok ? "" : back.message)
  runTicks(world, 60)
  assert.equal(homeA.workers, 20, "both arrived")
  assert.equal(border.workers, 20)

  // An attack path that crosses a vassal's land: a chain of regions Alpha - Beta - Gamma.
  const chain = world.regions.filter((region) => region.ownerId !== null)
  const [start, middle, end] = pickChain(world)
  start.ownerId = a.id
  middle.ownerId = b.id
  end.ownerId = g.id
  assert.equal(chain.length > 0, true)
  const without = movementCost(world.regions, start.id, end.id, a.id, true)
  const withVassals = movementCost(world.regions, start.id, end.id, a.id, true, undefined, new Set([b.id]))
  assert.ok(withVassals != null, "the route crosses the vassal's land")
  assert.ok(without == null || without >= withVassals!, "without the vassal the way is shut or longer")
})

/** Three regions in a row, each next to the next and the first not next to the last. */
function pickChain(world: World): [Region, Region, Region] {
  for (const first of world.regions) {
    for (const mid of first.neighbors) {
      const middle = world.regions.find((region) => region.id === mid)!
      for (const last of middle.neighbors) {
        if (last === first.id || first.neighbors.includes(last)) continue
        const end = world.regions.find((region) => region.id === last)!
        const others = first.neighbors.filter((id) => id !== mid)
        // The shortcut must not exist: the first region's other neighbours must not touch the last.
        if (others.some((id) => world.regions.find((region) => region.id === id)!.neighbors.includes(last))) continue
        return [first, middle, end]
      }
    }
  }
  throw new Error("no chain")
}

test("half of a vassal's taxes goes to its victor each tick", () => {
  const { world, a, b } = realm()
  world.economy = true
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  a.wealth = 500
  b.wealth = 500
  const before = { a: economyOf(world, a), b: economyOf(world, b) }
  assert.ok(before.b.income > 1, "the vassal's regions pay something")
  assert.equal(before.b.tribute, Math.floor(before.b.income / 2))
  assert.equal(before.a.tribute, 0, "a victor pays no one")
  advanceTick(world)
  assert.equal(b.wealth, 500 + before.b.income - before.b.tribute - before.b.upkeep)
  assert.equal(a.wealth, 500 + before.a.income - before.a.upkeep + before.b.tribute)
  assert.equal(statusFor(world, b.id)!.economy.tribute, before.b.tribute)
})

test("half of what a vassal's land earns from develop goes to its victor, whoever gave the order", () => {
  const { world, a, b, border } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  border.workers = 40
  border.farmability = 1
  const run = (commander: Nation): { kept: number; tribute: number; victorGain: number; vassalGain: number } => {
    const ownerBefore = b.wealth
    const victorBefore = a.wealth
    const order = acceptOrder(world, commander.id, { type: "develop", targetRegionId: border.id, workers: 10, focus: "farm" })
    assert.ok(order.ok, order.ok ? "" : order.message)
    let found: { wealth?: number; tribute?: number } | undefined
    for (let i = 0; i < 80 && !found; i++) {
      const report = advanceTick(world)
      found = report.outcomes.find((outcome) => outcome.type === "develop" && outcome.nationId === commander.id)?.numbers
    }
    assert.ok(found, "the order finished")
    return { kept: found.wealth ?? 0, tribute: found.tribute ?? 0, victorGain: a.wealth - victorBefore, vassalGain: b.wealth - ownerBefore }
  }
  const byVassal = run(b)
  const earned = byVassal.vassalGain + byVassal.victorGain
  assert.ok(earned >= 2, "something was earned")
  assert.equal(byVassal.victorGain, Math.floor(earned / 2))
  assert.equal(byVassal.kept, byVassal.vassalGain, "the report shows what the vassal kept")
  assert.equal(byVassal.tribute, byVassal.victorGain, "and what went to the victor")

  const byVictor = run(a)
  const total = byVictor.vassalGain + byVictor.victorGain
  assert.equal(byVictor.victorGain, Math.floor(total / 2), "the same split when the victor commands the work")
  assert.equal(byVictor.kept, byVictor.victorGain)
})

test("vassal regions do not count towards the victor's regions or skill", () => {
  const { world, a, b } = realm()
  // Give Beta a great many regions.
  for (const region of world.regions.filter((item) => item.ownerId === null).slice(0, 8)) region.ownerId = b.id
  assert.ok(nationSize(world, b.id).regions >= 10)
  refreshSkill(world, a)
  const skill = a.skill
  const regions = nationSize(world, a.id).regions
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  refreshSkill(world, a)
  assert.equal(nationSize(world, a.id).regions, regions)
  assert.equal(a.max_regions, regions)
  assert.equal(a.skill, skill)
  assert.equal(a.skill, skillForRegions(regions))
  assert.equal(statusFor(world, a.id)!.regions, regions, "the status counts only its own")
  // The victor still sees them as land it commands.
  const info = buildInfo(world, a.id)!
  assert.ok(info.vassalRegions.length >= 10)
  assert.equal(info.ownRegions.length, regions)
  assert.match(formatInfo(info), /Regions of your vassals:/)
})

test("the map marks a vassal's regions with the victor's colour", () => {
  const { world, a, b, border } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  const regions = publicMap(world).regions
  const marked = regions.find((region) => region.id === border.id)!
  assert.deepEqual(marked.overlord, { id: a.id, name: "Alpha Realm", color: a.color })
  assert.equal(marked.color, b.color, "the region keeps its owner's own colour underneath the stripes")
  assert.equal(regions.find((region) => region.ownerId === a.id)!.overlord, undefined)
})

test("when only a victor and its vassal remain, the game ends and the victor wins", () => {
  const { world, a, b, g } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  assert.equal(checkEnding(world), null, "Gamma still holds land")
  for (const region of world.regions) if (region.ownerId !== a.id && region.ownerId !== b.id) region.ownerId = null
  assert.ok(g.id)
  assert.deepEqual(checkEnding(world), { tick: world.tick, reason: "last-standing", winnerNationId: a.id })
})

test("a vassal is free once its victor has fallen", () => {
  const { world, a, b } = realm()
  startWar(world, a, b)
  assert.ok(surrender(world, b, a).ok)
  for (const region of world.regions) if (region.ownerId === a.id) region.ownerId = null
  advanceTick(world)
  assert.equal(b.vassalOf, undefined)
  assert.ok(world.log.some((entry) => entry.audience === "public" && entry.text === "Beta Realm is free: Alpha Realm has fallen, and it is a vassal no longer."))
})

test("a saved vassal whose victor is gone is its own master again when the world loads", async () => {
  const { normalizeWorld } = await import("./index.js")
  const { world, a, b } = realm()
  b.vassalOf = "nobody"
  normalizeWorld(world)
  assert.equal(b.vassalOf, undefined)
  b.vassalOf = a.id
  a.vassalOf = b.id
  normalizeWorld(world)
  assert.equal(a.vassalOf === undefined || b.vassalOf === undefined, true, "two nations never serve each other")
})

test("the surrender command parses, and bots neither offer nor take one", () => {
  const { world, a, b } = realm()
  const parsed = parseCommand("declare surrender to Beta Realm", world, a.id)
  assert.deepEqual(parsed, { ok: true, draft: { type: "declare", stance: "surrender", targetRegionId: -1, allyNationId: b.id } })
  assert.deepEqual(parseCommand("declare surrender with beta realm", world, a.id), parsed)
  assert.match((parseCommand("declare surrender to Beta Realm for 10 ticks", world, a.id) as { message: string }).message, /Only an alliance has a length/)
  assert.match((parseCommand("declare surrender to Alpha Realm", world, a.id) as { message: string }).message, /cannot declare surrender to yourself/)

  // A world with bots at war: no bot ever sends a surrender or becomes a vassal, however long it plays.
  const busy = createWorld({ randomEvents: true, botsEnabled: true, populationGrowth: true })
  const claimed = claimNation(busy, "Alpha Realm")
  assert.ok(claimed.ok)
  for (const bot of busy.nations.filter((item) => item.isBot)) {
    for (const other of busy.nations) if (other.id !== bot.id) busy.wars.push({ a: bot.id, b: other.id, declaredBy: bot.id, startedTick: 0 })
    break
  }
  for (let i = 0; i < 120; i++) {
    advanceTick(busy)
    assert.equal(busy.allianceRequests.some((request) => request.kind === "surrender"), false)
    assert.equal(busy.orders.some((order) => order.type === "declare" && order.stance === "surrender"), false)
  }
  assert.equal(busy.nations.some((item) => item.isBot && item.vassalOf !== undefined), false)
})

// ---- morale on surrender --------------------------------------------------------------------------------------------

test("the median morale is the middle one, or the rounded mean of the middle two, of the nation's own regions", () => {
  const { world, a, b } = realm()
  const land = world.regions.filter((region) => region.ownerId === null).slice(0, 3)
  const own = world.regions.filter((region) => region.ownerId === a.id)
  const set = (...morale: number[]): number | null => {
    const all = [...own, ...land].slice(0, morale.length)
    for (const region of [...own, ...land]) region.ownerId = null
    all.forEach((region, i) => Object.assign(region, { ownerId: a.id, morale: morale[i] }))
    return medianMorale(world, a.id)
  }
  assert.equal(set(36), 36)
  assert.equal(set(90, 10, 36), 36)
  assert.equal(set(30, 41), 36, "35.5 rounds up")
  assert.equal(set(100, 0, 40, 20), 30)
  assert.equal(set(9, 100, 8, 10, 100), 10, "in the order of numbers, not of text")
  assert.equal(set(), null)
  b.vassalOf = a.id
  assert.equal(set(36), 36, "a vassal's regions do not count")
})

test("a surrender sets morale in every region of the new vassal to the victor's median, up or down", () => {
  const { world, a, b, g, homeA, second, border, far } = realm()
  const third = world.regions.find((region) => region.ownerId === null)!
  third.ownerId = a.id
  Object.assign(homeA, { morale: 90 })
  Object.assign(second, { morale: 36 })
  Object.assign(third, { morale: 12 })
  Object.assign(border, { morale: 5 })
  Object.assign(far, { morale: 99 })
  const gamma = world.regions.find((region) => region.ownerId === g.id)!
  startWar(world, a, b)
  makeVassal(world, a, b)
  assert.deepEqual([border.morale, far.morale], [36, 36])
  assert.deepEqual([homeA.morale, second.morale, third.morale, gamma.morale], [90, 36, 12, 60], "nobody else's changes")
  assert.ok(visibleLog(world, b.id).some((entry) => /Morale in all your regions is now 36/.test(entry.text)))

  // Its victor surrenders in turn: both take the new victor's.
  gamma.morale = 71
  makeVassal(world, g, a)
  assert.deepEqual([homeA.morale, third.morale, border.morale, far.morale], [71, 71, 71, 71])
})

test("a victor with no region left has no morale to give", () => {
  const { world, a, b, homeA, second, border } = realm()
  homeA.ownerId = second.ownerId = null
  border.morale = 22
  makeVassal(world, a, b)
  assert.equal(border.morale, 22)
})

// ---- revolt ---------------------------------------------------------------------------------------------------------

/** Beta, already a vassal of Alpha. */
function subdued(): ReturnType<typeof realm> {
  const it = realm()
  makeVassal(it.world, it.a, it.b)
  return it
}

/** Lets the wait since the last declaration of war run out, without the ticks that would change everything else. */
const wait = (nation: Nation): void => { delete nation.warDeclared }

const revolt = (world: World, vassal: Nation, lord: Nation): void => {
  wait(vassal)
  const order = declare(world, vassal, lord, "war")
  assert.ok(order.ok, order.message)
  runTicks(world, DECLARE_TICKS)
}

/** The victor offers its vassal peace, and the vassal answers. */
function appease(world: World, lord: Nation, vassal: Nation, accept: boolean): { ok: boolean; message: string } {
  const offered = declare(world, lord, vassal, "peace")
  assert.ok(offered.ok, offered.message)
  runTicks(world, DECLARE_TICKS)
  const request = buildInfo(world, vassal.id)!.status.allianceRequests.find((item) => item.kind === "peace")
  assert.ok(request, "the offer reached the vassal")
  return respondToAllianceRequest(world, vassal.id, request.id, accept)
}

test("a vassal's first declaration of war on its victor changes nothing but the count", () => {
  const { world, a, b, border, homeA } = subdued()
  assert.deepEqual(statusFor(world, b.id)!.revolt, { declared: 0, needed: REVOLT_DECLARATIONS })
  const order = declare(world, b, a, "war")
  assert.ok(order.ok)
  assert.match(order.message, /first of 2 times/)
  assert.equal(b.revolt, undefined, "not until it is declared")
  assert.match((declare(world, b, a, "war") as { message: string }).message, /already declaring war/, "one at a time")
  runTicks(world, DECLARE_TICKS)
  assert.deepEqual([b.revolt, b.vassalOf, world.wars.length, atWar(world, a.id, b.id)], [1, a.id, 0, false])
  assert.deepEqual([statusFor(world, b.id)!.revolt!.declared, statusFor(world, a.id)!.rebels, statusFor(world, a.id)!.revolt], [1, ["Beta Realm"], null])
  assert.match(formatInfo(buildInfo(world, b.id)!), /declared 1 of the 2 times/)
  assert.match(formatInfo(buildInfo(world, a.id)!), /In revolt: Beta Realm/)
  border.soldiers = 20
  assert.equal(acceptOrder(world, b.id, { type: "attack", targetRegionId: homeA.id, soldiers: 5 }).ok, false, "still a vassal")
})

test("a second declaration, with no peace between, frees the vassal and puts it at war with its victor alone", () => {
  const { world, a, b, g, border, homeA } = subdued()
  startWar(world, a, g)
  revolt(world, b, a)
  revolt(world, b, a)
  assert.deepEqual([b.vassalOf, b.revolt, atWar(world, a.id, b.id), atWar(world, b.id, g.id), atWar(world, a.id, g.id)], [undefined, undefined, true, false, true])
  assert.deepEqual(world.wars.filter((war) => war.a === b.id || war.b === b.id).map((war) => war.declaredBy), [b.id])
  const status = statusFor(world, b.id)!
  assert.deepEqual([status.overlord, status.revolt, status.wars.map((item) => item.name), statusFor(world, a.id)!.vassals], [null, null, ["Alpha Realm"], []])
  assert.ok(visibleLog(world, g.id).some((entry) => /Beta Realm has broken free of Alpha Realm/.test(entry.text)), "everyone hears of it")
  assert.ok(visibleLog(world, b.id).some((entry) => /You are free, and at war with them/.test(entry.text)))
  // Its own master again: it may raise troops, attack its old victor, and deal with others.
  border.soldiers = 20
  border.workers = 20
  assert.ok(acceptOrder(world, b.id, { type: "enlist", targetRegionId: border.id, workers: 2 }).ok)
  const attack = acceptOrder(world, b.id, { type: "attack", targetRegionId: homeA.id, fromRegionId: border.id, soldiers: 5 })
  assert.ok(attack.ok, attack.message)
  assert.equal(acceptOrder(world, a.id, { type: "enlist", targetRegionId: border.id, workers: 2 }).ok, false, "and its old victor commands its land no more")
})

test("accepting the victor's peace starts the count over; declining it does not", () => {
  const { world, a, b } = subdued()
  assert.match((declare(world, a, b, "peace") as { message: string }).message, /is your vassal/, "there is nothing to make peace over yet")
  revolt(world, b, a)
  const accepted = appease(world, a, b, true)
  assert.ok(accepted.ok, accepted.message)
  assert.match(accepted.message, /still its vassal/)
  assert.deepEqual([b.revolt, b.vassalOf], [undefined, a.id])
  revolt(world, b, a)
  assert.deepEqual([b.revolt, b.vassalOf], [1, a.id], "the first again")
  assert.ok(appease(world, a, b, false).ok)
  assert.equal(b.revolt, 1)
  assert.match((declare(world, a, b, "peace") as { message: string }).message, /declined your last peace offer/)
  revolt(world, b, a)
  assert.equal(b.vassalOf, undefined)
  assert.ok(ALLIANCE_COOLDOWN_TICKS > DECLARE_TICKS)
})

test("a declaration already on its way when the vassal accepts peace does not count after it", () => {
  const { world, a, b } = subdued()
  revolt(world, b, a)
  const offer = declare(world, a, b, "peace")
  assert.ok(offer.ok)
  runTicks(world, DECLARE_TICKS - 1)
  wait(b)
  const second = declare(world, b, a, "war")
  assert.ok(second.ok)
  runTicks(world, 1)
  const request = world.allianceRequests.find((item) => item.toNationId === b.id && item.status === "pending")!
  assert.ok(respondToAllianceRequest(world, b.id, request.id, true).ok)
  runTicks(world, DECLARE_TICKS)
  assert.deepEqual([second.order.status, b.revolt, b.vassalOf], ["interrupted", undefined, a.id])
})

test("a peace offer open or on its way when the vassal breaks free is void, and may be made again at once", () => {
  for (const delivered of [true, false]) {
    const { world, a, b } = subdued()
    revolt(world, b, a)
    wait(b)
    const [offer, war] = delivered ? [declare(world, a, b, "peace"), null] : [null, declare(world, b, a, "war")]
    if (delivered) runTicks(world, DECLARE_TICKS)
    else runTicks(world, 1)
    const late = delivered ? declare(world, b, a, "war") : declare(world, a, b, "peace")
    assert.ok(late.ok)
    assert.ok(delivered ? offer!.ok : war!.ok)
    runTicks(world, DECLARE_TICKS)
    assert.equal(b.vassalOf, undefined)
    assert.deepEqual([world.allianceRequests.filter((item) => item.status === "pending").length, atWar(world, a.id, b.id)], [0, true])
    const again = declare(world, a, b, "peace")
    assert.ok(again.ok, again.message)
  }
})

test("a vassal must wait 40 ticks after its first declaration before the second", () => {
  const { world, a, b } = subdued()
  assert.ok(declare(world, b, a, "war").ok, "the first needs no wait")
  runTicks(world, DECLARE_TICKS)
  const first = world.tick
  assert.match((declare(world, b, a, "war") as { message: string }).message, new RegExp(`again from tick ${first + ALLIANCE_COOLDOWN_TICKS}\\.`))
  // The victor may offer peace in the meantime. Accepting it does not shorten the wait.
  assert.ok(appease(world, a, b, true).ok)
  runTicks(world, first + ALLIANCE_COOLDOWN_TICKS - 1 - world.tick)
  assert.equal(declare(world, b, a, "war").ok, false, "one tick short")
  runTicks(world, 1)
  assert.ok(declare(world, b, a, "war").ok)
})

test("a vassal's declaration it cancels does not count", () => {
  const { world, a, b } = subdued()
  const order = declare(world, b, a, "war")
  assert.ok(order.ok && requestCancel(world, b.id, order.order.id).ok)
  runTicks(world, DECLARE_TICKS + 2)
  assert.equal(b.revolt, undefined)
})

test("what the old victor had under way on the freed land ends with everyone home, and its hero leaves unhurt", () => {
  const { world, a, b, homeA, border, far } = subdued()
  a.max_regions = 15
  revolt(world, b, a)
  // A second region of Beta's beside the first, for a move that both sets out from and heads for land that will be free.
  const beside = world.regions.find((region) => border.neighbors.includes(region.id) && region.ownerId === null)!
  beside.ownerId = b.id
  for (const region of [border, far, homeA, beside]) Object.assign(region, { workers: 30, soldiers: 30, popMax: 100 })
  a.hero = { ...newHero(border.id), abilities: ["powerful"] }
  const give = (draft: OrderDraft) => {
    const result = acceptOrder(world, a.id, draft)
    assert.ok(result.ok, result.message)
    result.order.resolvesAtTick = world.tick + 99
    return result.order
  }
  const orders = [
    give({ type: "develop", targetRegionId: border.id, workers: 7, focus: "farm" }),
    give({ type: "enlist", targetRegionId: border.id, workers: 5 }),
    give({ type: "move", targetRegionId: border.id, fromRegionId: homeA.id, unit: "soldiers", soldiers: 9 }),
    give({ type: "move", targetRegionId: border.id, fromRegionId: beside.id, unit: "workers", workers: 8 }),
  ]
  revolt(world, b, a)
  runTicks(world, 1)
  assert.deepEqual(orders.map((order) => order.status), ["interrupted", "interrupted", "interrupted", "interrupted"])
  assert.deepEqual([border.workers, border.soldiers, homeA.soldiers, beside.workers], [30, 30, 30, 30])
  assert.deepEqual([world.regions[a.hero!.regionId]!.ownerId, a.hero!.wounds], [a.id, 0])
  assert.equal(b.hero, null, "a hero lost in the surrender does not come back with freedom")
})

test("only the victor of the moment is revolted against: the count goes when the vassalage does", () => {
  const { world, a, b, g } = subdued()
  revolt(world, b, a)
  // Alpha surrenders to Gamma, and Beta with it.
  makeVassal(world, g, a)
  assert.deepEqual([b.vassalOf, b.revolt], [g.id, undefined])
  assert.match((declare(world, b, a, "war") as { message: string }).message, /but war on Gamma Realm/)
  revolt(world, b, g)
  assert.equal(b.revolt, 1)
  // Gamma falls: Beta is free by that, and owes nothing to the count.
  for (const region of world.regions) if (region.ownerId === g.id) region.ownerId = null
  releaseVassalsOfFallen(world)
  assert.deepEqual([b.vassalOf, b.revolt], [undefined, undefined])
})

test("a declaration under way is called off by surrender, and never counts as revolt", () => {
  const { world, a, b, g } = realm()
  const order = declare(world, b, g, "war")
  assert.ok(order.ok)
  makeVassal(world, a, b)
  assert.equal(order.order.status, "interrupted")
  makeVassal(world, g, a)
  runTicks(world, DECLARE_TICKS)
  assert.equal(b.revolt, undefined)
})

test("a freed nation may be made a vassal again, and starts from nothing", () => {
  const { world, a, b } = subdued()
  revolt(world, b, a)
  revolt(world, b, a)
  assert.ok(surrender(world, b, a).ok)
  assert.deepEqual([b.vassalOf, b.revolt], [a.id, undefined])
})

test("a save keeps the count, and drops one with no vassalage behind it", () => {
  const { world, a, b } = subdued()
  revolt(world, b, a)
  const load = () => normalizeWorld(JSON.parse(JSON.stringify(world)) as World).nations.find((item) => item.id === b.id)!
  assert.equal(load().revolt, 1)
  delete b.vassalOf
  assert.equal(load().revolt, undefined)
  b.vassalOf = "gone"
  assert.equal(load().revolt, undefined)
})

test("removing a player's nation deletes its hero, boats, orders, alliances and wars, and leaves its land unclaimed", () => {
  const { world, a, b, g, homeA, border, far } = realm()
  startWar(world, a, b)
  b.alliances.push({ nationId: g.id, endsTick: 500 })
  g.alliances.push({ nationId: b.id, endsTick: 500 })
  Object.assign(border, { workers: 30, soldiers: 20, farmers: 3 })
  assert.ok(acceptOrder(world, b.id, { type: "enlist", targetRegionId: border.id, workers: 10 }).ok)
  world.boats.push({ id: world.nextBoatId++, nationId: b.id, regionId: far.id, workers: 4, soldiers: 0, farmers: 0, resources: { food: 0, timber: 0, ore: 0, stone: 0 }, training: 0, health: 80, morale: 60 })
  assert.ok(declare(world, a, b, "peace").ok)

  const result = removeNation(world, b.id)
  assert.ok(result.ok)
  assert.equal(world.nations.some((nation) => nation.id === b.id), false)
  assert.equal(world.regions.some((region) => region.ownerId === b.id), false)
  assert.equal(border.ownerId, null)
  assert.equal(far.ownerId, null)
  assert.equal(border.workers, 30, "those who were on a job there stay with the land")
  assert.deepEqual([border.soldiers, border.farmers], [20, 3])
  assert.equal(world.boats.length, 0)
  assert.equal(world.orders.some((order) => order.nationId === b.id), false)
  assert.equal(world.orders.some((order) => order.status === "active" && order.allyNationId === b.id), false, "a declaration to it is called off")
  assert.equal(world.wars.length, 0)
  assert.deepEqual(g.alliances, [])
  assert.equal(homeA.ownerId, a.id, "nobody else loses anything")
  advanceTick(world)
  assert.ok(visibleLog(world, a.id).some((entry) => entry.text === "An admin removed Beta Realm from the game. Its lands are unclaimed."))

  const again = claimNation(world, "Beta Realm")
  assert.ok(again.ok)
  assert.notEqual(again.nation.id, b.id, "an id is never given out twice, so the new nation inherits nothing")
  assert.equal(new Set(world.nations.map((nation) => nation.color)).size, world.nations.length, "no two nations share a colour")
  assert.equal(visibleLog(world, again.nation.id).some((entry) => entry.audience === b.id), false)
})

test("only a player's nation can be removed, and not once the game has ended", () => {
  const { world, a, b } = realm()
  b.isBot = true
  assert.equal(removeNation(world, b.id).ok, false)
  assert.equal(removeNation(world, "nobody").ok, false)
  assert.ok(world.nations.includes(b))
  world.gameOver = { tick: world.tick, reason: "last-standing", winnerNationId: a.id }
  assert.equal(removeNation(world, a.id).ok, false)
})

test("removing a victor frees its vassals and ends what it had under way on their land, keeping their people", () => {
  const { world, a, b, border } = realm()
  startWar(world, a, b)
  Object.assign(border, { workers: 30, soldiers: 20 })
  makeVassal(world, a, b)
  assert.ok(acceptOrder(world, a.id, { type: "enlist", targetRegionId: border.id, workers: 10 }).ok)
  assert.equal(border.workers, 20)
  assert.ok(removeNation(world, a.id).ok)
  assert.equal(b.vassalOf, undefined)
  assert.equal(border.ownerId, b.id)
  assert.equal(border.workers, 30)
  assert.equal(world.wars.length, 0)
})

test("removing a vassal ends what its victor had under way on its land before the land is left unclaimed", () => {
  const { world, a, b, border } = realm()
  startWar(world, a, b)
  Object.assign(border, { workers: 30, soldiers: 20 })
  makeVassal(world, a, b)
  assert.ok(acceptOrder(world, a.id, { type: "enlist", targetRegionId: border.id, workers: 10 }).ok)
  assert.ok(removeNation(world, b.id).ok)
  assert.equal(border.ownerId, null)
  assert.equal(border.workers, 30)
  assert.equal(world.orders.some((order) => order.status === "active" && order.targetRegionId === border.id), false)
})
