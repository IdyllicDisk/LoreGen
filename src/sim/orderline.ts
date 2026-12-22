import { TRADE_WEALTH_PER_UNIT } from "./formulas.js"
import { nationById } from "./map.js"
import { isResource } from "./types.js"
import type { GameOrder, World } from "./types.js"

/** The line that describes an order, in progress or past. */
export function orderText(world: World, order: GameOrder): string {
  return order.boatId != null
    ? boatOrderLine(world, order)
    : orderLine(world, order.type, order.targetRegionId, order.fromRegionId, order.focus, order.unit, order.lockedWorkers, order.lockedSoldiers, order.allyNationId, order.amount, order.stance, order.hero)
}

export function boatOrderLine(world: World, order: GameOrder): string {
  const target = world.regions.find((region) => region.id === order.targetRegionId)?.name ?? `region ${order.targetRegionId}`
  const name = `Boat ${order.boatId}`
  if (order.type === "assemble") return world.boats.some((boat) => boat.id === order.boatId && boat.readyTick === undefined) ? `load ${name} at ${target}` : `assemble ${name} at ${target}`
  if (order.type === "fish") return `fish with ${name} off ${target} with ${order.lockedWorkers} workers`
  if (order.type === "quell") return `quell unrest aboard ${name} off ${target} with ${order.lockedSoldiers} soldiers`
  if (order.type === "sail") return `sail ${name} to ${target}`
  return `land ${name} at ${target}`
}

export function orderLine(
  world: World,
  type: string,
  targetRegionId: number,
  fromRegionId: number | null,
  focus: string | null,
  unit: string | null,
  workers: number,
  soldiers: number,
  allyNationId: string | null,
  amount?: number,
  stance?: string,
  hero?: boolean,
): string {
  if (type === "declare") {
    const other = allyNationId ? nationById(world, allyNationId)?.name ?? allyNationId : "unknown"
    if (stance === "war") return `declare war on ${other}`
    if (stance === "peace") return `declare peace with ${other}`
    if (stance === "surrender") return `declare surrender to ${other}`
    return `declare alliance with ${other} for ${amount ?? 0} ticks`
  }
  const target = world.regions.find((region) => region.id === targetRegionId)?.name ?? `region ${targetRegionId}`
  if (type === "develop") return `develop ${focus} at ${target} with ${workers} workers`
  if (type === "enlist") return `enlist ${workers} workers at ${target}`
  if (type === "quell") return `quell unrest at ${target} with ${soldiers} soldiers`
  if (type === "settle") return `settle ${workers} workers as farmers at ${target}`
  if (type === "trade") return `trade ${(amount ?? 0) * TRADE_WEALTH_PER_UNIT} wealth for ${amount ?? 0} ${unit} at ${target}`
  if (type === "mine") return `mine ${focus} at ${target} with ${workers} workers`
  if (type === "train" || type === "expand" || type === "bolster") return `${type} ${target} with ${amount ?? 0} ${focus} and ${workers} workers`
  const party = hero ? (soldiers > 0 ? `${soldiers} soldiers and hero` : "hero") : `${soldiers} soldiers`
  if (type === "move") return `move ${isResource(unit) ? `${amount ?? 0} ${unit}` : unit === "workers" ? `${workers} workers` : party} to ${target}`
  const from = fromRegionId == null ? "" : ` from region ${fromRegionId}`
  return `attack ${target}${from} with ${party}`
}
