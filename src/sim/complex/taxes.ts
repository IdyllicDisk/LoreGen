// How bots set their tax rate. A bot's character fixes the rate it likes to levy: the more aggressive, militaristic,
// expansionist and commercial it is, the higher. Then it reacts: a poor treasury pushes the rate up and a rich one pulls
// it down, and falling morale in its regions pulls it down hard, sooner for a cautious government than a reckless one.

import { upkeepCost } from "../formulas.js"
import { nationSoldiers, taxOf } from "../economy.js"
import type { Nation, World } from "../types.js"
import { governmentOf } from "./state.js"
import type { Personality } from "./personality.js"

/** The most a bot moves its rate in a tick, except in a morale emergency. */
const TAX_STEP = 5

/** The rate a bot's character favours when nothing is wrong: about 8% for the gentlest and 50% for the most grasping. */
export function preferredTax(p: Personality): number {
  const appetite = 0.6 * p.aggression + 0.15 * p.militarism + 0.15 * p.expansion + 0.1 * p.commerce
  const restraint = 0.1 * (p.caution + p.patience + p.protection) / 3
  return 8 + 45 * Math.max(0, Math.min(1, appetite - restraint + 0.05))
}

/**
 * The rate a bot wants this tick.
 * - `morale`: the average and the lowest morale across its regions.
 * - `wealth` and `upkeep`: its treasury and what a tick costs it.
 */
export function botTaxTarget(p: Personality, morale: { average: number; lowest: number }, wealth: number, upkeep: number): number {
  let target = preferredTax(p)
  // Morale the bot is content with: cautious governments want more of it, aggressive ones put up with less.
  const comfortable = Math.max(20, Math.min(65, 40 + 20 * p.caution - 15 * p.aggression))
  if (morale.average > comfortable + 20) target += 10
  else if (morale.average < comfortable) target -= Math.min(40, (comfortable - morale.average) * 1.5)
  // A treasury of under ten ticks of upkeep is poor, and over sixty is rich.
  const reserve = wealth / Math.max(1, upkeep)
  if (reserve < 10) target += 20 * (1 - reserve / 10)
  else if (reserve > 60) target -= Math.min(15, (reserve - 60) / 4)
  // Taxes above 10% eat morale every tick: the lower morale gets, the lower the ceiling.
  const ceiling = morale.lowest < 20 || morale.average < 25 ? 10 : morale.average < comfortable ? 25 : 100
  return Math.round(Math.max(0, Math.min(ceiling, target)))
}

/** Every bot with land sets its taxes: steadily, or at once if its people are close to revolt. */
export function setBotTaxes(world: World): void {
  for (const nation of world.nations) {
    if (!nation.isBot) continue
    const owned = world.regions.filter((region) => region.ownerId === nation.id)
    if (owned.length === 0) continue
    nation.tax = nextBotTax(world, nation, owned.map((region) => region.morale))
  }
}

function nextBotTax(world: World, nation: Nation, morales: number[]): number {
  const average = morales.reduce((sum, value) => sum + value, 0) / morales.length
  const lowest = Math.min(...morales)
  const upkeep = upkeepCost(morales.length, nationSoldiers(world, nation.id))
  const target = botTaxTarget(governmentOf(world, nation.id), { average, lowest }, nation.wealth, upkeep)
  const current = taxOf(nation)
  if (lowest < 20 && target < current) return target
  return current + Math.max(-TAX_STEP, Math.min(TAX_STEP, target - current))
}
