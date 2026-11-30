import { issueBotOrders } from "./bots.js"
import { applyEnvironment, recoverQuietRegions } from "./environment.js"
import { interruptBrokenOrders, resolveDueOrders } from "./orders.js"
import { applyPopulationGrowth } from "./population.js"
import type { Outcome, World } from "./types.js"

export interface TickReport {
  tick: number
  outcomes: Outcome[]
}

export function advanceTick(world: World): TickReport {
  world.tick += 1
  if (world.randomEvents) {
    applyEnvironment(world)
    recoverQuietRegions(world)
  }
  if (world.populationGrowth !== false) applyPopulationGrowth(world)
  const outcomes = [...interruptBrokenOrders(world), ...resolveDueOrders(world)]
  if (world.botsEnabled) issueBotOrders(world)
  return { tick: world.tick, outcomes }
}
