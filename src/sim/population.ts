import { FARMER_HARVEST_FARMABILITY, FARMER_HARVEST_FOOD, FOOD_PER_BIRTH, STARVATION_MORALE_LOSS, foodUpkeep, harvestInterval, populationOf, workerGrowth } from "./formulas.js"
import { feedBoats } from "./boats.js"
import { reservedHeadcount } from "./orders.js"
import { hashRandom } from "./rng.js"
import type { World } from "./types.js"

/**
 * Every owned region with farmers first counts a tick towards its harvest: 20 food every so many ticks (see
 * harvestInterval), which wears the land by 2 points of farmability and waits while there is none. Then it feeds its people: 5% of them
 * (rounded down) eat that much food, never taking the stock below zero. Then settled regions slowly gain
 * workers until their population (workers, soldiers and farmers) reaches the region's population max. Growth
 * is proportional to the food in store (see workerGrowth), and each birth costs one food, so a region with no
 * food left stops growing. Regions in riot or plagued by bandits do not grow. People who belong to the region
 * but are away (on a job, or travelling to or from it) still count towards the maximum, so births never take
 * room that they will need. Finally, a region left with no food at all loses 1 morale (it gets no calm
 * recovery either, see recoverQuietRegions).
 */
export function applyPopulationGrowth(world: World): void {
  const away = reservedHeadcount(world)
  for (const region of world.regions) {
    if (!region.ownerId) continue
    // Farmers bring in one harvest every so many ticks: the same 20 food however many they are, wearing the land by
    // 2 points. More farmers shorten the wait. On land with no farmability left the harvest waits until there is some.
    const every = harvestInterval(region.farmers)
    if (every !== null) {
      region.farmProgress = Math.min((region.farmProgress ?? 0) + 1, every)
      if (region.farmProgress >= every && region.farmability > 0) {
        region.resources.food += FARMER_HARVEST_FOOD
        region.farmability = Math.max(0, Math.round((region.farmability - FARMER_HARVEST_FARMABILITY) * 1e6) / 1e6)
        region.farmProgress = 0
      }
    }
    region.resources.food -= Math.min(region.resources.food, foodUpkeep(populationOf(region)))
    const troubled = world.conflicts.some((conflict) => conflict.regionId === region.id && (conflict.kind === "riot" || conflict.kind === "bandits"))
    if (!troubled) {
      const population = populationOf(region) + (away.get(region.id) ?? 0)
      const roll = hashRandom(world.seed, world.tick, `pop:${region.id}`)
      const affordable = Math.floor(region.resources.food / FOOD_PER_BIRTH)
      const births = Math.min(workerGrowth(population, region.popMax, region.morale, region.health, roll, region.resources.food), affordable)
      region.workers += births
      region.resources.food -= births * FOOD_PER_BIRTH
    }
    if (region.resources.food <= 0) region.morale = Math.max(0, region.morale - STARVATION_MORALE_LOSS)
  }
  // Boats eat too, but their people never multiply and nobody farms aboard.
  feedBoats(world)
}
