// Cancelling an order. Asking to cancel does not stop it at once: the order runs on for half of the ticks it still has
// left, rounded up, and is then called off, freeing its slot. Until then it still fills the slot. When it is called off,
// everything it had not already used up goes back where it came from: people home, goods home, wealth refunded.
// Materials an improvement had already spent are lost, as they are when an improvement is interrupted.

import { addArrivals, record, residentsOf } from "./orders.js"
import { boatById } from "./boats.js"
import { returnHero } from "./hero.js"
import { findRegion, nationById } from "./map.js"
import { TRADE_WEALTH_PER_UNIT } from "./formulas.js"
import { isResource } from "./types.js"
import { controls } from "./vassal.js"
import type { GameOrder, Outcome, World } from "./types.js"

/** Ticks an order has left, counting the one on which it finishes. */
export function ticksLeft(world: World, order: GameOrder): number {
  return order.resolvesAtTick - world.tick
}

/** The tick on which an order cancelled now would be called off: after half its remaining ticks, rounded up. */
export function cancelTickFor(world: World, order: GameOrder): number {
  return world.tick + Math.ceil(ticksLeft(world, order) / 2)
}

/** Why an order cannot be cancelled right now, or null if it can. */
export function cancelBlocker(world: World, order: GameOrder): string | null {
  if (order.status !== "active") return "That order is no longer in progress."
  if (order.cancelAtTick !== undefined) return `That order is already being cancelled. It is called off on tick ${order.cancelAtTick}.`
  // The crew and cargo are already aboard while a boat is assembled or loaded: there is nothing to give back.
  if (order.type === "assemble") return "Assembling or loading a boat cannot be cancelled: its crew and cargo are already aboard."
  if (ticksLeft(world, order) < 2) return "That order finishes next tick, so cancelling it would take just as long."
  return null
}

export function canCancel(world: World, order: GameOrder): boolean {
  return cancelBlocker(world, order) === null
}

/** A nation asks to cancel one of its orders. It is called off after half of the remaining ticks, rounded up. */
export function requestCancel(world: World, nationId: string, orderId: unknown): { ok: boolean; message: string } {
  if (world.gameOver) return { ok: false, message: "The game has ended." }
  if (typeof orderId !== "string") return { ok: false, message: "Choose an order to cancel." }
  const order = world.orders.find((item) => item.id === orderId && item.nationId === nationId)
  if (!order) return { ok: false, message: "You have no such order." }
  const blocked = cancelBlocker(world, order)
  if (blocked) return { ok: false, message: blocked }
  const left = ticksLeft(world, order)
  order.cancelAtTick = cancelTickFor(world, order)
  const wait = order.cancelAtTick - world.tick
  return {
    ok: true,
    message: `Cancelling the ${order.type} order. It still has ${left} ticks to run, so it is called off in ${wait} (on tick ${order.cancelAtTick}), and its slot is freed then.`,
  }
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

/** Ends one order that is due to be cancelled and gives back whatever it still holds. */
function callOff(world: World, order: GameOrder): Outcome {
  const target = findRegion(world, order.targetRegionId)
  const targetName = target?.name ?? "its destination"
  const ownTarget = target && controls(world, order.nationId, target) ? target : undefined
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  const ownFrom = from && controls(world, order.nationId, from) ? from : undefined
  const boat = order.boatId != null ? boatById(world, order.boatId) : undefined
  const numbers: Record<string, number> = { cancelled: 1, regionId: order.targetRegionId }
  let result = ""

  switch (order.type) {
    case "develop":
    case "mine":
    case "settle":
    case "enlist":
    case "train":
    case "expand":
    case "bolster": {
      const workers = order.lockedWorkers
      if (ownTarget) ownTarget.workers += workers
      numbers.returned = ownTarget ? workers : 0
      numbers.lost = ownTarget ? 0 : workers
      if (order.amount) numbers.spent = order.amount
      result = ownTarget ? `${plural(workers, "worker")} came home to ${targetName}` : `${targetName} is no longer yours, so ${plural(workers, "worker")} were lost`
      break
    }
    case "move": {
      const count = isResource(order.unit) ? order.amount ?? 0 : order.lockedWorkers + order.lockedSoldiers
      // Soldiers led by a hero go wherever it goes back to, even when their starting region has fallen.
      const haven = returnHero(world, order)
      const home = haven ?? ownFrom
      if (home) {
        if (isResource(order.unit)) home.resources[order.unit] += count
        else addArrivals(home, residentsOf(world, home), { workers: order.lockedWorkers, soldiers: order.lockedSoldiers }, order)
      }
      numbers.returned = home ? count : 0
      numbers.lost = home ? 0 : count
      if (haven) {
        numbers.hero = 1
        result = count > 0 ? `${plural(count, "soldier")} and your hero went back to ${haven.name}` : `your hero went back to ${haven.name}`
        break
      }
      const what = isResource(order.unit) ? `${count} ${order.unit}` : plural(count, order.unit === "soldiers" ? "soldier" : "worker")
      result = ownFrom ? `${what} went back to ${ownFrom.name}` : `${what} were lost, since their starting region is no longer yours`
      break
    }
    case "attack": {
      const soldiers = order.lockedSoldiers
      const haven = returnHero(world, order)
      const home = haven ?? ownFrom
      if (home) addArrivals(home, residentsOf(world, home), { soldiers }, order)
      numbers.returned = home ? soldiers : 0
      numbers.lost = home ? 0 : soldiers
      if (haven) {
        numbers.hero = 1
        result = soldiers > 0 ? `${plural(soldiers, "soldier")} and your hero marched back to ${haven.name}` : `your hero went back to ${haven.name}`
        break
      }
      result = ownFrom ? `${plural(soldiers, "soldier")} marched back to ${ownFrom.name}` : `${plural(soldiers, "soldier")} were lost, since their starting region is no longer yours`
      break
    }
    case "trade": {
      const refunded = (order.amount ?? 0) * TRADE_WEALTH_PER_UNIT
      const nation = nationById(world, order.nationId)
      if (nation) nation.wealth += refunded
      numbers.refunded = refunded
      result = `${refunded} wealth was refunded`
      break
    }
    case "quell": {
      const soldiers = order.lockedSoldiers
      const place = order.boatId != null ? boat : ownTarget
      if (place) place.soldiers += soldiers
      numbers.returned = place ? soldiers : 0
      numbers.lost = place ? 0 : soldiers
      result = place ? `${plural(soldiers, "soldier")} stood down` : `${plural(soldiers, "soldier")} were lost`
      break
    }
    case "fish": {
      const workers = order.lockedWorkers
      if (boat) boat.workers += workers
      numbers.returned = boat ? workers : 0
      numbers.lost = boat ? 0 : workers
      result = boat ? `${plural(workers, "worker")} came back aboard` : `${plural(workers, "worker")} were lost with the boat`
      break
    }
    case "sail":
      result = "the boat stays where it lies"
      break
    case "land":
      result = "everyone stays aboard"
      break
    case "declare":
      result = "nothing was said"
      break
    default:
      result = "nothing was lost"
  }

  order.lockedWorkers = 0
  order.lockedSoldiers = 0
  order.status = "interrupted"
  order.cancelled = true
  const label = order.boatId != null ? `${order.type} order for Boat ${order.boatId}` : `${order.type} order`
  const outcome: Outcome = {
    orderId: order.id,
    nationId: order.nationId,
    type: order.type,
    success: false,
    interrupted: true,
    numbers,
    summary: `The ${label} was cancelled: ${result}.`,
  }
  record(world, outcome, order.nationId)
  return outcome
}

/** Calls off every order whose cancellation falls due on this tick. Runs before orders are interrupted or resolved. */
export function applyCancellations(world: World): Outcome[] {
  const outcomes: Outcome[] = []
  for (const order of world.orders) {
    if (order.status !== "active" || order.cancelAtTick === undefined || order.cancelAtTick > world.tick) continue
    outcomes.push(callOff(world, order))
  }
  return outcomes
}
