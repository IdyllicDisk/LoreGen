import { withSummary } from "./describe.js"
import { QUELL_INTENSITY_MAX, QUELL_INTENSITY_MIN, QUELL_MORALE_MAX, QUELL_MORALE_MIN, quellDurationTicks, quellSuccessChance } from "./formulas.js"
import { boatById, boatName, finishBoatOrderLost, ownBoat } from "./boats.js"
import { findRegion, pushLog, regionById } from "./map.js"
import { pushOrder, record, whole } from "./orders.js"
import { controls } from "./vassal.js"
import type { AcceptResult } from "./orders.js"
import { clamp, hashRandom } from "./rng.js"
import type { Conflict, GameOrder, Nation, OrderDraft, Outcome, World } from "./types.js"

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message }
}

/** The bandits and riots in a region (on land), or aboard a boat. */
function unrestIn(world: World, place: { regionId: number } | { boatId: number }): Conflict[] {
  return world.conflicts.filter((conflict) =>
    (conflict.kind === "bandits" || conflict.kind === "riot") && ("boatId" in place ? conflict.boatId === place.boatId : conflict.boatId === undefined && conflict.regionId === place.regionId),
  )
}

/** Soldiers of a boat who are away quelling unrest: still the boat's people, and still eating its food. */
export function quellingSoldiers(world: World, boatId: number): number {
  let total = 0
  for (const order of world.orders) if (order.status === "active" && order.type === "quell" && order.boatId === boatId) total += order.lockedSoldiers
  return total
}

/**
 * Quell: soldiers are sent against the bandits and riots of a region of yours, or aboard one of your boats. They are
 * away for a time that grows with their number, then return, having cut the intensity of every conflict there and
 * cost the place some morale.
 */
export function acceptQuell(world: World, nation: Nation, draft: OrderDraft, used: number, limit: number): AcceptResult {
  const count = whole(draft.soldiers)
  if (count == null || count < 1) return fail("Quell requires at least 1 soldier.")
  const duration = quellDurationTicks(count)

  if (draft.boatId != null) {
    const found = ownBoat(world, nation, draft.boatId)
    if (!found.ok) return found
    const boat = found.boat
    if (boat.soldiers < count) return fail(`${boatName(boat)} has ${boat.soldiers} idle soldiers, not ${count}.`)
    if (unrestIn(world, { boatId: boat.id }).length === 0) return fail(`There are no bandits or riot aboard ${boatName(boat)} to quell.`)
    const region = regionById(world, boat.regionId)
    boat.soldiers -= count
    const order = pushOrder(world, {
      nationId: nation.id,
      type: "quell",
      targetRegionId: region.id,
      fromRegionId: region.id,
      allyNationId: null,
      focus: null,
      unit: "soldiers",
      lockedWorkers: 0,
      lockedSoldiers: count,
      training: boat.training,
      health: boat.health,
      morale: boat.morale,
      boatId: boat.id,
      duration,
    })
    const message = `Order accepted. Quell unrest aboard ${boatName(boat)} off ${region.name} (region ${region.id}) with ${count} soldiers. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
    return finish(world, nation, order, message)
  }

  const region = findRegion(world, draft.targetRegionId)
  if (!region) return fail("Unknown region.")
  if (!controls(world, nation.id, region)) return fail(`${region.name} is not yours.`)
  if (region.soldiers < count) return fail(`${region.name} has ${region.soldiers} idle soldiers, not ${count}.`)
  if (unrestIn(world, { regionId: region.id }).length === 0) return fail(`There are no bandits or riot in ${region.name} to quell.`)
  region.soldiers -= count
  const order = pushOrder(world, {
    nationId: nation.id,
    type: "quell",
    targetRegionId: region.id,
    fromRegionId: region.id,
    allyNationId: null,
    focus: null,
    unit: "soldiers",
    lockedWorkers: 0,
    lockedSoldiers: count,
    training: region.training,
    health: region.health,
    morale: region.morale,
    duration,
  })
  const message = `Order accepted. Quell unrest at ${region.name} (region ${region.id}) with ${count} soldiers. Duration ${duration} ticks. Finishes on tick ${order.resolvesAtTick}. Slots ${used + 1}/${limit}.`
  return finish(world, nation, order, message)
}

function finish(world: World, nation: Nation, order: GameOrder, message: string): AcceptResult {
  pushLog(world, { tick: world.tick, audience: nation.id, text: message })
  return { ok: true, order, message }
}

export function resolveQuell(world: World, order: GameOrder): Outcome {
  const boat = order.boatId != null ? boatById(world, order.boatId) : undefined
  if (order.boatId != null && (!boat || order.lockedSoldiers <= 0)) return finishBoatOrderLost(world, order)
  const region = findRegion(world, order.targetRegionId)
  if (order.boatId == null && (!region || !controls(world, order.nationId, region) || order.lockedSoldiers <= 0)) return finishQuellLost(world, order)

  const soldiers = order.lockedSoldiers
  const place = boat ?? region!
  const conflicts = unrestIn(world, boat ? { boatId: boat.id } : { regionId: region!.id })
  let cut = 0
  let moraleLoss = 0
  let failed = false
  if (conflicts.length > 0) {
    // 10% for each soldier: ten or more cannot fail. A failure still costs the morale, but cuts nothing.
    failed = hashRandom(world.seed, world.tick, `quell-win:${order.id}`) >= quellSuccessChance(soldiers)
    const span = QUELL_INTENSITY_MAX - QUELL_INTENSITY_MIN + 1
    if (!failed) cut = QUELL_INTENSITY_MIN + Math.floor(hashRandom(world.seed, world.tick, `quell-cut:${order.id}`) * span)
    moraleLoss = QUELL_MORALE_MIN + Math.floor(hashRandom(world.seed, world.tick, `quell-morale:${order.id}`) * (QUELL_MORALE_MAX - QUELL_MORALE_MIN + 1))
    for (const conflict of conflicts) conflict.intensity = Math.max(0, conflict.intensity - cut)
    place.morale = clamp(place.morale - moraleLoss, 0, 100)
    // A conflict cut to nothing is over now, not at the next tick's pressure.
    world.conflicts = world.conflicts.filter((conflict) => conflict.intensity > 0)
  }
  place.soldiers += soldiers
  order.lockedSoldiers = 0
  order.status = "resolved"
  const left = (kind: "bandits" | "riot"): number => Math.max(0, ...conflicts.filter((conflict) => conflict.kind === kind).map((conflict) => conflict.intensity))
  const numbers: Record<string, number> = {
    regionId: order.targetRegionId,
    soldiers,
    cut,
    morale: moraleLoss,
    bandits: left("bandits"),
    riot: left("riot"),
    none: conflicts.length === 0 ? 1 : 0,
    failed: failed ? 1 : 0,
    hadBandits: conflicts.some((conflict) => conflict.kind === "bandits") ? 1 : 0,
    hadRiot: conflicts.some((conflict) => conflict.kind === "riot") ? 1 : 0,
  }
  if (boat) numbers.boatId = boat.id
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "quell",
    success: !failed,
    interrupted: false,
    numbers,
    names: { target: region?.name ?? `region ${order.targetRegionId}` },
  })
  record(world, outcome, order.nationId)
  return outcome
}

/** The region fell, or every soldier sent was killed: nobody comes home. */
export function finishQuellLost(world: World, order: GameOrder): Outcome {
  const lost = order.lockedSoldiers
  order.lockedSoldiers = 0
  order.status = "interrupted"
  const outcome = withSummary({
    orderId: order.id,
    nationId: order.nationId,
    type: "quell",
    success: false,
    interrupted: true,
    numbers: { regionId: order.targetRegionId, lost },
    names: { target: findRegion(world, order.targetRegionId)?.name ?? `region ${order.targetRegionId}` },
  })
  record(world, outcome, order.nationId)
  return outcome
}
