import { FOOD_PER_BIRTH, STARVATION_MORALE_LOSS, foodUpkeep, workerGrowth } from "./formulas.js"
import { reservedHeadcount } from "./orders.js"
import { hashRandom } from "./rng.js"
import type { World } from "./types.js"

/**
 * Every owned region first feeds its people: a tenth of them (rounded down) eat that much food, never taking
 * the stock below zero. Then settled regions slowly gain workers until their population (workers plus
 * soldiers) reaches the region's population max. Each birth costs one food, so a region with no food left
 * stops growing. Regions in riot or plagued by bandits do not grow. People who belong to the region but are
 * away (on a job, or travelling to or from it) still count towards the maximum, so births never take room
 * that they will need. Finally, a region left with no food at all loses 1 morale (it gets no calm recovery
 * either, see recoverQuietRegions).
 */
export function applyPopulationGrowth(world: World): void {
  const away = reservedHeadcount(world)
  for (const region of world.regions) {
    if (!region.ownerId) continue
    region.resources.food -= Math.min(region.resources.food, foodUpkeep(region.workers + region.soldiers))
    const troubled = world.conflicts.some((conflict) => conflict.regionId === region.id && (conflict.kind === "riot" || conflict.kind === "bandits"))
    if (!troubled) {
      const population = region.workers + region.soldiers + (away.get(region.id) ?? 0)
      const roll = hashRandom(world.seed, world.tick, `pop:${region.id}`)
      const affordable = Math.floor(region.resources.food / FOOD_PER_BIRTH)
      const births = Math.min(workerGrowth(population, region.popMax, region.morale, region.health, roll), affordable)
      region.workers += births
      region.resources.food -= births * FOOD_PER_BIRTH
    }
    if (region.resources.food <= 0) region.morale = Math.max(0, region.morale - STARVATION_MORALE_LOSS)
  }
}
