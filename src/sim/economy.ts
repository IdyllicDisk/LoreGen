import { BROKE_DISBAND_CHANCE, BROKE_MORALE_FLOOR, BROKE_MORALE_LOSS, DEFAULT_TAX, clampTax, taxIncome, taxMoraleLoss, upkeepCost } from "./formulas.js"
import { boatPeopleByRegion } from "./boats.js"
import { isWorkOrder } from "./orders.js"
import { overlordOf } from "./vassal.js"
import { pushLog } from "./map.js"
import { clamp, hashRandom } from "./rng.js"
import type { Nation, World } from "./types.js"

/** A nation's tax rate (percent). */
export function taxOf(nation: Pick<Nation, "tax">): number {
  return nation.tax === undefined ? DEFAULT_TAX : clampTax(nation.tax)
}

/**
 * People who belong to a region but are away on an order from it: workers on a job there, soldiers quelling there, and
 * anyone sent out from it on a move or an attack, and people aboard a boat that set out from it. They still count
 * towards the region's population for taxes, until the boat lands them somewhere else.
 */
export function peopleOnOrders(world: World): Map<number, number> {
  const away = new Map<number, number>()
  const add = (regionId: number | null, count: number) => {
    if (regionId !== null && count > 0) away.set(regionId, (away.get(regionId) ?? 0) + count)
  }
  for (const order of world.orders) {
    if (order.status !== "active") continue
    if (isWorkOrder(order.type)) add(order.targetRegionId, order.lockedWorkers)
    else if (order.type === "quell" && order.boatId == null) add(order.targetRegionId, order.lockedSoldiers)
    else if (order.type === "move" || order.type === "attack") add(order.fromRegionId, order.lockedWorkers + order.lockedSoldiers)
  }
  for (const boat of world.boats) for (const [regionId, people] of boatPeopleByRegion(world, boat)) add(regionId, people)
  return away
}

/** Every soldier a nation controls: standing in its regions, aboard its boats, and out on orders. */
export function nationSoldiers(world: World, nationId: string): number {
  let total = 0
  for (const region of world.regions) if (region.ownerId === nationId) total += region.soldiers
  for (const boat of world.boats) if (boat.nationId === nationId) total += boat.soldiers
  for (const order of world.orders) if (order.nationId === nationId && order.status === "active") total += order.lockedSoldiers
  return total
}

export interface EconomyReport {
  tax: number
  /** Wealth the nation's regions would pay this tick. */
  income: number
  /** Half of that income (rounded down), passed to the victor when the nation is a vassal. Zero otherwise. */
  tribute: number
  upkeep: number
  /** Morale each region loses to taxes each tick (negative: it gains). */
  moraleLoss: number
}

/** What the next tick's taxes and upkeep come to for a nation. */
export function economyOf(world: World, nation: Nation, away: Map<number, number> = peopleOnOrders(world)): EconomyReport {
  const tax = taxOf(nation)
  let income = 0
  let regions = 0
  for (const region of world.regions) {
    if (region.ownerId !== nation.id) continue
    regions += 1
    income += taxIncome(region.workers + region.soldiers + region.farmers + (away.get(region.id) ?? 0), region.morale, tax)
  }
  const tribute = overlordOf(world, nation) ? Math.floor(income / 2) : 0
  return { tax, income, tribute, upkeep: upkeepCost(regions, nationSoldiers(world, nation.id)), moraleLoss: taxMoraleLoss(tax) }
}

/**
 * Once a tick, for every nation that still has land. A nation that begins the tick with an empty treasury (counting
 * what it spent on trades since the last tick) loses 2 morale in every region, though never below 20 for this cause, and
 * each region with idle soldiers has a 1% chance that one of them disbands. Then each region pays its tax, and loses
 * the morale that tax costs. Finally the upkeep comes out of the treasury, which never goes below zero.
 */
export function applyEconomy(world: World): void {
  const away = peopleOnOrders(world)
  for (const nation of world.nations) {
    const owned = world.regions.filter((region) => region.ownerId === nation.id)
    const broke = nation.wealth + (nation.spent ?? 0) <= 0
    nation.spent = 0
    if (owned.length === 0) continue
    const report = economyOf(world, nation, away)
    if (broke) {
      for (const region of owned) region.morale = Math.max(Math.min(region.morale, BROKE_MORALE_FLOOR), region.morale - BROKE_MORALE_LOSS)
      pushLog(world, { tick: world.tick, audience: nation.id, text: `The treasury of ${nation.name} is empty: every region loses ${BROKE_MORALE_LOSS} morale, down to no lower than ${BROKE_MORALE_FLOOR}.`, numbers: { morale: BROKE_MORALE_LOSS, floor: BROKE_MORALE_FLOOR } })
      for (const region of owned) {
        if (region.soldiers <= 0 || hashRandom(world.seed, world.tick, `disband:${region.id}`) >= BROKE_DISBAND_CHANCE) continue
        region.soldiers -= 1
        pushLog(world, { tick: world.tick, audience: nation.id, text: `A soldier has disbanded in ${region.name} (region ${region.id}) due to a lack of pay.`, numbers: { regionId: region.id, soldiers: region.soldiers } })
      }
    }
    for (const region of owned) region.morale = clamp(region.morale - report.moraleLoss, 0, 100)
    nation.wealth = Math.max(0, nation.wealth + report.income - report.tribute - report.upkeep)
    // A vassal's victor takes half of what the regions pay.
    const lord = overlordOf(world, nation)
    if (lord && report.tribute > 0) lord.wealth += report.tribute
  }
}

/** Sets a nation's tax rate. It must be a whole number from 0 to 100. */
export function setTax(world: World, nationId: string, percent: unknown): { ok: true; message: string } | { ok: false; message: string } {
  const nation = world.nations.find((item) => item.id === nationId)
  if (!nation) return { ok: false, message: "Unknown nation." }
  if (typeof percent !== "number" || !Number.isInteger(percent) || percent < 0 || percent > 100) {
    return { ok: false, message: "Taxation must be a whole number from 0 to 100." }
  }
  nation.tax = percent
  const report = economyOf(world, nation)
  return {
    ok: true,
    message: `Taxation set to ${percent}%. Next tick: +${report.income} wealth from taxes${report.tribute > 0 ? ` (${report.tribute} of it goes to your victor)` : ""}, -${report.upkeep} upkeep, ${report.moraleLoss > 0 ? `-${report.moraleLoss} morale in every region` : report.moraleLoss < 0 ? `+${-report.moraleLoss} morale in every region` : "no morale change"}.`,
  }
}
