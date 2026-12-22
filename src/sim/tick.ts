import { issueBotOrders } from "./complex/strategy.js"
import { ensureBotMemory, observeInvasions } from "./complex/state.js"
import { applyHeroEffects } from "./abilities.js"
import { applyCancellations } from "./cancel.js"
import { applyEconomy } from "./economy.js"
import { applyEnvironment, recoverQuietRegions, regrowFarmability } from "./environment.js"
import { endWarsOfFallen, expireAllianceRequests, expireAlliances, interruptBrokenOrders, refreshSkill, resolveDueOrders } from "./orders.js"
import { reapBoats } from "./boats.js"
import { announceDestroyed, checkEnding, declareEnding } from "./ending.js"
import { loseHeroesOfFallen } from "./hero.js"
import { archiveFinishedOrders } from "./history.js"
import { releaseVassalsOfFallen } from "./vassal.js"
import { applyPopulationGrowth, hungerAtStart } from "./population.js"
import type { Outcome, World } from "./types.js"

export interface TickReport {
  tick: number
  outcomes: Outcome[]
}

export function advanceTick(world: World): TickReport {
  // A finished game stays exactly as it ended.
  if (world.gameOver) return { tick: world.tick, outcomes: [] }
  world.tick += 1
  // Which regions and boats begin the tick with no food. Health goes by this, whatever the tick does to the stores.
  const hungry = hungerAtStart(world)
  // Bots note every invasion under way before anything resolves, so failed ones are remembered too.
  if (world.botsEnabled) {
    ensureBotMemory(world)
    observeInvasions(world)
  }
  // Taxes, upkeep and the morale they cost, before anything else this tick changes the treasury.
  if (world.economy !== false) applyEconomy(world)
  regrowFarmability(world)
  if (world.randomEvents) {
    applyEnvironment(world)
    recoverQuietRegions(world, hungry)
  }
  if (world.populationGrowth !== false) applyPopulationGrowth(world, hungry)
  applyHeroEffects(world)
  const outcomes = [...applyCancellations(world), ...interruptBrokenOrders(world), ...resolveDueOrders(world)]
  reapBoats(world)
  endWarsOfFallen(world)
  announceDestroyed(world)
  loseHeroesOfFallen(world)
  releaseVassalsOfFallen(world)
  expireAllianceRequests(world)
  expireAlliances(world)
  for (const nation of world.nations) refreshSkill(world, nation)
  archiveFinishedOrders(world)
  const ending = checkEnding(world)
  if (ending) {
    declareEnding(world, ending)
    return { tick: world.tick, outcomes }
  }
  if (world.botsEnabled) issueBotOrders(world)
  return { tick: world.tick, outcomes }
}
