import { withSummary } from "./describe.js"
import { orderText } from "./orderline.js"
import {
  ALLIANCE_COOLDOWN_TICKS,
  ALLIANCE_MAX_TICKS,
  ALLIANCE_MIN_TICKS,
  ALLIANCE_REQUEST_TTL_TICKS,
  BOT_ALLIANCE_TICKS,
  DEFENSE_CAP,
  HERO_TRAVEL_TRAINING,
  MINE_TICKS,
  POP_MAX_CAP,
  RECRUIT_TRAINING,
  TRADE_NO_TROOPS,
  TRADE_TICKS,
  TRADE_WEALTH_PER_UNIT,
  TRAINING_CAP,
  DECLARE_TICKS,
  WAR_MORALE_PENALTY,
  battleOutcome,
  developDurationTicks,
  enlistDurationTicks,
  FARMER_HARVEST_FOOD,
  harvestInterval,
  DEVELOP_FARMABILITY_WEAR,
  wornFarmability,
  settleDurationTicks,
  shortenedTicks,
  populationOf,
  mineYieldAmount,
  trainingAfterEnlist,
  workDurationTicks,
  EXTRACT_PRICE,
  extractYieldAmount,
  farmQuality,
  farmYieldAmount,
  movementCost,
  skillForRegions,
  slotLimit,
  travelDuration,
  unrestOn,
  weatherPacePercent,
} from "./formulas.js"
import {
  acceptAssemble,
  acceptFish,
  acceptLand,
  acceptSail,
  boatPeopleByRegion,
  boatPeopleOf,
  finishBoatOrderLost,
  resolveAssemble,
  resolveFish,
  resolveLand,
  resolveSail,
} from "./boats.js"
import { findRegion, nationById, pushLog, regionById } from "./map.js"
import { ARMORED_DEFENSE, SIEGE_WEAPONS_DEFENSE, battlePowers, enterRegion, hasAbility, heroOnDuty, heroStandingIn, infiltrationCost, offerAbility } from "./abilities.js"
import { displaceHero, idleHero, loseHero, recallHeroes, returnHero, riskWound, settleHero } from "./hero.js"
import { acceptQuell, finishQuellLost, resolveQuell } from "./quell.js"
import { isResource } from "./types.js"
import { REVOLT_DECLARATIONS, controls, isRevolting, isVassal, medianMorale, overlordOf, sovereignId, vassalIdSet, vassalRefusal, vassalsOf } from "./vassal.js"
import type { BattleCalc } from "./formulas.js"
import type { AllianceRequest, DevelopFocus, GameOrder, Hero, Material, Nation, OrderDraft, OrderType, Outcome, Region, RequestKind, World } from "./types.js"

export type AcceptResult =
  | { ok: true; order: GameOrder; message: string }
  | { ok: false; message: string }

const FOCUS: DevelopFocus[] = ["farm", "timber", "ore", "stone"]

/** Orders that put a region's own workers to a job in that region. */
const WORK_ORDERS: ReadonlySet<OrderType> = new Set<OrderType>(["develop", "enlist", "settle", "mine", "train", "expand", "bolster"])

export function isWorkOrder(type: OrderType): boolean {
  return WORK_ORDERS.has(type)
}

type ImproveKind = "train" | "expand" | "bolster"

interface ImproveSpec {
  material: Material
  stat: "training" | "popMax" | "defense"
  cap: number
  label: string
  noun: string
}

/** Each spends one material one-for-one on one region stat. */
const IMPROVE: Record<ImproveKind, ImproveSpec> = {
  train: { material: "ore", stat: "training", cap: TRAINING_CAP, label: "Train", noun: "training" },
  expand: { material: "timber", stat: "popMax", cap: POP_MAX_CAP, label: "Expand", noun: "population max" },
  bolster: { material: "stone", stat: "defense", cap: DEFENSE_CAP, label: "Bolster", noun: "defense" },
}

export function slotsUsed(world: World, nationId: string): number {
  return world.orders.filter((order) => order.nationId === nationId && order.status === "active").length
}

export function nationSize(world: World, nationId: string): { regions: number; population: number } {
  let regions = 0
  let population = 0
  for (const region of world.regions) {
    if (region.ownerId !== nationId) continue
    regions += 1
    population += populationOf(region)
  }
  for (const order of world.orders) {
    if (order.nationId === nationId && order.status === "active") {
      population += order.lockedWorkers + order.lockedSoldiers
    }
  }
  for (const boat of world.boats) if (boat.nationId === nationId) population += boatPeopleOf(boat)
  return { regions, population }
}

/**
 * People who count towards a region's population without standing in it right now: workers away on a job
 * there, people travelling towards it, people travelling out of it (they come home if their route is cut), and people
 * aboard a boat that set out from it.
 * Births and arrivals both leave this room free, so a returning group can never overfill a region.
 */
export function reservedHeadcount(world: World, exceptBoatId?: number): Map<number, number> {
  const reserved = new Map<number, number>()
  const add = (regionId: number | null, count: number) => {
    if (regionId != null && count > 0) reserved.set(regionId, (reserved.get(regionId) ?? 0) + count)
  }
  for (const order of world.orders) {
    if (order.status !== "active") continue
    if (isWorkOrder(order.type)) add(order.targetRegionId, order.lockedWorkers)
    else if (order.type === "quell" && order.boatId == null) add(order.targetRegionId, order.lockedSoldiers)
    else if (order.type === "move") {
      const travelling = order.lockedWorkers + order.lockedSoldiers
      add(order.targetRegionId, travelling)
      add(order.fromRegionId, travelling)
    } else if (order.type === "trade" && (order.unit === "workers" || order.unit === "soldiers")) {
      // Bought people are on their way: keep their room free.
      add(order.targetRegionId, order.amount ?? 0)
    }
  }
  // People afloat still count towards the regions they set out from, until they land somewhere else.
  for (const boat of world.boats) {
    if (boat.id === exceptBoatId) continue
    for (const [regionId, people] of boatPeopleByRegion(world, boat)) add(regionId, people)
  }
  return reserved
}

/**
 * Workers away on a job at each region (develop, mine, enlist and the like). They live there, so the map still counts
 * them towards the region's village even though they are off the region's own worker count.
 */
export function workersOnJobs(world: World): Map<number, number> {
  const away = new Map<number, number>()
  for (const order of world.orders) {
    if (order.status !== "active" || !isWorkOrder(order.type) || order.targetRegionId == null || order.lockedWorkers <= 0) continue
    away.set(order.targetRegionId, (away.get(order.targetRegionId) ?? 0) + order.lockedWorkers)
  }
  return away
}

/** Skill follows the most regions a nation has ever held, so losing land never lowers it. */
export function refreshSkill(world: World, nation: Nation): void {
  nation.max_regions = Math.max(nation.max_regions ?? 0, nationSize(world, nation.id).regions)
  nation.skill = skillForRegions(nation.max_regions)
}

export function acceptOrder(world: World, nationId: string, draft: OrderDraft): AcceptResult {
  if (world.gameOver) return { ok: false, message: "The game has ended." }
  const nation = nationById(world, nationId)
  if (!nation) return { ok: false, message: "Unknown nation." }
  // A vassal serves its victor: it cannot raise troops or attack. What it may declare is up to dealingBlockReason.
  const barred = draft.type === "enlist" ? "enlist soldiers" : draft.type === "attack" ? "attack regions" : null
  if (barred) {
    const refusal = vassalRefusal(world, nation, barred)
    if (refusal) return { ok: false, message: refusal }
  }
  if (draft.hero && draft.type !== "move" && draft.type !== "attack" && draft.type !== "assemble") return { ok: false, message: "A hero can only move, attack and board a boat." }
  refreshSkill(world, nation)
  const limit = slotLimit(nation.skill)
  const used = slotsUsed(world, nationId)
  if (used >= limit) {
    return { ok: false, message: `No free action slot. ${used}/${limit} are already in progress. Skill ${nation.skill} allows ${limit}.` }
  }

  if (draft.type === "develop") return acceptDevelop(world, nation, draft, used, limit)
  if (draft.type === "move") return acceptMove(world, nation, draft, used, limit)
  if (draft.type === "attack") return acceptAttack(world, nation, draft, used, limit)
  if (draft.type === "enlist") return acceptEnlist(world, nation, draft, used, limit)
  if (draft.type === "settle") return acceptSettle(world, nation, draft, used, limit)
  if (draft.type === "trade") return acceptTrade(world, nation, draft, used, limit)
  if (draft.type === "mine") return acceptMine(world, nation, draft, used, limit)
  if (draft.type === "assemble") return acceptAssemble(world, nation, draft, used, limit)
  if (draft.type === "fish") return acceptFish(world, nation, draft, used, limit)
  if (draft.type === "sail") return acceptSail(world, nation, draft, used, limit)
  if (draft.type === "land") return acceptLand(world, nation, draft, used, limit)
  if (draft.type === "quell") return acceptQuell(world, nation, draft, used, limit)
  if (draft.type === "train" || draft.type === "expand" || draft.type === "bolster") {
    return acceptImprove(world, nation, draft, used, limit, draft.type)
  }
  if (draft.type === "declare") return acceptDeclare(world, nation, draft, used, limit)
  return { ok: false, message: "Unknown order." }
}

function acceptDevelop(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const focus = draft.focus
  if (!focus || !FOCUS.includes(focus)) return { ok: false, message: "Develop requires a focus: farm, timber, ore, or stone." }
  const workers = whole(draft.workers)
  if (workers == null || workers < 1) return { ok: false, message: "Develop requires at least 1 worker." }
  const region = findRegion(world, draft.targetRegionId)
  if (!region) return { ok: false, message: "Unknown region." }
  if (!controls(world, nation.id, region)) return { ok: false, message: `${region.name} is not yours.` }
  if (region.workers < workers) {
    return { ok: false, message: `${region.name} has ${region.workers} idle workers, not ${workers}.` }
  }
  if (focus !== "farm" && region.resources[focus] <= 0) {
    return { ok: false, message: `${region.name} has no ${focus} left to extract.` }
  }
  const quality = focus === "farm" ? farmQuality(region.farmability, region.temperature) : Math.max(1, Math.round(region.resources[focus]))
  const usual = developDurationTicks(workers, quality)
  const duration = hasAbility(heroOnDuty(world, region), "industrial-technology") ? shortenedTicks(usual, 1, 2) : usual
  region.workers -= workers
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "develop",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus,
    unit: "workers",
    lockedWorkers: workers,
    lockedSoldiers: 0,
    training: region.training,
    health: region.health,
    morale: region.morale,
    duration,
  })
  const message = `Order accepted. Develop ${focus} at ${region.name} (region ${region.id}) with ${workers} workers. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

/** "10 soldiers", "10 soldiers and your hero" or "your hero". */
function party(soldiers: number, hero: boolean): string {
  if (!hero) return `${soldiers} soldiers`
  return soldiers > 0 ? `${soldiers} soldiers and your hero` : "your hero"
}

/** The hero an order asks for, if it can set out now from where the order says. */
function heroSettingOut(world: World, nation: Nation, fromRegionId: number | undefined): { ok: true; hero: Hero } | { ok: false; message: string } {
  const idle = idleHero(world, nation)
  if (!idle.ok) return idle
  if (fromRegionId === undefined || fromRegionId === idle.hero.regionId) return idle
  return { ok: false, message: `Your hero is in ${regionById(world, idle.hero.regionId).name}, not ${findRegion(world, fromRegionId)?.name ?? "there"}.` }
}

/** The share of the usual time a hero's march takes: a scout halves a move, and cavalry and archers each take a quarter off an attack. */
function marchShare(hero: Hero, type: "move" | "attack"): { num: number; den: number } {
  if (type === "move") return { num: 1, den: hasAbility(hero, "scout") ? 2 : 1 }
  const quick = Number(hasAbility(hero, "cavalry")) + Number(hasAbility(hero, "archer"))
  return { num: 3 ** quick, den: 4 ** quick }
}

/** The hero goes on its own, with no soldiers. */
function acceptHeroMove(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const leaving = heroSettingOut(world, nation, draft.fromRegionId)
  if (!leaving.ok) return leaving
  const from = regionById(world, leaving.hero.regionId)
  const to = findRegion(world, draft.targetRegionId)
  if (!to) return { ok: false, message: "Unknown region." }
  if (to.id === from.id) return { ok: false, message: `Your hero is already in ${to.name}.` }
  if (!controls(world, nation.id, to)) return { ok: false, message: `A hero only moves between regions of yours, and ${to.name} is not one. Use attack to enter foreign land.` }
  const cost = movementCost(world.regions, from.id, to.id, nation.id, false, alliesOf(world, nation), vassalIdSet(world, nation.id))
  if (cost == null) return { ok: false, message: `No route from ${from.name} to ${to.name} through your land and your allies' land.` }
  const duration = travelDuration(cost, HERO_TRAVEL_TRAINING, harshest(from.condition, to.condition), "soldiers", marchShare(leaving.hero, "move"))
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "move",
    targetRegionId: to.id,
    fromRegionId: from.id,
    allyNationId: null,
    focus: null,
    unit: null,
    lockedWorkers: 0,
    lockedSoldiers: 0,
    hero: true,
    training: from.training,
    health: from.health,
    morale: from.morale,
    duration,
  })
  leaving.hero.orderId = order.id
  const message = `Order accepted. Move your hero from ${from.name} (region ${from.id}) to ${to.name} (region ${to.id}). Path cost ${cost}. Weather pace ${weatherPacePercent(harshest(from.condition, to.condition))}%. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function acceptMove(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  if (draft.hero && draft.unit === undefined) return acceptHeroMove(world, nation, draft, used, limit)
  const unit = draft.unit
  const carrying = isResource(unit)
  if (draft.hero && unit !== "soldiers") return { ok: false, message: "A hero travels alone or with soldiers." }
  if (unit !== "workers" && unit !== "soldiers" && !carrying) {
    return { ok: false, message: "Move requires workers, soldiers, food, timber, ore or stone." }
  }
  const count = whole(carrying ? draft.amount : unit === "workers" ? draft.workers : draft.soldiers)
  if (count == null || count < 1) return { ok: false, message: "Move requires a count of at least 1." }
  const leaving = draft.hero ? heroSettingOut(world, nation, draft.fromRegionId) : undefined
  if (leaving && !leaving.ok) return leaving
  const fromId = draft.fromRegionId ?? leaving?.hero.regionId
  if (fromId == null) return { ok: false, message: "Move requires an origin region." }
  const from = findRegion(world, fromId)
  const to = findRegion(world, draft.targetRegionId)
  if (!from || !to) return { ok: false, message: "Unknown region." }
  const allies = alliesOf(world, nation)
  const toAllied = to.ownerId !== null && !controls(world, nation.id, to) && allies.has(to.ownerId)
  if (!controls(world, nation.id, from) || (!controls(world, nation.id, to) && !toAllied)) {
    return { ok: false, message: "Move only travels between regions you own, or from yours to an ally's. Use attack to enter foreign land." }
  }
  if (leaving && toAllied) return { ok: false, message: `Your hero cannot be sent to ${to.name}: it is an ally's, not yours. Send the soldiers alone.` }
  const available = carrying ? from.resources[unit] : unit === "workers" ? from.workers : from.soldiers
  if (available < count) {
    return { ok: false, message: carrying ? `${from.name} has ${available} ${unit}, not ${count}.` : `${from.name} has ${available} idle ${unit}, not ${count}.` }
  }
  const cost = movementCost(world.regions, from.id, to.id, nation.id, false, allies, vassalIdSet(world, nation.id))
  if (cost == null) return { ok: false, message: `No route from ${from.name} to ${to.name} through your land and your allies' land.` }
  const room = to.popMax - (populationOf(to) + (reservedHeadcount(world).get(to.id) ?? 0))
  if (!carrying && count > room) {
    return {
      ok: false,
      message: room > 0 ? `${to.name} has room for only ${room} more people (population max ${to.popMax}).` : `${to.name} is full (population max ${to.popMax}).`,
    }
  }
  // Carried goods travel at a worker's pace.
  const alone = travelDuration(cost, from.training, harshest(from.condition, to.condition), carrying ? "workers" : unit)
  // A group goes at the pace of its slowest, unless a scout leads it: then all go at the hero's pace.
  const led = leaving ? travelDuration(cost, HERO_TRAVEL_TRAINING, harshest(from.condition, to.condition), "soldiers", marchShare(leaving.hero, "move")) : 0
  const duration = leaving && hasAbility(leaving.hero, "scout") ? led : Math.max(alone, led)
  if (carrying) from.resources[unit] -= count
  else if (unit === "workers") from.workers -= count
  else from.soldiers -= count
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "move",
    targetRegionId: to.id,
    fromRegionId: from.id,
    allyNationId: null,
    focus: null,
    unit,
    lockedWorkers: unit === "workers" ? count : 0,
    lockedSoldiers: unit === "soldiers" ? count : 0,
    ...(carrying ? { amount: count } : {}),
    ...(leaving ? { hero: true } : {}),
    training: from.training,
    health: from.health,
    morale: from.morale,
    duration,
  })
  if (leaving) leaving.hero.orderId = order.id
  const message = `Order accepted. Move ${leaving ? party(count, true) : `${count} ${unit}`} from ${from.name} (region ${from.id}) to ${to.name} (region ${to.id}). Path cost ${cost}. Weather pace ${weatherPacePercent(harshest(from.condition, to.condition))}%. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function acceptAttack(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  // With a hero, an attack needs no soldiers.
  const soldiers = whole(draft.hero ? draft.soldiers ?? 0 : draft.soldiers)
  if (soldiers == null || soldiers < (draft.hero ? 0 : 1)) return { ok: false, message: "Attack requires at least 1 soldier." }
  const target = findRegion(world, draft.targetRegionId)
  if (!target) return { ok: false, message: "Unknown region." }
  if (controls(world, nation.id, target)) return { ok: false, message: `${target.name} is already yours.` }
  // Unclaimed land may be taken at any time; another nation's land only in a war declared on it.
  const notAtWar = warRequiredReason(world, nation.id, target)
  if (notAtWar) return { ok: false, message: notAtWar }
  // A hero sets out from where it stands, and any soldiers with it do too.
  const leaving = draft.hero ? heroSettingOut(world, nation, draft.fromRegionId) : undefined
  if (leaving && !leaving.ok) return leaving
  const fromId = leaving?.hero.regionId ?? draft.fromRegionId ?? chooseFromRegion(world, nation.id, target.id, soldiers)
  if (fromId == null) {
    return { ok: false, message: `No owned region has ${soldiers} soldiers and a route into ${target.name}.` }
  }
  const from = findRegion(world, fromId)
  if (!from || !controls(world, nation.id, from)) return { ok: false, message: "The attack must start from a region you own." }
  if (from.soldiers < soldiers) return { ok: false, message: `${from.name} has ${from.soldiers} idle soldiers, not ${soldiers}.` }
  const byLand = movementCost(world.regions, from.id, target.id, nation.id, true, undefined, vassalIdSet(world, nation.id))
  // An infiltrator slips through where no army can go.
  const slipped = byLand == null && leaving && hasAbility(leaving.hero, "infiltrator") ? infiltrationCost(world, from, target) : null
  const cost = byLand ?? slipped
  if (cost == null) return { ok: false, message: `No route from ${from.name} to ${target.name} through your land.` }
  if (slipped !== null && soldiers > 0) return { ok: false, message: `Only your hero can reach ${target.name}: soldiers cannot follow it past land that is not yours. Attack with the hero alone.` }
  const share = leaving ? marchShare(leaving.hero, "attack") : undefined
  const march = (training: number): number => travelDuration(cost, training, harshest(from.condition, target.condition), "soldiers", share)
  // A group goes at the pace of its slowest.
  const duration = Math.max(soldiers > 0 ? march(from.training) : 0, leaving ? march(HERO_TRAVEL_TRAINING) : 0)
  from.soldiers -= soldiers
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "attack",
    targetRegionId: target.id,
    fromRegionId: from.id,
    allyNationId: null,
    focus: null,
    unit: "soldiers",
    lockedWorkers: 0,
    lockedSoldiers: soldiers,
    ...(leaving ? { hero: true } : {}),
    training: from.training,
    health: from.health,
    morale: from.morale,
    duration,
  })
  if (leaving) leaving.hero.orderId = order.id
  const message = `Order accepted. Attack ${target.name} (region ${target.id}) from ${from.name} (region ${from.id}) with ${party(soldiers, !!leaving)}. Path cost ${cost}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

/**
 * Declare war, peace or an alliance towards another nation. Like alliance talks always were, it takes DECLARE_TICKS.
 * War needs no answer; peace and alliance are proposals the other side accepts or declines (a bot always accepts).
 */
function acceptDeclare(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const stance = draft.stance
  if (stance !== "war" && stance !== "peace" && stance !== "alliance" && stance !== "surrender") return { ok: false, message: "Declare war, peace, alliance or surrender." }
  const towards = stance === "war" ? "on" : stance === "surrender" ? "to" : "with"
  if (!draft.allyNationId) return { ok: false, message: `Say which nation to declare ${stance} ${towards}.` }
  const other = nationById(world, draft.allyNationId)
  if (!other) return { ok: false, message: "Unknown nation." }
  if (other.id === nation.id) return { ok: false, message: `You cannot declare ${stance} ${towards} yourself.` }
  if (!world.regions.some((region) => region.ownerId === other.id)) return { ok: false, message: `${other.name} has been wiped out.` }
  const dealing = dealingBlockReason(world, nation, other, stance)
  if (dealing) return { ok: false, message: dealing }
  const already = world.orders.some((order) => order.status === "active" && order.type === "declare" && order.nationId === nation.id && order.allyNationId === other.id && order.stance === stance)
  if (already) return { ok: false, message: `You are already declaring ${stance} ${stance === "war" ? "on" : "with"} ${other.name}.` }

  let length: number | undefined
  if (stance === "war") {
    if (atWar(world, nation.id, other.id)) return { ok: false, message: `You are already at war with ${other.name}.` }
    const wait = warCooldownReason(world, nation.id, other.id)
    if (wait) return { ok: false, message: wait }
  } else if (stance === "peace") {
    const blocked = peaceBlockReason(world, nation.id, other.id)
    if (blocked) return { ok: false, message: blocked }
  } else if (stance === "surrender") {
    const blocked = surrenderBlockReason(world, nation.id, other.id)
    if (blocked) return { ok: false, message: blocked }
  } else {
    const blocked = allianceBlockReason(world, nation.id, other.id)
    if (blocked) return { ok: false, message: blocked }
    const ticks = whole(draft.ticks)
    if (ticks == null || ticks < ALLIANCE_MIN_TICKS || ticks > ALLIANCE_MAX_TICKS) {
      return { ok: false, message: `Say how long the alliance lasts: a whole number of ticks from ${ALLIANCE_MIN_TICKS} to ${ALLIANCE_MAX_TICKS}.` }
    }
    length = ticks
  }
  const duration = DECLARE_TICKS
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "declare",
    stance,
    targetRegionId: -1,
    fromRegionId: null,
    allyNationId: other.id,
    focus: null,
    unit: null,
    lockedWorkers: 0,
    lockedSoldiers: 0,
    training: 0,
    health: 0,
    morale: 0,
    duration,
    ...(length !== undefined ? { amount: length } : {}),
  })
  const revolt = (nation.revolt ?? 0) + 1
  const what =
    nation.vassalOf === other.id
      ? `Declaring war on ${other.name}, your victor, for the ${revolt >= REVOLT_DECLARATIONS ? "last time: once it is declared you are free, and at war with them" : `first of ${REVOLT_DECLARATIONS} times. You stay their vassal until the last, and if you accept a peace offer from them before then the count starts over`}`
      : stance === "war"
      ? `Declaring war on ${other.name}${areAllied(nation, other) ? `. You are allied, so when it is declared the alliance ends and every region of yours loses ${WAR_MORALE_PENALTY} morale` : ""}`
      : stance === "peace"
        ? `Offering peace to ${other.name}`
        : stance === "surrender"
          ? `Offering to surrender to ${other.name}. If they accept, you become their vassal and half your wealth goes to them`
          : `Alliance talks with ${other.name} for an alliance of ${length} ticks`
  const message = `Order accepted. ${what}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function ownRegion(world: World, nation: Nation, regionId: number): { ok: true; region: Region } | { ok: false; message: string } {
  const region = findRegion(world, regionId)
  if (!region) return { ok: false, message: "Unknown region." }
  if (!controls(world, nation.id, region)) return { ok: false, message: `${region.name} is not yours.` }
  return { ok: true, region }
}

function acceptEnlist(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const count = whole(draft.workers)
  if (count == null || count < 1) return { ok: false, message: "Enlist requires at least 1 worker." }
  const found = ownRegion(world, nation, draft.targetRegionId)
  if (!found.ok) return found
  const region = found.region
  if (region.workers < count) {
    return { ok: false, message: `${region.name} has ${region.workers} idle workers, not ${count}.` }
  }
  const duration = enlistDurationTicks(count)
  region.workers -= count
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "enlist",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: null,
    unit: "workers",
    lockedWorkers: count,
    lockedSoldiers: 0,
    training: region.training,
    health: region.health,
    morale: region.morale,
    duration,
  })
  const message = `Order accepted. Enlist ${count} workers as soldiers at ${region.name} (region ${region.id}). Recruits start at training ${RECRUIT_TRAINING}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function acceptSettle(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const count = whole(draft.workers)
  if (count == null || count < 1) return { ok: false, message: "Settle requires at least 1 worker." }
  const found = ownRegion(world, nation, draft.targetRegionId)
  if (!found.ok) return found
  const region = found.region
  if (region.workers < count) {
    return { ok: false, message: `${region.name} has ${region.workers} idle workers, not ${count}.` }
  }
  const duration = settleDurationTicks(count)
  region.workers -= count
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "settle",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: null,
    unit: "workers",
    lockedWorkers: count,
    lockedSoldiers: 0,
    training: region.training,
    health: region.health,
    morale: region.morale,
    duration,
  })
  const message = `Order accepted. Settle ${count} workers as farmers at ${region.name} (region ${region.id}). With ${region.farmers + count} farmers the region harvests ${FARMER_HARVEST_FOOD} food every ${harvestInterval(region.farmers + count)} ticks. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function acceptTrade(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const unit = draft.unit
  // Soldiers (and farmers) are never for sale: wealth would then decide battles. Workers are the only people it buys.
  if ((unit as string) === "soldiers" || (unit as string) === "farmers") return { ok: false, message: TRADE_NO_TROOPS }
  const people = unit === "workers"
  if (!people && !isResource(unit)) {
    return { ok: false, message: "Trade requires something to buy: workers, food, timber, ore or stone." }
  }
  const wealth = draft.wealth
  if (wealth == null || !Number.isFinite(wealth)) return { ok: false, message: "Trade requires an amount of wealth to spend." }
  if (!Number.isInteger(wealth) || wealth % TRADE_WEALTH_PER_UNIT !== 0) {
    return { ok: false, message: `Trade wealth must be a multiple of ${TRADE_WEALTH_PER_UNIT}, because ${TRADE_WEALTH_PER_UNIT} wealth buys 1 unit. ${wealth} is not.` }
  }
  if (wealth < TRADE_WEALTH_PER_UNIT) return { ok: false, message: `Trade requires at least ${TRADE_WEALTH_PER_UNIT} wealth.` }
  if (nation.wealth < wealth) return { ok: false, message: `You have ${nation.wealth} wealth, not ${wealth}.` }

  // Goods go to the region named, or else to the nation's first region.
  const regionId = draft.targetRegionId >= 0 ? draft.targetRegionId : world.regions.find((region) => region.ownerId === nation.id)?.id
  if (regionId == null) return { ok: false, message: "You hold no region to receive the goods." }
  const found = ownRegion(world, nation, regionId)
  if (!found.ok) return found
  const region = found.region

  const units = wealth / TRADE_WEALTH_PER_UNIT
  if (people) {
    const room = region.popMax - (populationOf(region) + (reservedHeadcount(world).get(region.id) ?? 0))
    if (units > room) {
      return {
        ok: false,
        message:
          room > 0
            ? `${region.name} has room for only ${room} more people (population max ${region.popMax}), so at most ${room * TRADE_WEALTH_PER_UNIT} wealth.`
            : `${region.name} is full (population max ${region.popMax}).`,
      }
    }
  }
  nation.wealth -= wealth
  nation.spent = (nation.spent ?? 0) + wealth
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "trade",
    targetRegionId: region.id,
    fromRegionId: null,
    allyNationId: null,
    focus: null,
    unit,
    lockedWorkers: 0,
    lockedSoldiers: 0,
    training: 0,
    health: 0,
    morale: 0,
    duration: TRADE_TICKS,
    amount: units,
  })
  const message = `Order accepted. Trade ${wealth} wealth for ${units} ${unit} delivered to ${region.name} (region ${region.id}). Wealth now ${nation.wealth}. Duration ${TRADE_TICKS} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function acceptMine(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const material = draft.focus
  if (material !== "timber" && material !== "ore" && material !== "stone") {
    return { ok: false, message: "Mine requires a resource: timber, ore, or stone." }
  }
  const workers = whole(draft.workers)
  if (workers == null || workers < 1) return { ok: false, message: "Mine requires at least 1 worker." }
  const found = ownRegion(world, nation, draft.targetRegionId)
  if (!found.ok) return found
  const region = found.region
  if (region.workers < workers) {
    return { ok: false, message: `${region.name} has ${region.workers} idle workers, not ${workers}.` }
  }
  const duration = MINE_TICKS
  region.workers -= workers
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "mine",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: material,
    unit: "workers",
    lockedWorkers: workers,
    lockedSoldiers: 0,
    training: region.training,
    health: region.health,
    morale: region.morale,
    duration,
  })
  const expected = mineYieldAmount(workers, region.terrain, material, 0)
  const message = `Order accepted. Mine ${material} at ${region.name} (region ${region.id}) with ${workers} workers. Yield up to ${expected} ${material} on ${region.terrain}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

/** Material already committed to the same improvement in this region by orders still in progress. */
function pendingAmount(world: World, regionId: number, type: OrderType): number {
  let total = 0
  for (const order of world.orders) {
    if (order.status === "active" && order.type === type && order.targetRegionId === regionId) total += order.amount ?? 0
  }
  return total
}

function acceptImprove(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number, kind: ImproveKind): AcceptResult {
  const spec = IMPROVE[kind]
  const amount = whole(draft.amount)
  if (amount == null || amount < 1) return { ok: false, message: `${spec.label} requires at least 1 ${spec.material}.` }
  const workers = whole(draft.workers)
  if (workers == null || workers < 1) return { ok: false, message: `${spec.label} requires at least 1 worker.` }
  const found = ownRegion(world, nation, draft.targetRegionId)
  if (!found.ok) return found
  const region = found.region
  if (region.workers < workers) {
    return { ok: false, message: `${region.name} has ${region.workers} idle workers, not ${workers}.` }
  }
  if (kind === "train" && region.soldiers < 1) return { ok: false, message: `${region.name} has no soldiers to train.` }
  const stock = region.resources[spec.material]
  if (stock < amount) return { ok: false, message: `${region.name} has ${stock} ${spec.material}, not ${amount}.` }
  const current = region[spec.stat]
  const pending = pendingAmount(world, region.id, kind)
  const room = spec.cap - current - pending
  if (room <= 0) {
    return { ok: false, message: `${region.name}'s ${spec.noun} is already at its maximum of ${spec.cap}${pending ? " once current orders finish" : ""}.` }
  }
  if (amount > room) {
    return { ok: false, message: `${region.name}'s ${spec.noun} can rise by only ${room} more (maximum ${spec.cap}). Use at most ${room} ${spec.material}.` }
  }
  // A builder or drill sergeant standing here has it done in a quarter of the time.
  const quick = (kind === "expand" && hasAbility(heroOnDuty(world, region), "builder")) || (kind === "train" && hasAbility(heroOnDuty(world, region), "drill-sergeant"))
  const usual = workDurationTicks(amount, workers)
  const duration = quick ? shortenedTicks(usual, 1, 4) : usual
  region.workers -= workers
  region.resources[spec.material] -= amount
  const order = pushOrder(world, {
    nationId: nation.id,
    type: kind,
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: spec.material,
    unit: "workers",
    lockedWorkers: workers,
    lockedSoldiers: 0,
    training: region.training,
    health: region.health,
    morale: region.morale,
    duration,
    amount,
  })
  const from = current + pending
  const message = `Order accepted. ${spec.label} ${region.name} (region ${region.id}) with ${amount} ${spec.material} and ${workers} workers. ${capitalize(spec.noun)} ${from} to ${from + amount}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * Where an attack with no stated starting region sets out from: of the nation's regions that have at least the soldiers
 * needed standing idle and a route to the target, the closest to it, meaning the lowest path cost (the cost that
 * decides how long the march takes). A tie goes to the region with more soldiers, then to the lower region number.
 */
export function chooseFromRegion(world: World, nationId: string, targetId: number, soldiersNeeded: number): number | null {
  let best: { id: number; soldiers: number; cost: number } | null = null
  for (const region of world.regions) {
    if (!controls(world, nationId, region) || region.soldiers < soldiersNeeded) continue
    const cost = movementCost(world.regions, region.id, targetId, nationId, true, undefined, vassalIdSet(world, nationId))
    if (cost == null) continue
    if (!best || cost < best.cost || (cost === best.cost && region.soldiers > best.soldiers) || (cost === best.cost && region.soldiers === best.soldiers && region.id < best.id)) {
      best = { id: region.id, soldiers: region.soldiers, cost }
    }
  }
  return best?.id ?? null
}

export function pushOrder(world: World, fields: Omit<GameOrder, "id" | "status" | "startedTick" | "resolvesAtTick">): GameOrder {
  const order: GameOrder = {
    ...fields,
    id: `o${world.nextId++}`,
    status: "active",
    startedTick: world.tick,
    resolvesAtTick: world.tick + fields.duration,
  }
  // What the nation card says about the order while it is in progress; the history keeps this line, because the workers
  // and soldiers it names are home again by the time the order is over.
  order.line = orderText(world, order)
  world.orders.push(order)
  return order
}

export function interruptBrokenOrders(world: World): Outcome[] {
  const outcomes: Outcome[] = []
  for (const order of world.orders) {
    if (order.status !== "active") continue
    // A nation that has become a vassal since it gave the order may no longer raise troops, attack or declare
    // (except war on its victor).
    const giver = nationById(world, order.nationId)
    const revolt = order.type === "declare" && order.stance === "war" && giver?.vassalOf === order.allyNationId
    if (giver && isVassal(giver) && !revolt && (order.type === "enlist" || order.type === "attack" || order.type === "declare")) {
      if (order.type === "enlist") outcomes.push(finishWorkInterrupt(world, order, 1))
      else if (order.type === "attack") {
        const target = findRegion(world, order.targetRegionId)
        outcomes.push(target ? finishAttackRedundant(world, order, target, "vassal") : finishAttackInterrupt(world, order))
      } else outcomes.push(failedDeclare(world, order, giver, order.allyNationId ? nationById(world, order.allyNationId) : undefined))
      continue
    }
    if (isWorkOrder(order.type)) {
      const region = findRegion(world, order.targetRegionId)
      if (!region || !controls(world, order.nationId, region)) {
        outcomes.push(finishWorkInterrupt(world, order, 0))
        continue
      }
      const riot = conflictIntensity(world, region.id, "riot")
      if (riot >= 60) outcomes.push(finishWorkInterrupt(world, order, 0.5))
      else if (order.lockedWorkers <= 0) outcomes.push(finishWorkInterrupt(world, order, 0))
    } else if (order.type === "quell" && order.boatId == null) {
      // The soldiers fight where they stand: if the region falls, or they are all killed, nobody comes home.
      const region = findRegion(world, order.targetRegionId)
      if (!region || !controls(world, order.nationId, region) || order.lockedSoldiers <= 0) outcomes.push(finishQuellLost(world, order))
    } else if (order.type === "trade") {
      const dest = findRegion(world, order.targetRegionId)
      if (!dest || !controls(world, order.nationId, dest)) outcomes.push(finishTradeInterrupt(world, order))
    } else if (order.type === "move") {
      const dest = findRegion(world, order.targetRegionId)
      if (!deliverable(world, order, dest)) outcomes.push(finishMoveInterrupt(world, order))
    } else if (order.type === "attack" && order.lockedSoldiers <= 0 && !order.hero) {
      outcomes.push(finishAttackInterrupt(world, order))
    } else if (order.type === "declare") {
      const other = order.allyNationId ? nationById(world, order.allyNationId) : undefined
      if (!other) outcomes.push(failedDeclare(world, order, undefined, undefined))
    } else if (order.boatId != null && !world.boats.some((boat) => boat.id === order.boatId)) {
      // The boat was sunk or abandoned: whatever its order held went down with it.
      outcomes.push(finishBoatOrderLost(world, order))
    }
  }
  return outcomes
}

export function resolveDueOrders(world: World): Outcome[] {
  const due = world.orders
    .filter((order) => order.status === "active" && order.resolvesAtTick <= world.tick)
    .sort((a, b) => priority(a.type) - priority(b.type) || compareOrderIds(a.id, b.id))
  const outcomes: Outcome[] = []
  for (const order of due) {
    if (order.status !== "active") continue
    if (order.type === "attack") outcomes.push(resolveAttack(world, order))
    else if (order.type === "move") outcomes.push(resolveMove(world, order))
    else if (order.type === "declare") outcomes.push(finishDeclare(world, order))
    else if (order.type === "enlist") outcomes.push(resolveEnlist(world, order))
    else if (order.type === "settle") outcomes.push(resolveSettle(world, order))
    else if (order.type === "trade") outcomes.push(resolveTrade(world, order))
    else if (order.type === "mine") outcomes.push(resolveMine(world, order))
    else if (order.type === "assemble") outcomes.push(resolveAssemble(world, order))
    else if (order.type === "fish") outcomes.push(resolveFish(world, order))
    else if (order.type === "sail") outcomes.push(resolveSail(world, order))
    else if (order.type === "land") outcomes.push(resolveLand(world, order))
    else if (order.type === "quell") outcomes.push(resolveQuell(world, order))
    else if (order.type === "train" || order.type === "expand" || order.type === "bolster") outcomes.push(resolveImprove(world, order, order.type))
    else outcomes.push(resolveDevelop(world, order))
  }
  world.orders = world.orders.filter((order) => order.status === "active" || world.tick - order.resolvesAtTick < 30)
  return outcomes
}

function resolveDevelop(world: World, order: GameOrder): Outcome {
  const region = regionById(world, order.targetRegionId)
  const nation = nationById(world, order.nationId)
  if (!nation || !controls(world, nation.id, region) || order.lockedWorkers <= 0) {
    return finishWorkInterrupt(world, order, controls(world, order.nationId, region) ? 0.5 : 0)
  }
  const workers = order.lockedWorkers
  const unrest = Math.max(conflictIntensity(world, region.id, "riot"), conflictIntensity(world, region.id, "bandits"))
  const focus = order.focus ?? "farm"
  let yieldAmount = 0
  let wealth = 0
  if (focus === "farm") {
    yieldAmount = farmYieldAmount(workers, region.farmability, region.temperature, unrestOn(unrest))
    region.resources.food += yieldAmount
    wealth = yieldAmount
    // Working the land wears it: 10% of the yield, in points of farmability.
    region.farmability = wornFarmability(region.farmability, yieldAmount * DEVELOP_FARMABILITY_WEAR)
  } else {
    const richness = region.resources[focus]
    yieldAmount = Math.min(richness, extractYieldAmount(workers, richness, unrestOn(unrest)))
    region.resources[focus] = Math.max(0, richness - Math.ceil(yieldAmount / 2))
    wealth = yieldAmount * EXTRACT_PRICE[focus]
  }
  const paid = creditRegionRevenue(world, region, nation, wealth)
  region.workers += workers
  order.lockedWorkers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "develop",
    success: true,
    interrupted: false,
    numbers: {
      regionId: region.id,
      workers,
      yield: yieldAmount,
      wealth: paid.toCommander,
      ...(paid.tribute > 0 && paid.lord?.id !== nation.id ? { tribute: paid.tribute } : {}),
      temperature: Math.round(region.temperature),
      farmabilityPct: Math.round(region.farmability * 100),
      unrest: unrestOn(unrest),
    },
    names: { target: region.name, focus, ...(paid.tribute > 0 && paid.lord && paid.lord.id !== nation.id ? { ally: paid.lord.name } : {}) },
  })
  record(world, outcome, order.nationId)
  return outcome
}

/**
 * Wealth that land earns is paid to its owner; if the owner is a vassal, half of it (rounded down) goes to its victor.
 * Returns what reached the nation that gave the order, and what went to the victor.
 */
export function creditRegionRevenue(world: World, region: Region, commander: Nation, wealth: number): { toCommander: number; tribute: number; lord: Nation | undefined } {
  const owner = (region.ownerId ? nationById(world, region.ownerId) : undefined) ?? commander
  const lord = overlordOf(world, owner)
  const tribute = lord ? Math.floor(wealth / 2) : 0
  owner.wealth += wealth - tribute
  if (lord) lord.wealth += tribute
  const toCommander = commander.id === owner.id ? wealth - tribute : lord && commander.id === lord.id ? tribute : 0
  return { toCommander, tribute, lord }
}

function resolveEnlist(world: World, order: GameOrder): Outcome {
  const region = findRegion(world, order.targetRegionId)
  if (!region || !controls(world, order.nationId, region) || order.lockedWorkers <= 0) {
    return finishWorkInterrupt(world, order, region && controls(world, order.nationId, region) ? 0.5 : 0)
  }
  const recruits = order.lockedWorkers
  region.training = trainingAfterEnlist(region.soldiers, region.training, recruits)
  region.soldiers += recruits
  order.lockedWorkers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "enlist",
    success: true,
    interrupted: false,
    numbers: { regionId: region.id, recruits, soldiers: region.soldiers, training: region.training },
    names: { target: region.name },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function resolveSettle(world: World, order: GameOrder): Outcome {
  const region = findRegion(world, order.targetRegionId)
  if (!region || !controls(world, order.nationId, region) || order.lockedWorkers <= 0) {
    return finishWorkInterrupt(world, order, region && controls(world, order.nationId, region) ? 0.5 : 0)
  }
  const settled = order.lockedWorkers
  region.farmers += settled
  order.lockedWorkers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "settle",
    success: true,
    interrupted: false,
    numbers: { regionId: region.id, settled, farmers: region.farmers },
    names: { target: region.name },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function resolveTrade(world: World, order: GameOrder): Outcome {
  const region = findRegion(world, order.targetRegionId)
  if (!region || !controls(world, order.nationId, region)) return finishTradeInterrupt(world, order)
  const nation = nationById(world, order.nationId)
  const unit = order.unit
  const bought = order.amount ?? 0
  // Settle first, so this order's own reservation no longer counts against the room it is about to fill.
  order.status = "resolved"
  let delivered = bought
  if (unit === "workers" || unit === "soldiers") {
    const room = region.popMax - (populationOf(region) + (reservedHeadcount(world).get(region.id) ?? 0))
    delivered = Math.max(0, Math.min(bought, room))
    if (unit === "workers") region.workers += delivered
    else {
      // Soldiers can no longer be bought; this is only for a purchase made before that changed, which still arrives.
      region.training = trainingAfterEnlist(region.soldiers, region.training, delivered)
      region.soldiers += delivered
    }
  } else if (isResource(unit)) {
    region.resources[unit] += bought
  }
  // Anything that could not be delivered is paid back.
  const refunded = (bought - delivered) * TRADE_WEALTH_PER_UNIT
  if (nation) nation.wealth += refunded
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "trade",
    success: true,
    interrupted: false,
    numbers: { regionId: region.id, units: delivered, wealth: delivered * TRADE_WEALTH_PER_UNIT, refunded },
    names: { target: region.name, focus: unit ?? "goods" },
  })
  record(world, outcome, order.nationId)
  return outcome
}

/** The region is gone before the goods arrive: the whole price comes back. */
function finishTradeInterrupt(world: World, order: GameOrder): Outcome {
  const region = findRegion(world, order.targetRegionId)
  const nation = nationById(world, order.nationId)
  const bought = order.amount ?? 0
  const refunded = bought * TRADE_WEALTH_PER_UNIT
  if (nation) nation.wealth += refunded
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "trade",
    success: false,
    interrupted: true,
    numbers: { regionId: order.targetRegionId, units: bought, refunded },
    names: { target: region?.name ?? `region ${order.targetRegionId}`, focus: order.unit ?? "goods" },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function resolveMine(world: World, order: GameOrder): Outcome {
  const region = findRegion(world, order.targetRegionId)
  if (!region || !controls(world, order.nationId, region) || order.lockedWorkers <= 0) {
    return finishWorkInterrupt(world, order, region && controls(world, order.nationId, region) ? 0.5 : 0)
  }
  const material: Material = order.focus === "timber" || order.focus === "stone" ? order.focus : "ore"
  const workers = order.lockedWorkers
  const unrest = unrestOn(Math.max(conflictIntensity(world, region.id, "riot"), conflictIntensity(world, region.id, "bandits")))
  const amount = mineYieldAmount(workers, region.terrain, material, unrest)
  region.resources[material] += amount
  region.workers += workers
  order.lockedWorkers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "mine",
    success: true,
    interrupted: false,
    numbers: { regionId: region.id, workers, yield: amount, total: region.resources[material], unrest },
    names: { target: region.name, focus: material },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function resolveImprove(world: World, order: GameOrder, kind: ImproveKind): Outcome {
  const region = findRegion(world, order.targetRegionId)
  if (!region || !controls(world, order.nationId, region) || order.lockedWorkers <= 0) {
    return finishWorkInterrupt(world, order, region && controls(world, order.nationId, region) ? 0.5 : 0)
  }
  const spec = IMPROVE[kind]
  const amount = order.amount ?? 0
  const before = region[spec.stat]
  const after = Math.min(spec.cap, before + amount)
  region[spec.stat] = after
  const workers = order.lockedWorkers
  region.workers += workers
  order.lockedWorkers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: kind,
    success: true,
    interrupted: false,
    numbers: { regionId: region.id, amount, before, after, workers },
    names: { target: region.name, focus: spec.material },
  })
  record(world, outcome, order.nationId)
  return outcome
}

/** Ends a work order early. Some or none of its workers come home; materials already spent are lost. */
function finishWorkInterrupt(world: World, order: GameOrder, returnFraction: number): Outcome {
  const region = findRegion(world, order.targetRegionId)
  const returned = Math.floor(order.lockedWorkers * returnFraction)
  const lost = order.lockedWorkers - returned
  if (region && controls(world, order.nationId, region)) region.workers += returned
  order.lockedWorkers = 0
  order.status = "interrupted"
  const numbers: Record<string, number> = { regionId: order.targetRegionId, returned, lost, workers: returned + lost }
  if (order.amount) numbers.amount = order.amount
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: order.type,
    success: false,
    interrupted: true,
    numbers,
    names: { target: region?.name ?? `region ${order.targetRegionId}`, focus: order.focus ?? "work" },
  })
  record(world, outcome, order.type === "develop" ? "public" : order.nationId)
  return outcome
}

/**
 * The ids of the nations friendly to this one right now: those allied with it and, since a vassal stands where its victor
 * stands, a victor, its vassals and the allies of either (with their vassals).
 */
export function alliesOf(world: World, nation: Nation): Set<string> {
  const ids = new Set<string>()
  const side = (head: Nation): void => {
    ids.add(head.id)
    for (const vassal of vassalsOf(world, head.id)) ids.add(vassal.id)
  }
  const head = nationById(world, sovereignId(world, nation.id)) ?? nation
  side(head)
  for (const other of world.nations) if (other.id !== head.id && !isVassal(other) && areAllied(head, other)) side(other)
  ids.delete(nation.id)
  return ids
}

/** Whether a move may still be delivered: the region is the sender's, or an ally's while the pact stands. */
function deliverable(world: World, order: GameOrder, dest: Region | undefined): boolean {
  if (!dest) return false
  if (controls(world, order.nationId, dest)) return true
  // Soldiers can be handed to an ally; a hero cannot.
  if (order.hero) return false
  const sender = nationById(world, order.nationId)
  return !!sender && dest.ownerId !== null && alliesOf(world, sender).has(dest.ownerId)
}

function resolveMove(world: World, order: GameOrder): Outcome {
  const dest = findRegion(world, order.targetRegionId)
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  if (!dest || !deliverable(world, order, dest)) return finishMoveInterrupt(world, order)
  const gift = !controls(world, order.nationId, dest)
  const count = isResource(order.unit) ? order.amount ?? 0 : order.lockedWorkers + order.lockedSoldiers
  if (isResource(order.unit)) dest.resources[order.unit] += count
  else addArrivals(dest, residentsOf(world, dest), { workers: order.lockedWorkers, soldiers: order.lockedSoldiers }, order)
  const hero = order.hero ? nationById(world, order.nationId)?.hero : undefined
  if (hero) settleHero(hero, dest)
  order.lockedWorkers = 0
  order.lockedSoldiers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "move",
    success: true,
    interrupted: false,
    numbers: {
      count,
      fromRegionId: order.fromRegionId ?? -1,
      regionId: dest.id,
      returned: count,
      lost: 0,
      ...(hero ? { hero: 1 } : {}),
    },
    names: { target: dest.name, from: from?.name ?? "origin", focus: order.unit ?? "people", ...(gift ? { ally: nationById(world, dest.ownerId ?? "")?.name ?? "an ally" } : {}) },
  })
  record(world, outcome, order.nationId)
  const mover = nationById(world, order.nationId)
  if (mover && hero) enterRegion(world, mover, hero, dest)
  if (gift && dest.ownerId) {
    // The ally is told what arrived on their land.
    pushLog(world, {
      tick: world.tick,
      audience: dest.ownerId,
      text: `${nationById(world, order.nationId)?.name ?? "An ally"} sent ${count} ${order.unit} to ${dest.name} (region ${dest.id}).`,
      numbers: { count, regionId: dest.id },
    })
  }
  return outcome
}

function finishMoveInterrupt(world: World, order: GameOrder): Outcome {
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  const dest = findRegion(world, order.targetRegionId)
  const count = isResource(order.unit) ? order.amount ?? 0 : order.lockedWorkers + order.lockedSoldiers
  let returned = 0
  // Soldiers led by a hero go wherever it goes back to, even when their starting region has fallen.
  const haven = returnHero(world, order)
  const home = haven ?? (from && controls(world, order.nationId, from) ? from : undefined)
  if (home) {
    returned = count
    if (isResource(order.unit)) home.resources[order.unit] += count
    else addArrivals(home, residentsOf(world, home), { workers: order.lockedWorkers, soldiers: order.lockedSoldiers }, order)
  }
  order.lockedWorkers = 0
  order.lockedSoldiers = 0
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "move",
    success: false,
    interrupted: true,
    numbers: {
      count,
      fromRegionId: order.fromRegionId ?? -1,
      regionId: order.targetRegionId,
      returned,
      lost: count - returned,
      ...(haven ? { hero: 1 } : {}),
    },
    names: { target: dest?.name ?? "destination", from: from?.name ?? "origin", focus: order.unit ?? "people", ...(haven ? { stop: haven.name } : {}) },
  })
  record(world, outcome, order.nationId)
  return outcome
}

export interface Assault {
  nationId: string
  soldiers: number
  training: number
  health: number
  morale: number
  /** The hero that attacks with them, if one does. */
  hero?: Hero
}

/**
 * Soldiers, a hero or both strike a region: the battle, the defenders' losses, and on a win the loot and the change of
 * owner. The survivors of a win become the garrison, and a hero that belonged to the region is driven out (see
 * displaceHero). What happens to the survivors of a defeat, and to the attacking hero, is up to the caller.
 */
export function assaultRegion(world: World, assault: Assault, target: Region): { calc: BattleCalc; loot: number } {
  const defender = target.ownerId ? nationById(world, target.ownerId) : undefined
  const striker = assault.hero
  const guard = heroStandingIn(world, target.id)?.hero
  const power = battlePowers(striker, guard)
  // What the defending hero does for its region it does only on its own nation's land.
  const onDuty = heroOnDuty(world, target)
  let defense = Math.min(DEFENSE_CAP, (target.defense ?? 0) + (hasAbility(onDuty, "armored") ? ARMORED_DEFENSE : 0))
  if (hasAbility(striker, "siege-weapons")) {
    defense = Math.max(0, defense - SIEGE_WEAPONS_DEFENSE)
    target.defense = Math.max(0, (target.defense ?? 0) - SIEGE_WEAPONS_DEFENSE)
  }
  const calc = battleOutcome({
    attackers: assault.soldiers,
    attackerTraining: assault.training,
    attackerHealth: assault.health,
    attackerMorale: assault.morale,
    defenders: target.soldiers,
    defenderTraining: target.training,
    defenderHealth: target.health,
    defenderMorale: hasAbility(striker, "cavalry") ? target.morale / 2 : target.morale,
    terrain: target.terrain,
    weather: target.condition,
    defense,
    attackerHero: power.attacker,
    defenderHero: power.defender,
  })
  target.soldiers = Math.max(0, target.soldiers - calc.defenderLosses)
  let loot = 0
  if (calc.success) {
    if (defender) {
      loot = Math.min(defender.wealth, Math.floor((defender.wealth * 12) / 100))
      defender.wealth -= loot
    } else {
      loot = Math.floor(target.resources.food / 2)
      target.resources.food -= loot
    }
    const attacker = nationById(world, assault.nationId)
    if (attacker) attacker.wealth += loot
    target.ownerId = assault.nationId
    target.soldiers = calc.survivors
    target.training = assault.training
    target.health = assault.health
    // A knight's victories cost the troops no heart.
    target.morale = hasAbility(striker, "knight") ? assault.morale : Math.max(8, assault.morale - 15)
    if (hasAbility(onDuty, "guerrilla-tactics")) target.health = Math.round(target.health / 2)
    displaceHero(world, target)
  } else {
    target.morale = Math.min(100, target.morale + 4)
  }
  return { calc, loot }
}

// ---- war and peace --------------------------------------------------------------------------------------------------

/** Whether the two nations are at war, whichever of them declared it. */
export function atWar(world: World, a: string, b: string): boolean {
  // A vassal stands where its victor stands: it is at war with whoever its victor is at war with, and never with the victor's own side.
  const x = sovereignId(world, a)
  const y = sovereignId(world, b)
  if (x === y) return false
  return world.wars.some((war) => (war.a === x && war.b === y) || (war.a === y && war.b === x))
}

/** Why `nationId` may not attack `target` (another nation's land with no war declared on it), or null when it may. */
export function warRequiredReason(world: World, nationId: string, target: Region): string | null {
  if (!target.ownerId || controls(world, nationId, target) || atWar(world, nationId, target.ownerId)) return null
  const owner = nationById(world, target.ownerId)?.name ?? "its owner"
  return `${target.name} belongs to ${owner}, and you are not at war with them. Declare war first.`
}

function noteWarDeclared(world: World, declarer: Nation, other: Nation): void {
  declarer.warDeclared = { ...declarer.warDeclared, [other.id]: world.tick }
}

/**
 * Why `fromId` cannot declare war on `toId` yet, or null when it can: it must wait after its last declaration of war on that
 * nation, whether the war is over since or, for a vassal and its victor, never began. Nobody else is held back by it.
 */
export function warCooldownReason(world: World, fromId: string, toId: string): string | null {
  const last = nationById(world, fromId)?.warDeclared?.[toId]
  if (last === undefined || world.tick - last >= ALLIANCE_COOLDOWN_TICKS) return null
  const name = nationById(world, toId)?.name ?? "that nation"
  return `You declared war on ${name} on tick ${last}. You can declare war on them again from tick ${last + ALLIANCE_COOLDOWN_TICKS}.`
}

/**
 * `declarer` goes to war with `other`. If the two were allied, the alliance ends and every region of the declarer loses
 * WAR_MORALE_PENALTY morale for the betrayal; war on anyone else costs nothing. Returns the morale lost, or null if they
 * were already at war.
 */
export function declareWar(world: World, declarer: Nation, other: Nation): number | null {
  if (atWar(world, declarer.id, other.id)) return null
  // Nations of one side (a victor and its vassals) have no war between them.
  if (sovereignId(world, declarer.id) === sovereignId(world, other.id)) return null
  world.wars.push({ a: declarer.id, b: other.id, declaredBy: declarer.id, startedTick: world.tick })
  noteWarDeclared(world, declarer, other)
  const betrayal = breakAlliance(world, declarer, other, `${declarer.name} declared war on ${other.name}.`)
  const followers = vassalsOf(world, declarer.id).map((item) => item.name)
  pushLog(world, { tick: world.tick, audience: "public", text: `${declarer.name} declares war on ${other.name}.${followers.length ? ` Its ${followers.length === 1 ? "vassal" : "vassals"} ${followers.join(" and ")} must fight too.` : ""}` })
  if (!betrayal) return 0
  for (const region of world.regions) {
    if (region.ownerId === declarer.id) region.morale = Math.max(0, region.morale - WAR_MORALE_PENALTY)
  }
  pushLog(world, { tick: world.tick, audience: declarer.id, text: `Turning on your ally costs every region of ${declarer.name} ${WAR_MORALE_PENALTY} morale.` })
  return WAR_MORALE_PENALTY
}

/** A nation with no land left fights no wars: its wars end quietly. Called once per tick. */
export function endWarsOfFallen(world: World): void {
  const landed = new Set(world.regions.map((region) => region.ownerId).filter((id): id is string => id !== null))
  world.wars = world.wars.filter((war) => landed.has(war.a) && landed.has(war.b))
}

/** Ends the war between two nations, if there is one. Returns false if there was none. */
export function makePeace(world: World, a: Nation, b: Nation, how = "make peace"): boolean {
  if (!atWar(world, a.id, b.id)) return false
  const x = sovereignId(world, a.id)
  const y = sovereignId(world, b.id)
  world.wars = world.wars.filter((war) => !((war.a === x && war.b === y) || (war.a === y && war.b === x)))
  pushLog(world, { tick: world.tick, audience: "public", text: `${a.name} and ${b.name} ${how}: their war is over.` })
  return true
}

function resolveAttack(world: World, order: GameOrder): Outcome {
  const target = findRegion(world, order.targetRegionId)
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  const nation = nationById(world, order.nationId)
  const hero = (order.hero && nation?.hero) || undefined
  if (!target || (order.lockedSoldiers <= 0 && !hero)) return finishAttackInterrupt(world, order)
  // An earlier attack may already have taken the region: soldiers do not fight their own side.
  if (controls(world, order.nationId, target)) return finishAttackRedundant(world, order, target)
  // Peace was made while the soldiers marched, or the region changed hands to a nation not at war with the attacker.
  if (warRequiredReason(world, order.nationId, target)) return finishAttackRedundant(world, order, target, true)
  const { calc, loot } = assaultRegion(
    world,
    { nationId: order.nationId, soldiers: order.lockedSoldiers, training: order.training, health: order.health, morale: order.morale, ...(hero ? { hero } : {}) },
    target,
  )
  if (!calc.success) {
    // Survivors led by a hero go wherever it goes back to, even when their starting region has fallen.
    const home = returnHero(world, order) ?? (from && controls(world, order.nationId, from) ? from : undefined)
    if (home) addArrivals(home, residentsOf(world, home), { soldiers: calc.survivors }, order)
  }
  order.lockedSoldiers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "attack",
    success: calc.success,
    interrupted: false,
    numbers: {
      fromRegionId: order.fromRegionId ?? -1,
      regionId: target.id,
      attackerLosses: calc.attackerLosses,
      defenderLosses: calc.defenderLosses,
      survivors: calc.survivors,
      loot,
      attackers: calc.survivors + calc.attackerLosses,
      ...(hero ? { hero: 1 } : {}),
    },
    names: { target: target.name, from: from?.name ?? "origin" },
  })
  record(world, outcome, "public")
  if (nation && hero) finishHeroAttack(world, order, nation, hero, target, calc.success)
  return outcome
}

/** After a battle its nation began, a hero enters the region that was won, or goes back, perhaps wounded, from a defeat. */
function finishHeroAttack(world: World, order: GameOrder, nation: Nation, hero: Hero, target: Region, won: boolean): void {
  if (won && hasAbility(hero, "archer")) {
    // An archer strikes from afar and does not enter what it takes.
    const home = returnHero(world, order)
    if (home) pushLog(world, { tick: world.tick, audience: nation.id, text: `Your hero took ${target.name} from afar and is back in ${home.name}.` })
    return
  }
  if (won) {
    settleHero(hero, target)
    pushLog(world, { tick: world.tick, audience: nation.id, text: `Your hero took ${target.name} and now stands there.` })
    enterRegion(world, nation, hero, target)
    return
  }
  // It went back with the survivors, unless no region was left to go back to.
  if (nation.hero !== hero) return
  const home = regionById(world, hero.regionId)
  const { before, after } = riskWound(world, hero, order.id)
  const how = after < before ? `was wounded in the failed attack on ${target.name} (power ${before} to ${after})` : `came through the failed attack on ${target.name} unhurt`
  pushLog(world, { tick: world.tick, audience: nation.id, text: `Your hero ${how} and is back in ${home.name}.` })
}

/**
 * The attacker's region nearest to `fromId` by path cost, or, if none can be reached over land, the one with the lowest
 * number. Null when the nation has no region left.
 */
function nearestOwnRegion(world: World, nationId: string, fromId: number): Region | undefined {
  let best: { region: Region; cost: number } | undefined
  let lowest: Region | undefined
  for (const region of world.regions) {
    if (!controls(world, nationId, region)) continue
    if (!lowest || region.id < lowest.id) lowest = region
    const cost = movementCost(world.regions, region.id, fromId, nationId, true, undefined, vassalIdSet(world, nationId))
    if (cost != null && (!best || cost < best.cost || (cost === best.cost && region.id < best.region.id))) best = { region, cost }
  }
  return best?.region ?? lowest
}

/** The region is already the attacker's, so there is no battle: the soldiers go back where they set out from, or garrison the region if that is gone. */
function finishAttackRedundant(world: World, order: GameOrder, target: Region, peaceful: boolean | "vassal" = false): Outcome {
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  const soldiers = order.lockedSoldiers
  // They go back where they set out from. If that is gone: when the target is the attacker's own, they garrison it; when it
  // is someone else's (a peaceful call-off), they must not be handed to that nation, so they fall back on the attacker's
  // nearest region, and if the attacker has none left they disband.
  const origin = from && controls(world, order.nationId, from) ? from : undefined
  const home = origin ?? (peaceful ? nearestOwnRegion(world, order.nationId, target.id) : target)
  if (home) addArrivals(home, residentsOf(world, home), { soldiers }, order)
  const nation = nationById(world, order.nationId)
  const hero = (order.hero && nation?.hero) || undefined
  if (nation && hero) {
    if (home) settleHero(hero, home)
    else loseHero(world, nation, "Your hero had no region of yours left to go back to, and is lost.")
  }
  order.lockedSoldiers = 0
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "attack",
    success: false,
    interrupted: true,
    numbers: {
      fromRegionId: order.fromRegionId ?? -1,
      regionId: target.id,
      attackerLosses: home ? 0 : soldiers,
      defenderLosses: 0,
      survivors: home ? soldiers : 0,
      loot: 0,
      ...(peaceful === "vassal" ? { vassal: 1 } : peaceful ? { peaceful: 1 } : { redundant: 1 }),
      ...(home ? {} : { disbanded: soldiers }),
      ...(hero && home ? { hero: 1 } : {}),
    },
    names: { target: target.name, from: from?.name ?? "origin", focus: home?.name ?? "nowhere", ...(peaceful === true ? { ally: nationById(world, target.ownerId ?? "")?.name ?? "its owner" } : {}) },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function finishAttackInterrupt(world: World, order: GameOrder): Outcome {
  const target = findRegion(world, order.targetRegionId)
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  const lost = order.lockedSoldiers
  order.lockedSoldiers = 0
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "attack",
    success: false,
    interrupted: true,
    numbers: {
      fromRegionId: order.fromRegionId ?? -1,
      regionId: order.targetRegionId,
      attackerLosses: lost,
      defenderLosses: 0,
      survivors: 0,
      loot: 0,
    },
    names: { target: target?.name ?? "target", from: from?.name ?? "origin" },
  })
  record(world, outcome, "public")
  return outcome
}

/** A declare order resolves: war is declared, or peace or an alliance is put to the other side. */
function finishDeclare(world: World, order: GameOrder): Outcome {
  const self = nationById(world, order.nationId)
  const other = order.allyNationId ? nationById(world, order.allyNationId) : undefined
  if (!self || !other) return failedDeclare(world, order, self, other)
  // Either side may have become a vassal while the declaration was on its way: then it can no longer be made.
  if (dealingBlockReason(world, self, other, order.stance)) return failedDeclare(world, order, self, other)
  if (order.stance === "war") return finishWar(world, order, self, other)
  if (order.stance === "peace") return finishPeace(world, order, self, other)
  if (order.stance === "surrender") return finishSurrender(world, order, self, other)
  return finishAlliance(world, order, self, other)
}

/** A vassal has declared war on its victor: that counts towards its freedom, and the last time needed wins it. */
function finishRevolt(world: World, order: GameOrder, self: Nation, lord: Nation): Outcome {
  order.status = "resolved"
  const count = (self.revolt ?? 0) + 1
  const free = count >= REVOLT_DECLARATIONS
  if (free) freeVassal(world, self, lord)
  else {
    self.revolt = count
    noteWarDeclared(world, self, lord)
    pushLog(world, { tick: world.tick, audience: "public", text: `${self.name} rises against its victor, ${lord.name}, and declares war on it (${count} of ${REVOLT_DECLARATIONS}). It is still a vassal.` })
    pushLog(world, { tick: world.tick, audience: lord.id, text: `If ${self.name} declares war on you again, it is free and at war with you. Offer it peace: if it accepts, its count starts over.` })
  }
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "declare",
    success: true,
    interrupted: false,
    numbers: { war: 1, revolt: count, needed: REVOLT_DECLARATIONS, free: free ? 1 : 0 },
    names: { target: lord.name, ally: lord.name, focus: "war" },
  })
  record(world, outcome, self.id)
  return outcome
}

/**
 * A vassal breaks free, and is at war with the nation that was its victor. What the victor had under way on its land ends
 * first, with everyone back where they set out from, while the victor may still give orders there.
 */
function freeVassal(world: World, self: Nation, lord: Nation): void {
  callOffOrdersOnVassal(world, lord, self)
  // Dropped rather than lapsed, so that the victor does not have to wait before it may offer peace again.
  world.allianceRequests = world.allianceRequests.filter((item) => item.status !== "pending" || item.fromNationId !== lord.id || item.toNationId !== self.id)
  delete self.vassalOf
  delete self.revolt
  pushLog(world, { tick: world.tick, audience: "public", text: `${self.name} has broken free of ${lord.name} and is a vassal no longer.` })
  declareWar(world, self, lord)
  recallHeroes(world)
}

/** Ends what a victor has under way towards a vassal that is about to stop being one. */
function callOffOrdersOnVassal(world: World, lord: Nation, self: Nation): void {
  for (const order of world.orders) {
    if (order.status !== "active" || order.nationId !== lord.id) continue
    // An offer of peace was meant to keep the vassal. It is the victor's to make again, now that there is a real war.
    if (order.type === "declare" && order.allyNationId === self.id) failedDeclare(world, order, lord, self)
    const region = findRegion(world, order.targetRegionId)
    if (region?.ownerId !== self.id) continue
    if (isWorkOrder(order.type)) finishWorkInterrupt(world, order, 1)
    else if (order.type === "move") finishMoveInterrupt(world, order)
    else if (order.type === "quell" && order.boatId == null) {
      addSoldiers(region, order.lockedSoldiers, order)
      order.lockedSoldiers = 0
      finishQuellLost(world, order)
    }
  }
}

/**
 * Takes a player's nation out of the game altogether, at an admin's word. Its hero, boats, alliances, orders and wars go
 * with it, its land is left unclaimed with whoever and whatever is there, and its vassals are free. Bots cannot be removed.
 */
export function removeNation(world: World, nationId: string): { ok: true; name: string } | { ok: false; message: string } {
  const gone = nationById(world, nationId)
  if (!gone) return { ok: false, message: "That nation is no longer in the game." }
  if (gone.isBot) return { ok: false, message: "Only a player's nation can be removed, not a bot's." }
  if (world.gameOver) return { ok: false, message: "The game has ended. Restart the world instead." }

  pushLog(world, { tick: world.tick, audience: "public", text: `An admin removed ${gone.name} from the game. Its lands are unclaimed.` })

  // While each tie still holds, call off what a victor has under way on its vassal's land, so those people stay there.
  const lord = overlordOf(world, gone)
  if (lord) callOffOrdersOnVassal(world, lord, gone)
  for (const vassal of vassalsOf(world, gone.id)) {
    callOffOrdersOnVassal(world, gone, vassal)
    delete vassal.vassalOf
    delete vassal.revolt
    pushLog(world, { tick: world.tick, audience: "public", text: `${vassal.name} is free: ${gone.name} is gone, and it is a vassal no longer.` })
  }

  for (const order of world.orders) {
    if (order.status !== "active") continue
    if (order.nationId === gone.id) {
      // Those working or quelling on land never left it. Those who marched or sailed are gone with the nation.
      const region = order.boatId == null ? findRegion(world, order.targetRegionId) : undefined
      if (region && isWorkOrder(order.type)) region.workers += order.lockedWorkers
      else if (region && order.type === "quell") region.soldiers += order.lockedSoldiers
    } else if (order.allyNationId === gone.id) {
      // Another nation's declaration to it has nobody left to reach, and its slot comes free.
      failedDeclare(world, order, nationById(world, order.nationId), gone)
    }
  }
  world.orders = world.orders.filter((order) => order.nationId !== gone.id)

  const boats = new Set(world.boats.filter((boat) => boat.nationId === gone.id).map((boat) => boat.id))
  world.boats = world.boats.filter((boat) => !boats.has(boat.id))
  const lands = new Set<number>()
  for (const region of world.regions) {
    if (region.ownerId !== gone.id) continue
    region.ownerId = null
    lands.add(region.id)
  }
  // Unrest is against a government, and aboard a boat that is gone there is nobody to trouble.
  world.conflicts = world.conflicts.filter((conflict) => (conflict.boatId === undefined ? !lands.has(conflict.regionId) : !boats.has(conflict.boatId)))

  world.wars = world.wars.filter((war) => war.a !== gone.id && war.b !== gone.id)
  world.allianceRequests = world.allianceRequests.filter((item) => item.fromNationId !== gone.id && item.toNationId !== gone.id)
  world.nations = world.nations.filter((nation) => nation.id !== gone.id)
  for (const nation of world.nations) {
    nation.alliances = nation.alliances.filter((item) => item.nationId !== gone.id)
    if (nation.warDeclared) delete nation.warDeclared[gone.id]
  }
  if (world.botMemory) world.botMemory.incidents = world.botMemory.incidents.filter((item) => item.attacker !== gone.id && item.victim !== gone.id)
  ;(world.retiredIds ??= []).push(gone.id)
  // Another nation's hero may have been standing on land it could order only through the nation now gone.
  recallHeroes(world)
  return { ok: true, name: gone.name }
}

function finishWar(world: World, order: GameOrder, self: Nation, other: Nation): Outcome {
  if (self.vassalOf === other.id) return finishRevolt(world, order, self, other)
  // Both may have declared at once: the second declaration finds the war already on.
  const lost = declareWar(world, self, other)
  order.status = "resolved"
  if (lost !== null) offerAbility(world, self, other)
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "declare",
    success: true,
    interrupted: false,
    numbers: { war: 1, already: lost === null ? 1 : 0, morale: lost ?? 0 },
    names: { target: other.name, ally: other.name, focus: "war" },
  })
  record(world, outcome, self.id)
  return outcome
}

/** Peace is offered. A bot, or a nation that already offered peace to us, agrees at once; a player is asked. */
function finishPeace(world: World, order: GameOrder, self: Nation, other: Nation): Outcome {
  if (!atWar(world, self.id, other.id) && !isRevolting(other, self)) return failedDeclare(world, order, self, other, "not at war")
  const reciprocal = pendingRequest(world, other.id, self.id, "peace")
  if (other.isBot || reciprocal) {
    if (reciprocal) settle(reciprocal, "accepted", world.tick)
    makePeace(world, self, other)
    offerAbility(world, self, other)
    order.status = "resolved"
    const outcome = withSummary({
      orderId: order.id,
      nationId: order.nationId,
      type: "declare",
      success: true,
      interrupted: false,
      numbers: { peace: 1 },
      names: { target: other.name, ally: other.name, focus: "peace" },
    })
    record(world, outcome, self.id)
    return outcome
  }
  if (pendingRequest(world, self.id, other.id, "peace") || proposalCooldownReason(world, self.id, other.id, "peace")) return failedDeclare(world, order, self, other)
  const request = openRequest(world, self, other, "peace", 0)
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "declare",
    success: true,
    interrupted: false,
    numbers: { pending: 1, peace: 1, expiresTick: request.expiresTick },
    names: { target: other.name, ally: other.name, focus: "peace" },
  })
  record(world, outcome, self.id)
  return outcome
}

/**
 * A surrender is put to the nation it is made to, which must accept before anything changes. Bots neither send nor take
 * one (acceptDeclare refuses it), so the answer always comes from a player.
 */
function finishSurrender(world: World, order: GameOrder, self: Nation, other: Nation): Outcome {
  if (!atWar(world, self.id, other.id)) return failedDeclare(world, order, self, other, "not at war")
  if (surrenderBlockReason(world, self.id, other.id)) return failedDeclare(world, order, self, other)
  const request = openRequest(world, self, other, "surrender", 0)
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "declare",
    success: true,
    interrupted: false,
    numbers: { pending: 1, surrender: 1, expiresTick: request.expiresTick },
    names: { target: other.name, ally: other.name, focus: "surrender" },
  })
  record(world, outcome, self.id)
  return outcome
}

/** Alliance talks end. A bot, or a nation that already proposed to us, agrees at once; a player is asked. */
function finishAlliance(world: World, order: GameOrder, self: Nation, other: Nation): Outcome {
  order.status = "resolved"
  if (areAllied(self, other)) {
    // Both sides proposed at once and the other proposal was answered first.
    const outcome = withSummary({
      orderId: order.id,
      nationId: order.nationId,
      type: "declare",
      success: true,
      interrupted: false,
      numbers: { already: 1 },
      names: { target: other.name, ally: other.name, focus: "alliance" },
    })
    record(world, outcome, self.id)
    return outcome
  }

  const length = order.amount ?? BOT_ALLIANCE_TICKS
  const reciprocal = pendingRequest(world, other.id, self.id, "alliance")
  if (other.isBot || reciprocal) {
    // Both sides want it (or the other side is a bot): no prompt is needed. If both named a length, the shorter one holds.
    if (!reciprocal && proposalCooldownReason(world, self.id, other.id, "alliance")) return failedDeclare(world, order, self, other)
    const agreed = reciprocal ? Math.min(length, reciprocal.lengthTicks) : length
    if (reciprocal) settle(reciprocal, "accepted", world.tick)
    const outcome = formAlliance(world, order.id, self, other, agreed)
    offerAbility(world, self, other)
    record(world, outcome, self.id)
    pushLog(world, { tick: world.tick, audience: "public", text: `${self.name} and ${other.name} are now allied for ${agreed} ticks, until tick ${world.tick + agreed}.` })
    return outcome
  }
  if (pendingRequest(world, self.id, other.id, "alliance") || proposalCooldownReason(world, self.id, other.id, "alliance")) {
    return failedDeclare(world, order, self, other)
  }
  const request = openRequest(world, self, other, "alliance", length)
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "declare",
    success: true,
    interrupted: false,
    numbers: { pending: 1, expiresTick: request.expiresTick, ticks: length },
    names: { target: other.name, ally: other.name, focus: "alliance" },
  })
  record(world, outcome, self.id)
  return outcome
}

function failedDeclare(world: World, order: GameOrder, self: Nation | undefined, other: Nation | undefined, why?: "not at war"): Outcome {
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "declare",
    success: false,
    interrupted: true,
    numbers: why === "not at war" ? { noWar: 1 } : {},
    names: { target: other?.name ?? "unknown", ally: other?.name ?? "unknown", focus: order.stance ?? "alliance" },
  })
  record(world, outcome, order.nationId)
  return outcome
}

/** True when the two nations are allied. */
export function areAllied(a: Nation, b: Nation): boolean {
  return a.alliances.some((item) => item.nationId === b.id) || b.alliances.some((item) => item.nationId === a.id)
}

function formAlliance(world: World, orderId: string, self: Nation, other: Nation, length: number): Outcome {
  // Allies cannot be at war with each other: an alliance made during a war ends it.
  makePeace(world, self, other, "become allies")
  const endsTick = world.tick + length
  setAlliance(self, other.id, endsTick)
  setAlliance(other, self.id, endsTick)
  return withSummary({
    orderId,
    nationId: self.id,
    type: "declare",
    success: true,
    interrupted: false,
    numbers: { ticks: length, endsTick },
    names: { target: other.name, ally: other.name, focus: "alliance" },
  })
}

/** Ends every alliance whose time is up, on both sides, and says so in the public log. Called once per tick. */
export function expireAlliances(world: World): void {
  const due = new Map<string, [Nation, Nation | undefined]>()
  for (const nation of world.nations) {
    for (const item of nation.alliances) {
      if (world.tick < item.endsTick) continue
      const key = [nation.id, item.nationId].sort().join("|")
      if (!due.has(key)) due.set(key, [nation, nationById(world, item.nationId)])
    }
  }
  for (const [a, b] of due.values()) {
    if (!b) {
      a.alliances = a.alliances.filter((item) => world.tick < item.endsTick)
      continue
    }
    a.alliances = a.alliances.filter((item) => item.nationId !== b.id)
    b.alliances = b.alliances.filter((item) => item.nationId !== a.id)
    pushLog(world, { tick: world.tick, audience: "public", text: `The alliance between ${a.name} and ${b.name} has run its course and ended peacefully.` })
  }
}

/** Ends the alliance between two nations on both sides and says so in the public log. Returns false if there was none. */
export function breakAlliance(world: World, breaker: Nation, other: Nation, reason: string): boolean {
  if (!areAllied(breaker, other)) return false
  breaker.alliances = breaker.alliances.filter((item) => item.nationId !== other.id)
  other.alliances = other.alliances.filter((item) => item.nationId !== breaker.id)
  pushLog(world, { tick: world.tick, audience: "public", text: `The alliance between ${breaker.name} and ${other.name} is broken: ${reason}` })
  return true
}

// ---- alliance proposals ---------------------------------------------------------------------------------------------

/** Settled proposals are remembered this long (they drive the cooldown), then forgotten. */
const REQUEST_HISTORY_TICKS = 60

function settle(request: AllianceRequest, status: "accepted" | "declined" | "expired", tick: number): void {
  request.status = status
  request.resolvedTick = tick
}

/** What a proposal offers: an alliance, or peace. Saves from before peace offers hold only alliances. */
export function requestKind(request: AllianceRequest): RequestKind {
  return request.kind ?? "alliance"
}

export function pendingRequest(world: World, fromId: string, toId: string, kind: RequestKind = "alliance"): AllianceRequest | undefined {
  return world.allianceRequests.find((r) => r.status === "pending" && r.fromNationId === fromId && r.toNationId === toId && requestKind(r) === kind)
}

/**
 * Why `self` cannot deal with `other` at all (declare war, peace, alliance or surrender) because of vassalage, or null when
 * it can. A vassal speaks through its victor, and a vassal is spoken to through its victor. Between the two themselves, the
 * vassal may declare war, and the victor may offer peace once it has.
 */
export function dealingBlockReason(world: World, self: Nation, other: Nation, stance?: OrderDraft["stance"]): string | null {
  if (stance === "war" && self.vassalOf === other.id) return null
  const lord = overlordOf(world, self)
  if (isVassal(self)) return `${self.name} is a vassal${lord ? ` of ${lord.name}` : ""} and cannot declare anything${lord ? ` but war on ${lord.name}` : ""}.`
  if (stance === "peace" && isRevolting(other, self)) return null
  if (other.vassalOf === self.id) return `${other.name} is your vassal.`
  if (isVassal(other)) {
    const lord = overlordOf(world, other)
    return `${other.name} is a vassal${lord ? ` of ${lord.name}` : ""} and cannot be dealt with directly.${lord ? ` Declare to ${lord.name} instead.` : ""}`
  }
  return null
}

/** Why `fromId` cannot propose an alliance to `toId` right now, or null when it can. */
export function allianceBlockReason(world: World, fromId: string, toId: string): string | null {
  const other = nationById(world, toId)
  if (!other) return "Unknown nation."
  const self = nationById(world, fromId)
  const dealing = self ? dealingBlockReason(world, self, other) : null
  if (dealing) return dealing
  if (self && areAllied(self, other)) return `You are already allied with ${other.name}.`
  if (pendingRequest(world, fromId, toId)) return `Your proposal to ${other.name} is still waiting for an answer.`
  if (pendingRequest(world, toId, fromId)) return `${other.name} has already proposed an alliance to you. Answer it first.`
  return proposalCooldownReason(world, fromId, toId, "alliance")
}

/** Why `fromId` cannot offer peace to `toId` right now, or null when it can. */
export function peaceBlockReason(world: World, fromId: string, toId: string): string | null {
  const other = nationById(world, toId)
  if (!other) return "Unknown nation."
  const self = nationById(world, fromId)
  const dealing = self ? dealingBlockReason(world, self, other, "peace") : null
  if (dealing) return dealing
  if (!atWar(world, fromId, toId) && !(self && isRevolting(other, self))) return `You are not at war with ${other.name}.`
  if (pendingRequest(world, fromId, toId, "peace")) return `Your peace offer to ${other.name} is still waiting for an answer.`
  if (pendingRequest(world, toId, fromId, "peace")) return `${other.name} has already offered you peace. Answer it first.`
  return proposalCooldownReason(world, fromId, toId, "peace")
}

/**
 * Why `fromId` cannot offer to surrender to `toId` right now, or null when it can. Only a player may surrender, and only
 * to a player it is at war with that is not itself a vassal.
 */
export function surrenderBlockReason(world: World, fromId: string, toId: string): string | null {
  const other = nationById(world, toId)
  const self = nationById(world, fromId)
  if (!other || !self) return "Unknown nation."
  const dealing = dealingBlockReason(world, self, other)
  if (dealing) return dealing
  if (self.isBot) return "Bots never surrender."
  if (other.isBot) return `${other.name} is run by the game, which never takes a surrender. Offer peace instead.`
  if (!atWar(world, fromId, toId)) return `You are not at war with ${other.name}.`
  if (pendingRequest(world, fromId, toId, "surrender")) return `Your surrender to ${other.name} is still waiting for an answer.`
  if (pendingRequest(world, toId, fromId, "surrender")) return `${other.name} has already offered to surrender to you. Answer it first.`
  return proposalCooldownReason(world, fromId, toId, "surrender")
}

export function allianceCooldownReason(world: World, fromId: string, toId: string): string | null {
  return proposalCooldownReason(world, fromId, toId, "alliance")
}

/** The waiting period between proposals of one kind. After a decline or a lapse it holds back the proposer alone. */
export function proposalCooldownReason(world: World, fromId: string, toId: string, kind: RequestKind): string | null {
  const other = nationById(world, toId)
  if (!other) return "Unknown nation."
  let latest: AllianceRequest | undefined
  for (const r of world.allianceRequests) {
    if (r.resolvedTick === undefined || world.tick - r.resolvedTick >= ALLIANCE_COOLDOWN_TICKS) continue
    const counts = (r.status === "declined" || r.status === "expired") && r.fromNationId === fromId && r.toNationId === toId && requestKind(r) === kind
    if (!counts) continue
    if (!latest || r.resolvedTick > (latest.resolvedTick ?? 0)) latest = r
  }
  if (!latest) return null
  const when = (latest.resolvedTick ?? 0) + ALLIANCE_COOLDOWN_TICKS
  const what = kind === "peace" ? "peace offer" : kind === "surrender" ? "surrender" : "proposal"
  return `${other.name} ${latest.status === "declined" ? `declined your last ${what}` : `never answered your last ${what}`}. Try again after tick ${when}.`
}

function openRequest(world: World, from: Nation, to: Nation, kind: RequestKind, lengthTicks: number): AllianceRequest {
  const request: AllianceRequest = {
    id: `r${world.nextId++}`,
    fromNationId: from.id,
    toNationId: to.id,
    createdTick: world.tick,
    expiresTick: world.tick + ALLIANCE_REQUEST_TTL_TICKS,
    kind,
    lengthTicks,
    status: "pending",
  }
  world.allianceRequests.push(request)
  offerAbility(world, from, to)
  pushLog(world, {
    tick: world.tick,
    audience: to.id,
    text:
      kind === "peace"
        ? `${from.name} offers peace, ${isRevolting(to, from) ? "to end your revolt: if you accept, your declarations of war on them no longer count" : "to end your war"}. Accept or decline before tick ${request.expiresTick}.`
        : kind === "surrender"
          ? `${from.name} offers to surrender and become your vassal. Accept or decline before tick ${request.expiresTick}.`
          : `${from.name} proposes an alliance of ${lengthTicks} ticks. Accept or decline before tick ${request.expiresTick}.`,
  })
  return request
}

/** The player (or any nation) behind `nationId` accepts or declines a proposal made to it. */
export function respondToAllianceRequest(world: World, nationId: string, requestId: string, accept: boolean): { ok: boolean; message: string } {
  if (world.gameOver) return { ok: false, message: "The game has ended." }
  const request = world.allianceRequests.find((r) => r.id === requestId && r.toNationId === nationId && r.status === "pending")
  if (!request) return { ok: false, message: "That proposal is no longer open." }
  const from = nationById(world, request.fromNationId)
  const to = nationById(world, request.toNationId)
  if (!from || !to) {
    settle(request, "expired", world.tick)
    return { ok: false, message: "That proposal is no longer open." }
  }

  const kind = requestKind(request)
  const peace = kind === "peace"
  const surrender = kind === "surrender"
  if (accept && peace && isRevolting(to, from)) {
    settle(request, "accepted", world.tick)
    delete to.revolt
    // One already on its way was given before the peace, so it does not count after it.
    for (const order of world.orders) if (order.status === "active" && order.type === "declare" && order.nationId === to.id) failedDeclare(world, order, to, from)
    pushLog(world, { tick: world.tick, audience: "public", text: `${to.name} makes peace with its victor, ${from.name}, and remains its vassal.` })
    return { ok: true, message: `You made peace with ${from.name}. You are still its vassal, and your declarations of war on it no longer count.` }
  }
  // A nation that became a vassal since the proposal was made can no longer be party to it.
  if (accept && (isVassal(from) || isVassal(to) || (surrender && sovereignId(world, from.id) === sovereignId(world, to.id)))) {
    settle(request, "expired", world.tick)
    return { ok: false, message: "That proposal is no longer open." }
  }
  if (accept && surrender) {
    if (!atWar(world, from.id, to.id)) {
      settle(request, "expired", world.tick)
      return { ok: false, message: `You are no longer at war with ${from.name}, so there is nothing to surrender.` }
    }
    settle(request, "accepted", world.tick)
    const taken = makeVassal(world, to, from)
    offerAbility(world, to, from)
    return { ok: true, message: `${from.name} is now your vassal. Half of its wealth, ${taken.wealth}, came to you.` }
  }
  if (accept && peace) {
    settle(request, "accepted", world.tick)
    if (!makePeace(world, from, to)) return { ok: false, message: `You are no longer at war with ${from.name}.` }
    offerAbility(world, to, from)
    return { ok: true, message: `You made peace with ${from.name}. Your war is over.` }
  }
  if (accept) {
    formAlliance(world, request.id, from, to, request.lengthTicks)
    offerAbility(world, to, from)
    settle(request, "accepted", world.tick)
    const until = world.tick + request.lengthTicks
    pushLog(world, { tick: world.tick, audience: "public", text: `${from.name} and ${to.name} are now allied for ${request.lengthTicks} ticks, until tick ${until}.` })
    return { ok: true, message: `You are now allied with ${from.name} for ${request.lengthTicks} ticks, until tick ${until}.` }
  }

  settle(request, "declined", world.tick)
  const noun = peace ? "peace offer" : surrender ? "surrender" : "alliance proposal"
  pushLog(world, { tick: world.tick, audience: from.id, text: `${to.name} declined your ${noun}.` })
  return { ok: true, message: `You declined ${from.name}'s ${peace ? "peace offer" : surrender ? "surrender" : "proposal"}.` }
}

/**
 * `vassal` surrenders to `victor`: it becomes the victor's vassal and half of its wealth (rounded down) goes to the victor
 * at once. Its own vassals, if it has any, surrender with it, half of their wealth too. Their wars end and their treaties
 * lapse: from now on they are at war and allied as the victor is. Morale in all their regions becomes the median of the
 * victor's own regions. Returns the wealth that changed hands.
 */
export function makeVassal(world: World, victor: Nation, vassal: Nation): { wealth: number; subjects: string[] } {
  const subjects = [vassal, ...vassalsOf(world, vassal.id)]
  const ids = new Set(subjects.map((item) => item.id))
  let wealth = 0
  // The conquered take their spirits from the conqueror. One that has lost its last region has none to give.
  const morale = medianMorale(world, victor.id)
  for (const subject of subjects) {
    const half = Math.floor(subject.wealth / 2)
    subject.wealth -= half
    victor.wealth += half
    wealth += half
    // A declaration still on its way was the nation's own to make, and it is not its own master now.
    for (const order of world.orders) if (order.status === "active" && order.type === "declare" && order.nationId === subject.id) failedDeclare(world, order, subject, order.allyNationId ? nationById(world, order.allyNationId) : undefined)
    subject.vassalOf = victor.id
    delete subject.revolt
    if (morale !== null) for (const region of world.regions) if (region.ownerId === subject.id) region.morale = morale
    loseHero(world, subject, "Your hero fell with your surrender.")
    subject.alliances = []
    pushLog(world, { tick: world.tick, audience: subject.id, text: `${subject.name} is now a vassal of ${victor.name}. Half of your wealth, ${half}, went to ${victor.name}.${morale === null ? "" : ` Morale in all your regions is now ${morale}, the median of theirs.`}` })
  }
  for (const other of world.nations) other.alliances = other.alliances.filter((item) => !ids.has(item.nationId))
  for (const request of world.allianceRequests) {
    if (request.status === "pending" && (ids.has(request.fromNationId) || ids.has(request.toNationId))) settle(request, "expired", world.tick)
  }
  world.wars = world.wars.filter((war) => !ids.has(war.a) && !ids.has(war.b))
  const names = subjects.map((item) => item.name)
  pushLog(world, {
    tick: world.tick,
    audience: "public",
    text: `${names.join(" and ")} ${names.length === 1 ? "has" : "have"} surrendered to ${victor.name} and ${names.length === 1 ? "is" : "are"} now ${names.length === 1 ? "its vassal" : "its vassals"}.`,
  })
  pushLog(world, { tick: world.tick, audience: victor.id, text: `${names.join(" and ")} surrendered to you. ${wealth} wealth came to you, and you may now give orders in ${names.length === 1 ? "its" : "their"} regions.` })
  return { wealth, subjects: names }
}

/** Lets unanswered proposals lapse and forgets old ones. Called once per tick. */
export function expireAllianceRequests(world: World): void {
  for (const request of world.allianceRequests) {
    if (request.status !== "pending") continue
    const from = nationById(world, request.fromNationId)
    const to = nationById(world, request.toNationId)
    const dead = !from || !to
    if (!dead && world.tick < request.expiresTick) continue
    settle(request, "expired", world.tick)
    if (from && to) {
      const kind = requestKind(request)
      const what = kind === "peace" ? "peace offer" : kind === "surrender" ? "surrender" : "alliance proposal"
      pushLog(world, { tick: world.tick, audience: from.id, text: `${to.name} never answered your ${what}.` })
      pushLog(world, { tick: world.tick, audience: to.id, text: `The ${what} from ${from.name} lapsed unanswered.` })
    }
  }
  world.allianceRequests = world.allianceRequests.filter(
    (request) => request.status === "pending" || world.tick - (request.resolvedTick ?? request.createdTick) < REQUEST_HISTORY_TICKS,
  )
}

function setAlliance(nation: Nation, otherId: string, endsTick: number): void {
  nation.alliances = nation.alliances.filter((item) => item.nationId !== otherId)
  nation.alliances.push({ nationId: otherId, endsTick })
}

/** Adds soldiers, averaging their training with that of the soldiers already there. Health is left to addArrivals. */
export function addSoldiers(region: Pick<Region, "soldiers" | "training">, arriving: number, order: Pick<GameOrder, "training">): void {
  if (arriving <= 0) return
  const existing = region.soldiers
  const total = existing + arriving
  region.training = Math.round((existing * region.training + arriving * order.training) / total)
  region.soldiers = total
}

/** Those who belong to a region just now: the people there, and those away on a job or a quell there. */
export function residentsOf(world: World, region: Region): number {
  let count = populationOf(region)
  for (const order of world.orders) {
    if (order.status !== "active" || order.targetRegionId !== region.id || !controls(world, order.nationId, region)) continue
    if (isWorkOrder(order.type)) count += order.lockedWorkers
    else if (order.type === "quell" && order.boatId == null) count += order.lockedSoldiers
  }
  return count
}

/**
 * People arrive in a region or aboard a boat, bringing their health with them: it becomes the average of those who
 * belonged there and the newcomers, by headcount. Training is averaged over the soldiers alone.
 * `residents` is the headcount before they arrive.
 */
export function addArrivals(
  place: Pick<Region, "workers" | "soldiers" | "farmers" | "training" | "health">,
  residents: number,
  arriving: { workers?: number; soldiers?: number; farmers?: number },
  from: Pick<GameOrder, "training" | "health">,
): void {
  const { workers = 0, soldiers = 0, farmers = 0 } = arriving
  const total = workers + soldiers + farmers
  if (total <= 0) return
  place.health = Math.round((residents * place.health + total * from.health) / (residents + total))
  place.workers += workers
  place.farmers += farmers
  addSoldiers(place, soldiers, from)
}

export function record(world: World, outcome: Outcome, audience: "public" | string): void {
  pushLog(world, {
    tick: world.tick,
    audience,
    text: outcome.summary,
    numbers: outcome.numbers,
  })
}

/** Order ids are "o" and a counter. They are compared as numbers, so o9 comes before o10, as the orders were given. */
export function compareOrderIds(a: string, b: string): number {
  const number = (id: string): number => (/^o\d+$/.test(id) ? Number(id.slice(1)) : Number.NaN)
  const x = number(a)
  const y = number(b)
  return Number.isFinite(x) && Number.isFinite(y) && x !== y ? x - y : a.localeCompare(b)
}

function priority(type: GameOrder["type"]): number {
  if (type === "attack" || type === "sail" || type === "land") return 0
  if (type === "move") return 1
  if (type === "declare") return 2
  return 3
}

export function whole(value: number | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null
  const n = Math.floor(value)
  return n === value ? n : null
}

function harshest(a: Region["condition"], b: Region["condition"]): Region["condition"] {
  const rank: Record<Region["condition"], number> = { clear: 0, rain: 1, heat: 1, snow: 2, storm: 2 }
  return rank[a] >= rank[b] ? a : b
}

export function conflictIntensity(world: World, regionId: number, kind: "riot" | "bandits"): number {
  let best = 0
  for (const conflict of world.conflicts) {
    if (conflict.regionId === regionId && conflict.kind === kind) best = Math.max(best, conflict.intensity)
  }
  return best
}

/** Whether an active order has people in, or heading to or from, the region. */
function orderTouchesRegion(order: GameOrder, regionId: number): boolean {
  // Boat orders name the region whose shores the boat lies off, but their people are aboard, not ashore.
  return order.status === "active" && order.boatId == null && (order.targetRegionId === regionId || order.fromRegionId === regionId)
}

/** Workers or soldiers already committed to orders at a region, who can still be hurt there. */
export function committedPeople(world: World, regionId: number, kind: "workers" | "soldiers"): number {
  let total = 0
  for (const order of world.orders) {
    if (orderTouchesRegion(order, regionId)) total += kind === "workers" ? order.lockedWorkers : order.lockedSoldiers
  }
  return total
}

/** Wildlife and raids reduce people already committed to a develop or march. */
export function injureCommitted(world: World, regionId: number, kind: "workers" | "soldiers"): void {
  for (const order of world.orders) {
    if (!orderTouchesRegion(order, regionId)) continue
    if (kind === "workers" && order.lockedWorkers > 0) order.lockedWorkers -= 1
    if (kind === "soldiers" && order.lockedSoldiers > 0) order.lockedSoldiers -= 1
  }
}
