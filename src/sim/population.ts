import { workerGrowth } from "./formulas.js"
import { isWorkOrder } from "./orders.js"
import { hashRandom } from "./rng.js"
import type { World } from "./types.js"

/**
 * Settled regions slowly gain workers until their population (workers plus soldiers) reaches the region's
 * population max. Regions in riot or plagued by bandits do not grow, and workers away on a job in the
 * region (develop, mine, enlist, train, expand, bolster) still count towards the maximum.
 */
export function applyPopulationGrowth(world: World): void {
  const away = new Map<number, number>()
  for (const order of world.orders) {
    if (order.status === "active" && isWorkOrder(order.type)) {
      away.set(order.targetRegionId, (away.get(order.targetRegionId) ?? 0) + order.lockedWorkers)
    }
  }
  for (const region of world.regions) {
    if (!region.ownerId) continue
    const troubled = world.conflicts.some((conflict) => conflict.regionId === region.id && (conflict.kind === "riot" || conflict.kind === "bandits"))
    if (troubled) continue
    const population = region.workers + region.soldiers + (away.get(region.id) ?? 0)
    const roll = hashRandom(world.seed, world.tick, `pop:${region.id}`)
    region.workers += workerGrowth(population, region.popMax, region.morale, region.health, roll)
  }
}
