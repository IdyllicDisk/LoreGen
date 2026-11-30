import { withSummary } from "./describe.js"
import {
  allianceStrengthValue,
  battleOutcome,
  developDurationTicks,
  EXTRACT_PRICE,
  extractYieldAmount,
  farmQuality,
  farmYieldAmount,
  movementCost,
  slotLimit,
  travelDuration,
  unrestOn,
  weatherPacePercent,
} from "./formulas.js"
import { findRegion, nationById, pushLog, regionById } from "./map.js"
import type { DevelopFocus, GameOrder, Nation, OrderDraft, Outcome, Region, World } from "./types.js"

export type AcceptResult =
  | { ok: true; order: GameOrder; message: string }
  | { ok: false; message: string }

const FOCUS: DevelopFocus[] = ["farm", "timber", "ore", "stone"]

export function slotsUsed(world: World, nationId: string): number {
  return world.orders.filter((order) => order.nationId === nationId && order.status === "active").length
}

export function nationSize(world: World, nationId: string): { regions: number; population: number } {
  let regions = 0
  let population = 0
  for (const region of world.regions) {
    if (region.ownerId !== nationId) continue
    regions += 1
    population += region.workers + region.soldiers
  }
  for (const order of world.orders) {
    if (order.nationId === nationId && order.status === "active") {
      population += order.lockedWorkers + order.lockedSoldiers
    }
  }
  return { regions, population }
}

export function atWar(world: World, a: string, b: string): boolean {
  return world.conflicts.some(
    (conflict) =>
      (conflict.kind === "war" || conflict.kind === "skirmish") &&
      ((conflict.attackerId === a && conflict.defenderId === b) ||
        (conflict.attackerId === b && conflict.defenderId === a)),
  )
}

export function acceptOrder(world: World, nationId: string, draft: OrderDraft): AcceptResult {
  const nation = nationById(world, nationId)
  if (!nation) return { ok: false, message: "Unknown nation." }
  const limit = slotLimit(nation.skill)
  const used = slotsUsed(world, nationId)
  if (used >= limit) {
    return { ok: false, message: `No free action slot. ${used}/${limit} are already in progress. Skill ${nation.skill} allows ${limit}.` }
  }

  if (draft.type === "develop") return acceptDevelop(world, nation, draft, used, limit)
  if (draft.type === "move") return acceptMove(world, nation, draft, used, limit)
  if (draft.type === "attack") return acceptAttack(world, nation, draft, used, limit)
  return acceptAlliance(world, nation, draft, used, limit)
}

function acceptDevelop(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const focus = draft.focus
  if (!focus || !FOCUS.includes(focus)) return { ok: false, message: "Develop requires a focus: farm, timber, ore, or stone." }
  const workers = whole(draft.workers)
  if (workers == null || workers < 1) return { ok: false, message: "Develop requires at least 1 worker." }
  const region = findRegion(world, draft.targetRegionId)
  if (!region) return { ok: false, message: "Unknown region." }
  if (region.ownerId !== nation.id) return { ok: false, message: `${region.name} is not yours.` }
  if (region.workers < workers) {
    return { ok: false, message: `${region.name} has ${region.workers} idle workers, not ${workers}.` }
  }
  if (focus !== "farm" && region.resources[focus] <= 0) {
    return { ok: false, message: `${region.name} has no ${focus} left to extract.` }
  }
  const quality = focus === "farm" ? farmQuality(region.farmability, region.temperature) : Math.max(1, Math.round(region.resources[focus]))
  const duration = developDurationTicks(workers, quality)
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

function acceptMove(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const unit = draft.unit
  if (unit !== "workers" && unit !== "soldiers") {
    return { ok: false, message: "Move requires workers or soldiers." }
  }
  const count = whole(unit === "workers" ? draft.workers : draft.soldiers)
  if (count == null || count < 1) return { ok: false, message: "Move requires a count of at least 1." }
  if (draft.fromRegionId == null) return { ok: false, message: "Move requires an origin region." }
  const from = findRegion(world, draft.fromRegionId)
  const to = findRegion(world, draft.targetRegionId)
  if (!from || !to) return { ok: false, message: "Unknown region." }
  if (from.ownerId !== nation.id || to.ownerId !== nation.id) {
    return { ok: false, message: "Move only travels between regions you own. Use attack to enter foreign land." }
  }
  const available = unit === "workers" ? from.workers : from.soldiers
  if (available < count) return { ok: false, message: `${from.name} has ${available} idle ${unit}, not ${count}.` }
  const cost = movementCost(world.regions, from.id, to.id, nation.id, false)
  if (cost == null) return { ok: false, message: `No owned route from ${from.name} to ${to.name}.` }
  const duration = travelDuration(cost, from.training, harshest(from.condition, to.condition), unit)
  if (unit === "workers") from.workers -= count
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
    training: from.training,
    health: from.health,
    morale: from.morale,
    duration,
  })
  const message = `Order accepted. Move ${count} ${unit} from ${from.name} (region ${from.id}) to ${to.name} (region ${to.id}). Path cost ${cost}. Weather pace ${weatherPacePercent(harshest(from.condition, to.condition))}%. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function acceptAttack(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const soldiers = whole(draft.soldiers)
  if (soldiers == null || soldiers < 1) return { ok: false, message: "Attack requires at least 1 soldier." }
  const target = findRegion(world, draft.targetRegionId)
  if (!target) return { ok: false, message: "Unknown region." }
  if (target.ownerId === nation.id) return { ok: false, message: `${target.name} is already yours.` }
  const fromId = draft.fromRegionId ?? chooseFromRegion(world, nation.id, target.id, soldiers)
  if (fromId == null) {
    return { ok: false, message: `No owned region has ${soldiers} soldiers and a route into ${target.name}.` }
  }
  const from = findRegion(world, fromId)
  if (!from || from.ownerId !== nation.id) return { ok: false, message: "The attack must start from a region you own." }
  if (from.soldiers < soldiers) return { ok: false, message: `${from.name} has ${from.soldiers} idle soldiers, not ${soldiers}.` }
  const cost = movementCost(world.regions, from.id, target.id, nation.id, true)
  if (cost == null) return { ok: false, message: `No route from ${from.name} to ${target.name} through your land.` }
  const duration = travelDuration(cost, from.training, harshest(from.condition, target.condition), "soldiers")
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
    training: from.training,
    health: from.health,
    morale: from.morale,
    duration,
  })
  const message = `Order accepted. Attack ${target.name} (region ${target.id}) from ${from.name} (region ${from.id}) with ${soldiers} soldiers. Path cost ${cost}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

function acceptAlliance(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  if (!draft.allyNationId) return { ok: false, message: "Alliance requires another nation." }
  const other = nationById(world, draft.allyNationId)
  if (!other) return { ok: false, message: "Unknown nation." }
  if (other.id === nation.id) return { ok: false, message: "You cannot ally with yourself." }
  if (atWar(world, nation.id, other.id)) return { ok: false, message: `You are still in conflict with ${other.name}.` }
  const duration = 4
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "alliance",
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
  })
  const message = `Order accepted. Alliance talks with ${other.name}. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

export function chooseFromRegion(world: World, nationId: string, targetId: number, soldiersNeeded: number): number | null {
  let best: { id: number; soldiers: number; cost: number } | null = null
  for (const region of world.regions) {
    if (region.ownerId !== nationId || region.soldiers < soldiersNeeded) continue
    const cost = movementCost(world.regions, region.id, targetId, nationId, true)
    if (cost == null) continue
    if (!best || region.soldiers > best.soldiers || (region.soldiers === best.soldiers && cost < best.cost) || (region.soldiers === best.soldiers && cost === best.cost && region.id < best.id)) {
      best = { id: region.id, soldiers: region.soldiers, cost }
    }
  }
  return best?.id ?? null
}

function pushOrder(world: World, fields: Omit<GameOrder, "id" | "status" | "startedTick" | "resolvesAtTick">): GameOrder {
  const order: GameOrder = {
    ...fields,
    id: `o${world.nextId++}`,
    status: "active",
    startedTick: world.tick,
    resolvesAtTick: world.tick + fields.duration,
  }
  world.orders.push(order)
  return order
}

export function interruptBrokenOrders(world: World): Outcome[] {
  const outcomes: Outcome[] = []
  for (const order of world.orders) {
    if (order.status !== "active") continue
    if (order.type === "develop") {
      const region = findRegion(world, order.targetRegionId)
      if (!region || region.ownerId !== order.nationId) {
        outcomes.push(finishDevelopInterrupt(world, order, 0))
        continue
      }
      const riot = conflictIntensity(world, region.id, "riot")
      if (riot >= 60) outcomes.push(finishDevelopInterrupt(world, order, 0.5))
      else if (order.lockedWorkers <= 0) outcomes.push(finishDevelopInterrupt(world, order, 0))
    } else if (order.type === "move") {
      const dest = findRegion(world, order.targetRegionId)
      if (!dest || dest.ownerId !== order.nationId) outcomes.push(finishMoveInterrupt(world, order))
    } else if (order.type === "attack" && order.lockedSoldiers <= 0) {
      outcomes.push(finishAttackInterrupt(world, order))
    } else if (order.type === "alliance") {
      const other = order.allyNationId ? nationById(world, order.allyNationId) : undefined
      if (!other || atWar(world, order.nationId, other.id)) outcomes.push(finishAlliance(world, order, false))
    }
  }
  return outcomes
}

export function resolveDueOrders(world: World): Outcome[] {
  const due = world.orders
    .filter((order) => order.status === "active" && order.resolvesAtTick <= world.tick)
    .sort((a, b) => priority(a.type) - priority(b.type) || a.id.localeCompare(b.id))
  const outcomes: Outcome[] = []
  for (const order of due) {
    if (order.status !== "active") continue
    if (order.type === "attack") outcomes.push(resolveAttack(world, order))
    else if (order.type === "move") outcomes.push(resolveMove(world, order))
    else if (order.type === "alliance") outcomes.push(finishAlliance(world, order, true))
    else outcomes.push(resolveDevelop(world, order))
  }
  world.orders = world.orders.filter((order) => order.status === "active" || world.tick - order.resolvesAtTick < 30)
  return outcomes
}

function resolveDevelop(world: World, order: GameOrder): Outcome {
  const region = regionById(world, order.targetRegionId)
  const nation = nationById(world, order.nationId)
  if (!nation || region.ownerId !== nation.id || order.lockedWorkers <= 0) {
    return finishDevelopInterrupt(world, order, region.ownerId === order.nationId ? 0.5 : 0)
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
  } else {
    const richness = region.resources[focus]
    yieldAmount = Math.min(richness, extractYieldAmount(workers, richness, unrestOn(unrest)))
    region.resources[focus] = Math.max(0, richness - Math.ceil(yieldAmount / 2))
    wealth = yieldAmount * EXTRACT_PRICE[focus]
  }
  nation.wealth += wealth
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
      wealth,
      temperature: Math.round(region.temperature),
      farmabilityPct: Math.round(region.farmability * 100),
      unrest: unrestOn(unrest),
    },
    names: { target: region.name, focus },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function finishDevelopInterrupt(world: World, order: GameOrder, returnFraction: number): Outcome {
  const region = findRegion(world, order.targetRegionId)
  const returned = Math.floor(order.lockedWorkers * returnFraction)
  const lost = order.lockedWorkers - returned
  if (region && region.ownerId === order.nationId) region.workers += returned
  order.lockedWorkers = 0
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "develop",
    success: false,
    interrupted: true,
    numbers: { regionId: order.targetRegionId, returned, lost, workers: returned + lost },
    names: { target: region?.name ?? `region ${order.targetRegionId}`, focus: order.focus ?? "work" },
  })
  record(world, outcome, "public")
  return outcome
}

function resolveMove(world: World, order: GameOrder): Outcome {
  const dest = findRegion(world, order.targetRegionId)
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  if (!dest || dest.ownerId !== order.nationId) return finishMoveInterrupt(world, order)
  const count = order.lockedWorkers + order.lockedSoldiers
  if (order.unit === "soldiers") addSoldiers(dest, order.lockedSoldiers, order)
  else dest.workers += order.lockedWorkers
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
    },
    names: { target: dest.name, from: from?.name ?? "origin", focus: order.unit ?? "people" },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function finishMoveInterrupt(world: World, order: GameOrder): Outcome {
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  const dest = findRegion(world, order.targetRegionId)
  const count = order.lockedWorkers + order.lockedSoldiers
  let returned = 0
  if (from && from.ownerId === order.nationId) {
    returned = count
    if (order.unit === "soldiers") addSoldiers(from, order.lockedSoldiers, order)
    else from.workers += order.lockedWorkers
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
    },
    names: { target: dest?.name ?? "destination", from: from?.name ?? "origin", focus: order.unit ?? "people" },
  })
  record(world, outcome, order.nationId)
  return outcome
}

function resolveAttack(world: World, order: GameOrder): Outcome {
  const target = findRegion(world, order.targetRegionId)
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  if (!target || order.lockedSoldiers <= 0) return finishAttackInterrupt(world, order)
  const defender = target.ownerId ? nationById(world, target.ownerId) : undefined
  const calc = battleOutcome({
    attackers: order.lockedSoldiers,
    attackerTraining: order.training,
    attackerHealth: order.health,
    attackerMorale: order.morale,
    defenders: target.soldiers,
    defenderTraining: target.training,
    defenderHealth: target.health,
    defenderMorale: target.morale,
    terrain: target.terrain,
    weather: target.condition,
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
    const attacker = nationById(world, order.nationId)
    if (attacker) attacker.wealth += loot
    target.ownerId = order.nationId
    target.soldiers = calc.survivors
    target.training = order.training
    target.health = order.health
    target.morale = Math.max(8, order.morale - 15)
    const kind = order.lockedSoldiers >= 40 ? "war" : "skirmish"
    world.conflicts.push({
      id: `c${world.nextId++}`,
      kind,
      regionId: target.id,
      intensity: Math.max(15, Math.min(100, order.lockedSoldiers)),
      attackerId: order.nationId,
      defenderId: defender?.id ?? null,
    })
  } else {
    target.morale = Math.min(100, target.morale + 4)
    if (from && from.ownerId === order.nationId) addSoldiers(from, calc.survivors, order)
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
    },
    names: { target: target.name, from: from?.name ?? "origin" },
  })
  record(world, outcome, "public")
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

function finishAlliance(world: World, order: GameOrder, attempted: boolean): Outcome {
  const self = nationById(world, order.nationId)
  const other = order.allyNationId ? nationById(world, order.allyNationId) : undefined
  const failed = !attempted || !self || !other || atWar(world, self.id, other.id)
  order.status = failed ? "interrupted" : "resolved"
  if (failed || !self || !other) {
    const outcome = withSummary({
      orderId: order.id,
      nationId: order.nationId,
      type: "alliance",
      success: false,
      interrupted: true,
      numbers: { strength: 0, selfWealth: self?.wealth ?? 0, otherWealth: other?.wealth ?? 0, selfSize: 0, otherSize: 0, existing: 0 },
      names: { target: other?.name ?? "unknown", ally: other?.name ?? "unknown" },
    })
    record(world, outcome, order.nationId)
    return outcome
  }
  const existing = self.alliances.find((item) => item.nationId === other.id)?.strength ?? 0
  const selfSize = nationSize(world, self.id).regions
  const otherSize = nationSize(world, other.id).regions
  const strength = allianceStrengthValue(self.wealth, other.wealth, selfSize, otherSize, existing)
  setAlliance(self, other.id, strength)
  setAlliance(other, self.id, strength)
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "alliance",
    success: true,
    interrupted: false,
    numbers: {
      strength,
      selfWealth: self.wealth,
      otherWealth: other.wealth,
      selfSize,
      otherSize,
      existing,
    },
    names: { target: other.name, ally: other.name },
  })
  record(world, outcome, "public")
  return outcome
}

function setAlliance(nation: Nation, otherId: string, strength: number): void {
  nation.alliances = nation.alliances.filter((item) => item.nationId !== otherId)
  nation.alliances.push({ nationId: otherId, strength })
}

function addSoldiers(region: Region, arriving: number, order: GameOrder): void {
  if (arriving <= 0) return
  const existing = region.soldiers
  const total = existing + arriving
  region.training = Math.round((existing * region.training + arriving * order.training) / total)
  region.health = Math.round((existing * region.health + arriving * order.health) / total)
  region.morale = Math.round((existing * region.morale + arriving * order.morale) / total)
  region.soldiers = total
}

function record(world: World, outcome: Outcome, audience: "public" | string): void {
  pushLog(world, {
    tick: world.tick,
    audience,
    text: outcome.summary,
    numbers: outcome.numbers,
  })
}

function priority(type: GameOrder["type"]): number {
  if (type === "attack") return 0
  if (type === "move") return 1
  if (type === "alliance") return 2
  return 3
}

function whole(value: number | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null
  const n = Math.floor(value)
  return n === value ? n : null
}

function harshest(a: Region["condition"], b: Region["condition"]): Region["condition"] {
  const rank: Record<Region["condition"], number> = { clear: 0, rain: 1, heat: 1, snow: 2, storm: 2 }
  return rank[a] >= rank[b] ? a : b
}

export function conflictIntensity(world: World, regionId: number, kind: "riot" | "bandits" | "war" | "skirmish"): number {
  let best = 0
  for (const conflict of world.conflicts) {
    if (conflict.regionId === regionId && conflict.kind === kind) best = Math.max(best, conflict.intensity)
  }
  return best
}

/** Wildlife and raids reduce people already committed to a develop or march. */
export function injureCommitted(world: World, regionId: number, kind: "workers" | "soldiers"): void {
  for (const order of world.orders) {
    if (order.status !== "active") continue
    const located =
      order.targetRegionId === regionId ||
      order.fromRegionId === regionId ||
      (order.type === "attack" && order.targetRegionId === regionId)
    if (!located) continue
    if (kind === "workers" && order.lockedWorkers > 0) order.lockedWorkers -= 1
    if (kind === "soldiers" && order.lockedSoldiers > 0) order.lockedSoldiers -= 1
  }
}
