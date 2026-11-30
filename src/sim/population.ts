import { workerCapacity, workerGrowth } from "./formulas.js"
import { hashRandom } from "./rng.js"
import type { World } from "./types.js"

/**
 * Settled regions slowly gain workers. Regions in riot or plagued by bandits do not grow,
 * and workers away on a develop order count towards the region's capacity.
 */
export function applyPopulationGrowth(world: World): void {
  const away = new Map<number, number>()
  for (const order of world.orders) {
    if (order.status === "active" && order.type === "develop") {
      away.set(order.targetRegionId, (away.get(order.targetRegionId) ?? 0) + order.lockedWorkers)
    }
  }
  for (const region of world.regions) {
    if (!region.ownerId) continue
    const troubled = world.conflicts.some((conflict) => conflict.regionId === region.id && (conflict.kind === "riot" || conflict.kind === "bandits"))
    if (troubled) continue
    const capacity = workerCapacity(region.farmability, region.resources.food)
    const total = region.workers + (away.get(region.id) ?? 0)
    const roll = hashRandom(world.seed, world.tick, `pop:${region.id}`)
    region.workers += workerGrowth(total, capacity, region.morale, region.health, roll)
  }
}
