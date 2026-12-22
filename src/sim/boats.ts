import { withSummary } from "./describe.js"
import {
  ASSEMBLE_TICKS,
  BANDIT_STEAL_MAX,
  LAND_TICKS,
  RIOT_HEALTH_LOSS_MAX,
  RIOT_MORALE_BELOW,
  RIOT_SOLDIER_KILL_CHANCE,
  SOLDIER_DEATH_MORALE_LOSS,
  STARVATION_MORALE_LOSS,
  hungerHealthLoss,
  UNREST_MIN_PEOPLE,
  banditChance,
  battleOutcome,
  developDurationTicks,
  farmQuality,
  farmYieldAmount,
  foodUpkeep,
  pathLength,
  populationOf,
  sailDuration,
  seaPathLength,
  seaRoute,
  shortenedTicks,
  unrestOn,
  CONFLICT_INTENSITY_MAX,
} from "./formulas.js"
import type { BattleCalc } from "./formulas.js"
import type { HungerAtStart } from "./population.js"
import { enterRegion, hasAbility, heroOnDuty } from "./abilities.js"
import { heroAboard, idleHero, loseHero, riskWound, settleHero } from "./hero.js"
import { findRegion, nationById, pushLog, regionById } from "./map.js"
import { addSoldiers, assaultRegion, atWar, pushOrder, record, reservedHeadcount, warRequiredReason, whole } from "./orders.js"
import type { AcceptResult } from "./orders.js"
import { clamp, hashRandom } from "./rng.js"
import { orderText } from "./orderline.js"
import { quellingSoldiers } from "./quell.js"
import { controls, isVassal, overlordOf } from "./vassal.js"
import { RESOURCE_KINDS } from "./types.js"
import type { Boat, GameOrder, Hero, Nation, OrderDraft, Outcome, Region, Resources, World } from "./types.js"

// ---- looking boats up ---------------------------------------------------------------------------------------------

export function boatName(boat: { id: number }): string {
  return `Boat ${boat.id}`
}

export function boatById(world: World, id: number | undefined): Boat | undefined {
  return id == null ? undefined : world.boats.find((boat) => boat.id === id)
}

/** A boat that has been finished and floats. Boats still being assembled exist, but cannot be given orders or be seen. */
export function isAfloat(boat: Boat): boolean {
  return boat.readyTick === undefined
}

export function afloatBoats(world: World): Boat[] {
  return world.boats.filter(isAfloat)
}

/** Workers, soldiers and farmers standing aboard (not counting workers away fishing). */
export function boatPeopleOf(boat: Pick<Boat, "workers" | "soldiers" | "farmers">): number {
  return boat.workers + boat.soldiers + boat.farmers
}

/**
 * Everyone a boat has to feed and is crewed by: its people, aboard or away, and a hero. A hero is not one of the people who
 * count towards a region or a nation, so it is left out everywhere else.
 */
export function boatOccupants(world: World, boat: Boat): number {
  return boatCrew(world, boat) + (heroAboard(world, boat.id) ? 1 : 0)
}

/** Everyone belonging to a boat: those standing aboard and those away from it fishing or quelling. */
export function boatCrew(world: World, boat: Boat): number {
  return boatPeopleOf(boat) + crewAway(world, boat.id)
}

/** Notes that `people` more came aboard from a region. Cargo alone adds nothing. */
function noteLoaded(boat: Boat, regionId: number, people: number): void {
  if (people <= 0) return
  boat.origins ??= []
  const known = boat.origins.find((origin) => origin.regionId === regionId)
  if (known) known.people += people
  else boat.origins.push({ regionId, people })
}

/**
 * How many of a boat's people count towards each region they set out from. A boat's people only ever leave all
 * together, but some may have been lost (to bandits, battle or the sea), so the survivors are taken from the
 * earliest loaded first. Anyone not accounted for (an old save, or soldiers who joined in a fight) counts to the
 * first region. Only regions still held by the boat's nation take them: a region that fell has no use for them.
 */
export function boatPeopleByRegion(world: World, boat: Boat): Map<number, number> {
  const crew = boatCrew(world, boat)
  const shares = new Map<number, number>()
  if (crew <= 0) return shares
  const origins = boat.origins?.length ? boat.origins : [{ regionId: boat.regionId, people: crew }]
  const recorded = origins.reduce((sum, origin) => sum + origin.people, 0)
  let lost = Math.max(0, recorded - crew)
  const kept = origins.map((origin) => ({ ...origin }))
  for (let i = kept.length - 1; i >= 0 && lost > 0; i -= 1) {
    const cut = Math.min(kept[i]!.people, lost)
    kept[i]!.people -= cut
    lost -= cut
  }
  if (recorded < crew) kept[0]!.people += crew - recorded
  for (const origin of kept) {
    if (origin.people <= 0) continue
    const home = world.regions.find((region) => region.id === origin.regionId)
    if (!home || !controls(world, boat.nationId, home)) continue
    shares.set(origin.regionId, (shares.get(origin.regionId) ?? 0) + origin.people)
  }
  return shares
}

/** Workers of a boat who are out fishing: still the boat's people, and still eating its food. */
export function fishingWorkers(world: World, boatId: number): number {
  let total = 0
  for (const order of world.orders) if (order.status === "active" && order.type === "fish" && order.boatId === boatId) total += order.lockedWorkers
  return total
}

/** People of a boat who are away on an order (fishing, quelling): still its people, and still eating its food. */
export function crewAway(world: World, boatId: number): number {
  return fishingWorkers(world, boatId) + quellingSoldiers(world, boatId)
}

/** The boat lying off a region's shores, if any. `except` leaves one boat out of the search. */
export function boatAt(world: World, regionId: number, except?: number): Boat | undefined {
  return world.boats.find((boat) => boat.regionId === regionId && boat.id !== except)
}

/** Whether a boat has an order under way, loading included. A boat takes one order at a time. */
export function boatBusy(world: World, boatId: number): boolean {
  return world.orders.some((order) => order.status === "active" && order.boatId === boatId)
}

export function boatConflictIntensity(world: World, boatId: number, kind: "riot" | "bandits"): number {
  let best = 0
  for (const conflict of world.conflicts) if (conflict.boatId === boatId && conflict.kind === kind) best = Math.max(best, conflict.intensity)
  return best
}

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message }
}

/** "5 workers, 2 soldiers and 10 food". */
function listOf(parts: [number, string][], last?: string): string {
  const shown = parts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`)
  if (last) shown.push(last)
  if (shown.length <= 1) return shown.join("")
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`
}

export function ownBoat(world: World, nation: Nation, id: number | undefined): { ok: true; boat: Boat } | { ok: false; message: string } {
  if (id == null) return fail("Say which boat, e.g. boat 3.")
  const boat = boatById(world, id)
  if (!boat) return fail(`There is no boat ${id}.`)
  if (boat.nationId !== nation.id) return fail(`${boatName(boat)} is not yours.`)
  if (!isAfloat(boat)) return fail(`${boatName(boat)} is still being assembled.`)
  if (boatBusy(world, boat.id)) return fail(`${boatName(boat)} already has an order in progress.`)
  return { ok: true, boat }
}

// ---- assemble ---------------------------------------------------------------------------------------------------

/** A count the player left out is 0. Anything else must be a whole number, not negative. */
function countOf(value: number | undefined, what: string): { ok: true; n: number } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, n: 0 }
  const n = whole(value)
  if (n == null || n < 0) return fail(`A boat takes a whole number of ${what}, not ${value}.`)
  return { ok: true, n }
}

export function acceptAssemble(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const region = findRegion(world, draft.targetRegionId)
  if (!region) return fail("Unknown region.")
  if (!controls(world, nation.id, region)) return fail(`${region.name} is not yours.`)
  if (region.terrain !== "coast") return fail(`Boats are assembled on the coast. ${region.name} is ${region.terrain}.`)

  const asked: { workers: number; soldiers: number; farmers: number } & Resources = { workers: 0, soldiers: 0, farmers: 0, food: 0, timber: 0, ore: 0, stone: 0 }
  const sources: [keyof typeof asked, number | undefined][] = [
    ["workers", draft.workers],
    ["soldiers", draft.soldiers],
    ["farmers", draft.farmers],
    ["food", draft.cargo?.food],
    ["timber", draft.cargo?.timber],
    ["ore", draft.cargo?.ore],
    ["stone", draft.cargo?.stone],
  ]
  for (const [key, value] of sources) {
    const checked = countOf(value, key)
    if (!checked.ok) return checked
    asked[key] = checked.n
  }
  let hero: Hero | undefined
  if (draft.hero) {
    const idle = idleHero(world, nation)
    if (!idle.ok) return idle
    hero = idle.hero
    if (hero.regionId !== region.id) return fail(`Your hero is in ${regionById(world, hero.regionId).name}, not ${region.name}.`)
  }
  // A boat of yours already lying off this shore is loaded further instead of a second one being built.
  const moored = boatAt(world, region.id)
  if (moored) {
    if (moored.nationId !== nation.id) return fail(`Another nation's boat lies off ${region.name}'s shores.`)
    if (!isAfloat(moored)) return fail(`${boatName(moored)} is still being assembled.`)
    if (boatBusy(world, moored.id)) return fail(`${boatName(moored)} already has an order in progress.`)
    if (asked.workers + asked.soldiers + asked.farmers + asked.food + asked.timber + asked.ore + asked.stone < 1 && !hero) return fail(`Say what to load onto ${boatName(moored)}.`)
  }
  // People already aboard count: a boat that has a crew can be sent more cargo alone.
  const aboard = (moored ? boatPeopleOf(moored) : 0) + (hero || (moored && heroAboard(world, moored.id)) ? 1 : 0)
  if (aboard + asked.workers + asked.soldiers + asked.farmers < 1) return fail("A boat needs at least 1 worker, soldier or farmer, or your hero, aboard.")
  if (region.workers < asked.workers) return fail(`${region.name} has ${region.workers} idle workers, not ${asked.workers}.`)
  if (region.soldiers < asked.soldiers) return fail(`${region.name} has ${region.soldiers} idle soldiers, not ${asked.soldiers}.`)
  if (region.farmers < asked.farmers) return fail(`${region.name} has ${region.farmers} farmers, not ${asked.farmers}.`)
  for (const kind of RESOURCE_KINDS) {
    if (region.resources[kind] < asked[kind]) return fail(`${region.name} has ${region.resources[kind]} ${kind}, not ${asked[kind]}.`)
  }

  // A captain standing in the region, about to go aboard or not, has the work done in half the time.
  const duration = hasAbility(heroOnDuty(world, region), "captain") ? shortenedTicks(ASSEMBLE_TICKS, 1, 2) : ASSEMBLE_TICKS
  const taken = listOf([
    [asked.workers, "workers"],
    [asked.soldiers, "soldiers"],
    [asked.farmers, "farmers"],
    [asked.food, "food"],
    [asked.timber, "timber"],
    [asked.ore, "ore"],
    [asked.stone, "stone"],
  ], hero ? "your hero" : undefined)
  region.workers -= asked.workers
  region.soldiers -= asked.soldiers
  region.farmers -= asked.farmers
  for (const kind of RESOURCE_KINDS) region.resources[kind] -= asked[kind]
  if (moored) {
    // Loading: it all goes aboard now, and the boat is tied up at the quay for the same 2 ticks it takes to build one.
    noteLoaded(moored, region.id, asked.workers + asked.soldiers + asked.farmers)
    moored.workers += asked.workers
    moored.farmers += asked.farmers
    addSoldiers(moored, asked.soldiers, region)
    for (const kind of RESOURCE_KINDS) moored.resources[kind] += asked[kind]
    const loading = pushOrder(world, {
      nationId: nation.id,
      type: "assemble",
      targetRegionId: region.id,
      fromRegionId: region.id,
      allyNationId: null,
      focus: null,
      unit: null,
      lockedWorkers: 0,
      lockedSoldiers: 0,
      training: moored.training,
      health: moored.health,
      morale: moored.morale,
      boatId: moored.id,
      duration,
    })
    if (hero) hero.boatId = moored.id
    const note = `Order accepted. Load ${boatName(moored)} at ${region.name} (region ${region.id}) with ${taken}. Duration ${duration} ticks. Finishes on tick ${loading.resolvesAtTick}. Slots ${used + 1}/${limit}.`
    pushLog(world, { tick: world.tick, audience: nation.id, text: note })
    return { ok: true, order: loading, message: note }
  }
  const boat: Boat = {
    id: world.nextBoatId++,
    nationId: nation.id,
    regionId: region.id,
    workers: asked.workers,
    soldiers: asked.soldiers,
    farmers: asked.farmers,
    resources: { food: asked.food, timber: asked.timber, ore: asked.ore, stone: asked.stone },
    training: region.training,
    health: region.health,
    morale: region.morale,
    readyTick: world.tick + duration,
    origins: [{ regionId: region.id, people: asked.workers + asked.soldiers + asked.farmers }],
  }
  world.boats.push(boat)
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "assemble",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: null,
    unit: null,
    lockedWorkers: 0,
    lockedSoldiers: 0,
    training: region.training,
    health: region.health,
    morale: region.morale,
    boatId: boat.id,
    duration,
  })
  if (hero) hero.boatId = boat.id
  const message = `Order accepted. Assemble ${boatName(boat)} at ${region.name} (region ${region.id}) with ${taken}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

export function resolveAssemble(world: World, order: GameOrder): Outcome {
  const boat = boatById(world, order.boatId)
  if (!boat) return finishBoatOrderLost(world, order)
  const region = regionById(world, boat.regionId)
  // A boat with no finishing tick was already afloat: this order only loaded more onto it.
  const loaded = boat.readyTick === undefined
  delete boat.readyTick
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "assemble",
    success: true,
    interrupted: false,
    numbers: { boatId: boat.id, regionId: region.id, workers: boat.workers, soldiers: boat.soldiers, farmers: boat.farmers, loaded: loaded ? 1 : 0, ...(heroAboard(world, boat.id) ? { hero: 1 } : {}) },
    names: { target: region.name },
  })
  record(world, outcome, order.nationId)
  return outcome
}

// ---- fish -------------------------------------------------------------------------------------------------------

export function acceptFish(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const found = ownBoat(world, nation, draft.boatId)
  if (!found.ok) return found
  const boat = found.boat
  const workers = whole(draft.workers)
  if (workers == null || workers < 1) return fail("Fish requires at least 1 worker.")
  if (boat.workers < workers) return fail(`${boatName(boat)} has ${boat.workers} idle workers, not ${workers}.`)
  const region = regionById(world, boat.regionId)
  // Fishing works like developing a farm, on the land the boat lies off.
  const duration = developDurationTicks(workers, farmQuality(region.farmability, region.temperature))
  boat.workers -= workers
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "fish",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: "farm",
    unit: "workers",
    lockedWorkers: workers,
    lockedSoldiers: 0,
    training: boat.training,
    health: boat.health,
    morale: boat.morale,
    boatId: boat.id,
    duration,
  })
  const message = `Order accepted. Fish from ${boatName(boat)} off ${region.name} (region ${region.id}) with ${workers} workers. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

export function resolveFish(world: World, order: GameOrder): Outcome {
  const boat = boatById(world, order.boatId)
  if (!boat || order.lockedWorkers <= 0) return finishBoatOrderLost(world, order)
  const region = regionById(world, boat.regionId)
  const nation = nationById(world, order.nationId)
  const workers = order.lockedWorkers
  const unrest = Math.max(boatConflictIntensity(world, boat.id, "riot"), boatConflictIntensity(world, boat.id, "bandits"))
  const yieldAmount = farmYieldAmount(workers, region.farmability, region.temperature, unrestOn(unrest))
  boat.resources.food += yieldAmount
  // A vassal's earnings are shared: half of them go to its victor.
  const lord = nation ? overlordOf(world, nation) : undefined
  const tribute = lord ? Math.floor(yieldAmount / 2) : 0
  if (nation) nation.wealth += yieldAmount - tribute
  if (lord) lord.wealth += tribute
  // The sea is not farmland: unlike a farm, fishing leaves the shore's farmability as it was.
  boat.workers += workers
  order.lockedWorkers = 0
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "fish",
    success: true,
    interrupted: false,
    numbers: {
      boatId: boat.id,
      regionId: region.id,
      workers,
      yield: yieldAmount,
      wealth: yieldAmount - tribute,
      ...(tribute > 0 ? { tribute } : {}),
      temperature: Math.round(region.temperature),
      farmabilityPct: Math.round(region.farmability * 100),
      unrest: unrestOn(unrest),
    },
    names: { target: region.name, ...(tribute > 0 && lord ? { ally: lord.name } : {}) },
  })
  record(world, outcome, order.nationId)
  return outcome
}

// ---- sail -------------------------------------------------------------------------------------------------------

export function acceptSail(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const found = ownBoat(world, nation, draft.boatId)
  if (!found.ok) return found
  const boat = found.boat
  const dest = findRegion(world, draft.targetRegionId)
  if (!dest) return fail("Unknown region.")
  const from = regionById(world, boat.regionId)
  if (dest.id === from.id) return fail(`${boatName(boat)} already lies off ${dest.name}.`)
  const there = boatAt(world, dest.id, boat.id)
  if (there) {
    const owner = nationById(world, there.nationId)
    if (there.nationId === nation.id) return fail(`${boatName(there)} of yours already lies off ${dest.name}.`)
    // Boats only fight boats of a nation at war with theirs.
    if (!atWar(world, nation.id, there.nationId)) return fail(`${owner?.name ?? "Another nation"} has a boat off ${dest.name}, and you are not at war with them. Choose other waters.`)
  }
  const length = seaPathLength(world.regions, from.id, dest.id)
  if (length == null) return fail(`There is no way by sea from ${from.name} to ${dest.name}.`)
  const usual = sailDuration(length)
  const duration = hasAbility(heroAboard(world, boat.id)?.hero, "captain") ? shortenedTicks(usual, 1, 2) : usual
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "sail",
    targetRegionId: dest.id,
    fromRegionId: from.id,
    allyNationId: null,
    focus: null,
    unit: null,
    lockedWorkers: 0,
    lockedSoldiers: 0,
    training: boat.training,
    health: boat.health,
    morale: boat.morale,
    boatId: boat.id,
    duration,
  })
  const message = `Order accepted. Sail ${boatName(boat)} from ${from.name} (region ${from.id}) to the shores of ${dest.name} (region ${dest.id}). Path length ${Math.round(length)}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

/** Boats fight on the water off a shore: no terrain bonus, no fortification, but the weather there still counts against the attacker. */
function fightBoats(attacker: Boat, defender: Boat, weather: Region["condition"]): BattleCalc {
  const calc = battleOutcome({
    attackers: attacker.soldiers,
    attackerTraining: attacker.training,
    attackerHealth: attacker.health,
    attackerMorale: attacker.morale,
    defenders: defender.soldiers,
    defenderTraining: defender.training,
    defenderHealth: defender.health,
    defenderMorale: defender.morale,
    terrain: "coast",
    weather,
    defense: 0,
  })
  defender.soldiers = Math.max(0, defender.soldiers - calc.defenderLosses)
  attacker.soldiers = calc.survivors
  return calc
}

/**
 * Where a boat turned away from a shore puts in instead: the region nearest the destination, on the route it sailed, that
 * has no boat off it. The start does not count, and nor does the destination. Undefined when every shore on the way is
 * taken, in which case the boat stays where it set out from.
 */
function lastFreeShore(world: World, boat: Boat, dest: Region): Region | undefined {
  const sailed = seaRoute(world.regions, boat.regionId, dest.id)
  if (!sailed) return undefined
  const between = sailed.route.slice(1, -1)
  for (let i = between.length - 1; i >= 0; i--) {
    const region = findRegion(world, between[i]!)
    if (region && !boatAt(world, region.id, boat.id)) return region
  }
  return undefined
}

/** Orders of a boat driven from its shore end, and the crew who were away on them come back aboard. Returns what was ended. */
function recallCrew(world: World, boat: Boat): string {
  let ended = ""
  for (const order of world.orders) {
    if (order.status !== "active" || order.boatId !== boat.id) continue
    ended += ` Its order (${orderText(world, order)}) is called off.`
    boat.workers += order.lockedWorkers
    addSoldiers(boat, order.lockedSoldiers, order)
    order.lockedWorkers = 0
    order.lockedSoldiers = 0
    order.status = "interrupted"
  }
  return ended
}

/**
 * A beaten boat with a hero aboard does not go down: it is driven to the nearest region beside the one it lay off, by path or
 * by sea link, whose shore no boat holds and no enemy owns. Everyone and everything still aboard goes with it, and its orders
 * end. Returns false if there is no such shore.
 */
function driveOff(world: World, boat: Boat, from: Region): boolean {
  const open = [...new Set([...from.neighbors, ...(from.seaNeighbors ?? [])])]
    .map((id) => regionById(world, id))
    .filter((region) => !boatAt(world, region.id, boat.id) && !(region.ownerId && atWar(world, boat.nationId, region.ownerId)))
    .sort((a, b) => pathLength(from, a) - pathLength(from, b) || a.id - b.id)
  const refuge = open[0]
  if (!refuge) return false
  const ended = recallCrew(world, boat)
  // One caught while still being assembled puts to sea as it is.
  delete boat.readyTick
  boat.regionId = refuge.id
  pushLog(world, {
    tick: world.tick,
    audience: boat.nationId,
    text: `${boatName(boat)} was beaten off ${from.name} (region ${from.id}), but with your hero aboard it got away to the shores of ${refuge.name} (region ${refuge.id}).${ended}`,
    numbers: { boatId: boat.id, regionId: refuge.id },
  })
  return true
}

export function resolveSail(world: World, order: GameOrder): Outcome {
  const boat = boatById(world, order.boatId)
  const dest = findRegion(world, order.targetRegionId)
  if (!boat || !dest) return finishBoatOrderLost(world, order)
  const from = regionById(world, boat.regionId)
  const there = boatAt(world, dest.id, boat.id)
  let calc: BattleCalc | undefined
  let blocked = false
  if (there) {
    if (there.nationId === boat.nationId || !atWar(world, boat.nationId, there.nationId)) blocked = true
    else calc = fightBoats(boat, there, dest.condition)
  }
  // A shore taken by a boat we cannot fight: the boat puts in at the last free shore on the route it took, if there is one.
  const stop = blocked ? lastFreeShore(world, boat, dest) : undefined
  if (stop) boat.regionId = stop.id
  const arrived = !blocked && (calc === undefined || calc.success)
  let escaped = false
  if (arrived) {
    boat.regionId = dest.id
    const saved = there && calc?.success ? heroAboard(world, there.id) : undefined
    if (there && saved && driveOff(world, there, dest)) escaped = true
    else if (there && calc?.success) {
      // The beaten boat goes down with everyone and everything aboard.
      if (saved) loseHero(world, saved.nation, `${boatName(there)} was beaten with no shore to flee to, and your hero went down with it.`)
      world.boats = world.boats.filter((item) => item.id !== there.id)
      pushLog(world, {
        tick: world.tick,
        audience: there.nationId,
        text: `${boatName(there)} was sunk off ${dest.name} (region ${dest.id}).`,
        numbers: { boatId: there.id, regionId: dest.id },
      })
    }
  }
  order.status = blocked ? "interrupted" : "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "sail",
    success: arrived,
    interrupted: blocked,
    numbers: {
      boatId: boat.id,
      fromRegionId: from.id,
      regionId: dest.id,
      fought: calc ? 1 : 0,
      attackerLosses: calc?.attackerLosses ?? 0,
      defenderLosses: calc?.defenderLosses ?? 0,
      survivors: calc?.survivors ?? boat.soldiers,
      ...(stop ? { stoppedAtRegionId: stop.id } : {}),
      ...(escaped ? { escaped: 1 } : {}),
    },
    names: { target: dest.name, from: from.name, ...(stop ? { stop: stop.name } : {}) },
  })
  record(world, outcome, calc ? "public" : order.nationId)
  return outcome
}

// ---- land -------------------------------------------------------------------------------------------------------

/** Why a boat's people and goods cannot come ashore at one of the nation's own regions, or null if they can. */
function noRoomAshore(world: World, region: Region, boat: Boat): string | null {
  const people = boatPeopleOf(boat)
  // The boat's own people already count towards the region they set out from, so they are left out of the reckoning.
  const room = region.popMax - (populationOf(region) + (reservedHeadcount(world, boat.id).get(region.id) ?? 0))
  if (people > room) {
    return room > 0
      ? `${region.name} has room for only ${room} more people (population max ${region.popMax}), and ${boatName(boat)} carries ${people}.`
      : `${region.name} is full (population max ${region.popMax}).`
  }
  return null
}

export function acceptLand(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const found = ownBoat(world, nation, draft.boatId)
  if (!found.ok) return found
  const boat = found.boat
  const region = regionById(world, boat.regionId)
  if (region.terrain !== "coast") return fail(`${boatName(boat)} is not on the shores of a coast region. ${region.name} is ${region.terrain}.`)
  if (controls(world, nation.id, region)) {
    const crowded = noRoomAshore(world, region, boat)
    if (crowded) return fail(crowded)
  } else {
    if (isVassal(nation)) return fail(`${nation.name} is a vassal and cannot attack regions, so ${boatName(boat)} cannot land on ${region.name}'s shore.`)
    if (boat.soldiers < 1 && !heroAboard(world, boat.id)) return fail(`${region.name} is not yours, so landing there is an attack, and ${boatName(boat)} has no soldiers.`)
    // Landing on another nation's shore is an attack, so it needs a war declared on that nation.
    const notAtWar = warRequiredReason(world, nation.id, region)
    if (notAtWar) return fail(notAtWar)
  }
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "land",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: null,
    unit: null,
    lockedWorkers: 0,
    lockedSoldiers: 0,
    training: boat.training,
    health: boat.health,
    morale: boat.morale,
    boatId: boat.id,
    duration: LAND_TICKS,
  })
  const hostile = !controls(world, nation.id, region)
  const message = `Order accepted. Land ${boatName(boat)} at ${region.name} (region ${region.id})${hostile ? ` as an attack with ${boat.soldiers} soldiers${heroAboard(world, boat.id) ? " and your hero" : ""}` : ""}. Duration ${LAND_TICKS} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

export function resolveLand(world: World, order: GameOrder): Outcome {
  const boat = boatById(world, order.boatId)
  if (!boat) return finishBoatOrderLost(world, order)
  const region = regionById(world, boat.regionId)
  const base = { boatId: boat.id, regionId: region.id }
  const stop = (reason: string): Outcome => {
    order.status = "interrupted"
    const outcome = withSummary({
      orderId: order.id,
      nationId: order.nationId,
      type: "land",
      success: false,
      interrupted: true,
      numbers: { ...base, workers: boat.workers, soldiers: boat.soldiers, farmers: boat.farmers, blocked: 1 },
      names: { target: region.name, focus: reason },
    })
    record(world, outcome, order.nationId)
    return outcome
  }
  if (region.terrain !== "coast") return stop("it is not a coast region")
  const passenger = heroAboard(world, boat.id)

  if (controls(world, order.nationId, region)) {
    const crowded = noRoomAshore(world, region, boat)
    if (crowded) return stop(crowded)
    const landed = { workers: boat.workers, soldiers: boat.soldiers, farmers: boat.farmers }
    region.workers += boat.workers
    region.farmers += boat.farmers
    addSoldiers(region, boat.soldiers, boat)
    for (const kind of RESOURCE_KINDS) region.resources[kind] += boat.resources[kind]
    world.boats = world.boats.filter((item) => item.id !== boat.id)
    order.status = "resolved"
    const outcome = withSummary({
      orderId: order.id,
      nationId: order.nationId,
      type: "land",
      success: true,
      interrupted: false,
      numbers: { ...base, ...landed, attack: 0, ...(passenger ? { hero: 1 } : {}) },
      names: { target: region.name },
    })
    record(world, outcome, order.nationId)
    if (passenger) {
      settleHero(passenger.hero, region)
      enterRegion(world, passenger.nation, passenger.hero, region)
    }
    return outcome
  }

  // Not the nation's land (it never was, or it was lost while the boat waited): coming ashore is an attack.
  if (isVassal(nationById(world, order.nationId) ?? { vassalOf: undefined })) return stop("a vassal cannot attack")
  if (boat.soldiers < 1 && !passenger) return stop("it is not yours and no soldiers are aboard")
  if (warRequiredReason(world, order.nationId, region)) return stop("its owner is not at war with you")
  const attackers = boat.soldiers
  const { calc, loot } = assaultRegion(
    world,
    { nationId: order.nationId, soldiers: attackers, training: boat.training, health: boat.health, morale: boat.morale, ...(passenger ? { hero: passenger.hero } : {}) },
    region,
  )
  const landed = { workers: boat.workers, soldiers: calc.survivors, farmers: boat.farmers }
  if (calc.success) {
    // The garrison is already the survivors. Everyone else and everything aboard comes ashore behind them.
    region.workers += boat.workers
    region.farmers += boat.farmers
    for (const kind of RESOURCE_KINDS) region.resources[kind] += boat.resources[kind]
    world.boats = world.boats.filter((item) => item.id !== boat.id)
  } else {
    boat.soldiers = calc.survivors
  }
  order.status = "resolved"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "land",
    success: calc.success,
    interrupted: false,
    numbers: { ...base, ...landed, attack: 1, attackerLosses: calc.attackerLosses, defenderLosses: calc.defenderLosses, survivors: calc.survivors, loot, ...(passenger ? { hero: 1 } : {}) },
    names: { target: region.name },
  })
  record(world, outcome, "public")
  if (passenger) finishHeroLanding(world, order, passenger.nation, passenger.hero, region, calc.success)
  return outcome
}

/**
 * A hero that stormed a shore: ashore after a win (even an archer, since its boat is gone), or still aboard after a defeat,
 * perhaps wounded.
 */
function finishHeroLanding(world: World, order: GameOrder, nation: Nation, hero: Hero, region: Region, won: boolean): void {
  if (won) {
    settleHero(hero, region)
    pushLog(world, { tick: world.tick, audience: nation.id, text: `Your hero took ${region.name} and now stands there.` })
    enterRegion(world, nation, hero, region)
    return
  }
  const { before, after } = riskWound(world, hero, order.id)
  const how = after < before ? `was wounded in the failed landing at ${region.name} (power ${before} to ${after})` : `came through the failed landing at ${region.name} unhurt`
  pushLog(world, { tick: world.tick, audience: nation.id, text: `Your hero ${how} and is still aboard Boat ${order.boatId}.` })
}

// ---- a boat that is gone -----------------------------------------------------------------------------------------

/** An order for a boat that has been sunk or abandoned ends, and anything it was holding is lost with the boat. */
export function finishBoatOrderLost(world: World, order: GameOrder): Outcome {
  const lost = order.lockedWorkers + order.lockedSoldiers
  order.lockedWorkers = 0
  order.lockedSoldiers = 0
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: order.type,
    success: false,
    interrupted: true,
    numbers: { boatId: order.boatId ?? -1, regionId: order.targetRegionId, lost, gone: 1 },
    names: { target: findRegion(world, order.targetRegionId)?.name ?? "the shore" },
  })
  record(world, outcome, order.nationId)
  return outcome
}

// ---- life aboard ------------------------------------------------------------------------------------------------

/** Everyone aboard eats (the boat's people never multiply), and a boat with no food left loses morale. */
export function feedBoats(world: World, hungry?: HungerAtStart): void {
  for (const boat of afloatBoats(world)) {
    // A boat that began the tick with no food loses 3 to 6 health, the same as a region.
    if (hungry ? hungry.boats.has(boat.id) : boat.resources.food <= 0) {
      boat.health = clamp(boat.health - hungerHealthLoss(hashRandom(world.seed, world.tick, `hunger:b${boat.id}`)), 0, 100)
    }
    const people = boatOccupants(world, boat)
    boat.resources.food -= Math.min(boat.resources.food, foodUpkeep(people))
    if (boat.resources.food <= 0) boat.morale = Math.max(0, boat.morale - STARVATION_MORALE_LOSS)
  }
}

function describePlace(world: World, boat: Boat): string {
  const region = world.regions.find((item) => item.id === boat.regionId)
  return `${boatName(boat)} (off ${region?.name ?? "the coast"}, region ${boat.regionId})`
}

/** Bandits and riots can start aboard a boat on the same terms as in a region. */
export function spawnBoatThreats(world: World): void {
  for (const boat of afloatBoats(world)) {
    const hasBandits = world.conflicts.some((conflict) => conflict.kind === "bandits" && conflict.boatId === boat.id)
    const hasRiot = world.conflicts.some((conflict) => conflict.kind === "riot" && conflict.boatId === boat.id)
    const people = boat.workers + boat.farmers
    if (!hasBandits && people >= UNREST_MIN_PEOPLE && hashRandom(world.seed, world.tick, `bandit:b${boat.id}`) < banditChance(boat.soldiers)) {
      world.conflicts.push({ id: `c${world.nextId++}`, kind: "bandits", regionId: -1, boatId: boat.id, intensity: 28 })
      pushLog(world, {
        tick: world.tick,
        audience: "public",
        text: `Bandits appear aboard ${describePlace(world, boat)}. Intensity 28.`,
        numbers: { boatId: boat.id, regionId: boat.regionId, intensity: 28 },
      })
    }
    if (!hasRiot && people >= UNREST_MIN_PEOPLE && boat.morale < RIOT_MORALE_BELOW && hashRandom(world.seed, world.tick, `riot:b${boat.id}`) < 0.08) {
      world.conflicts.push({ id: `c${world.nextId++}`, kind: "riot", regionId: -1, boatId: boat.id, intensity: 36 })
      pushLog(world, {
        tick: world.tick,
        audience: "public",
        text: `A riot starts aboard ${describePlace(world, boat)}. Morale ${boat.morale}. Intensity 36.`,
        numbers: { boatId: boat.id, regionId: boat.regionId, morale: boat.morale, intensity: 36 },
      })
    }
  }
}

/** One tick of a conflict aboard a boat, with the same rules as the matching conflict in a region. */
export function pressureBoatConflict(world: World, conflict: { kind: "bandits" | "riot"; boatId?: number; intensity: number }): void {
  const boat = boatById(world, conflict.boatId)
  if (!boat || !isAfloat(boat)) {
    conflict.intensity = 0
    return
  }
  const place = describePlace(world, boat)
  if (conflict.kind === "bandits") {
    // Each tick bandits take 1 to 5 of one thing the boat holds.
    const held = RESOURCE_KINDS.filter((kind) => boat.resources[kind] > 0)
    if (held.length > 0) {
      const kind = held[Math.min(held.length - 1, Math.floor(hashRandom(world.seed, world.tick, `bandit-res:b${boat.id}`) * held.length))]!
      const wanted = 1 + Math.floor(hashRandom(world.seed, world.tick, `bandit-amt:b${boat.id}`) * BANDIT_STEAL_MAX)
      const taken = Math.min(wanted, boat.resources[kind])
      boat.resources[kind] -= taken
      pushLog(world, { tick: world.tick, audience: boat.nationId, text: `Bandits aboard ${place} steal ${taken} ${kind}.`, numbers: { boatId: boat.id, taken } })
    }
    if (conflict.intensity >= 45 && hashRandom(world.seed, world.tick, `bandit-bite:b${boat.id}`) < 0.5 && boat.workers > 0) boat.workers -= 1
    boat.morale = clamp(boat.morale - 2, 0, 100)
    conflict.intensity = Math.min(CONFLICT_INTENSITY_MAX, conflict.intensity + (boat.soldiers >= 6 ? -8 : 3))
    return
  }
  const hurt = 1 + Math.floor(hashRandom(world.seed, world.tick, `riot-hp:b${boat.id}`) * RIOT_HEALTH_LOSS_MAX)
  boat.health = clamp(boat.health - hurt, 0, 100)
  if (boat.soldiers > 0 && hashRandom(world.seed, world.tick, `riot-kill:b${boat.id}`) < RIOT_SOLDIER_KILL_CHANCE) {
    boat.soldiers -= 1
    boat.morale = clamp(boat.morale - SOLDIER_DEATH_MORALE_LOSS, 0, 100)
    pushLog(world, { tick: world.tick, audience: boat.nationId, text: `Rioters kill a soldier aboard ${place}.`, numbers: { boatId: boat.id, soldiers: boat.soldiers } })
  }
  conflict.intensity = Math.min(CONFLICT_INTENSITY_MAX, conflict.intensity + (boat.morale >= 50 ? -6 : 2))
}

/** Calm mends morale and health aboard, on the rules of a region: bandits stop both, a riot stops only health, and no food stops both. */
export function recoverBoats(world: World, hungry?: HungerAtStart): void {
  for (const boat of afloatBoats(world)) {
    const fed = hungry ? !hungry.boats.has(boat.id) : boat.resources.food > 0
    const bandits = world.conflicts.some((conflict) => conflict.boatId === boat.id && conflict.kind === "bandits")
    const riot = world.conflicts.some((conflict) => conflict.boatId === boat.id && conflict.kind === "riot")
    if (!bandits && boat.morale < 70 && boat.resources.food > 0) boat.morale = Math.min(70, boat.morale + 1)
    if (fed && !bandits && !riot && boat.health < 80) boat.health = Math.min(80, boat.health + 1)
  }
}

/** A boat with nobody left aboard (or away fishing for it), and no hero, is abandoned and drifts off, taking its cargo. */
export function reapBoats(world: World): void {
  const drifting = afloatBoats(world).filter((boat) => boatOccupants(world, boat) <= 0)
  if (drifting.length === 0) return
  for (const boat of drifting) {
    pushLog(world, {
      tick: world.tick,
      audience: boat.nationId,
      text: `${describePlace(world, boat)} has no one left aboard and drifts away.`,
      numbers: { boatId: boat.id, regionId: boat.regionId },
    })
  }
  const gone = new Set(drifting.map((boat) => boat.id))
  world.boats = world.boats.filter((boat) => !gone.has(boat.id))
  world.conflicts = world.conflicts.filter((conflict) => conflict.boatId === undefined || !gone.has(conflict.boatId))
}
