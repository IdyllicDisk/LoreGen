import type { Outcome, OrderType } from "./types.js"

/** Sentences built only from the outcome's recorded numbers and names. */
export function describeOutcome(input: {
  type: OrderType
  success: boolean
  interrupted: boolean
  numbers: Record<string, number>
  names: { target: string; from?: string; ally?: string; focus?: string }
}): string {
  const n = input.numbers
  const target = input.names.target
  if (input.type === "develop") {
    if (input.interrupted) {
      return `Develop at ${target} (region ${n.regionId}) interrupted. Workers returned ${n.returned}. Workers lost ${n.lost}.`
    }
    const focus = input.names.focus ?? "goods"
    return `Developed ${target} (region ${n.regionId}) with ${n.workers} workers for ${focus}. Yield ${n.yield}. Wealth +${n.wealth}. Temperature ${n.temperature}. Farmability index ${n.farmabilityPct}. Unrest ${n.unrest}.`
  }
  if (input.type === "enlist" || input.type === "settle" || input.type === "mine" || input.type === "train" || input.type === "expand" || input.type === "bolster") {
    const label = { enlist: "Enlist", settle: "Settle", mine: "Mine", train: "Train", expand: "Expand", bolster: "Bolster" }[input.type]
    const material = input.names.focus ?? "materials"
    if (input.interrupted) {
      const spent = n.amount ? ` ${n.amount} ${material} lost.` : ""
      return `${label} at ${target} (region ${n.regionId}) interrupted. Workers returned ${n.returned}. Workers lost ${n.lost}.${spent}`
    }
    if (input.type === "enlist") {
      return `Enlisted ${n.recruits} workers as soldiers at ${target} (region ${n.regionId}). Soldiers ${n.soldiers}. Training ${n.training}.`
    }
    if (input.type === "settle") {
      return `Settled ${n.settled} workers as farmers at ${target} (region ${n.regionId}). Farmers ${n.farmers}.`
    }
    if (input.type === "mine") {
      return `Mined ${n.yield} ${material} at ${target} (region ${n.regionId}) with ${n.workers} workers. ${material.charAt(0).toUpperCase()}${material.slice(1)} now ${n.total}. Unrest ${n.unrest}.`
    }
    if (input.type === "train") return `Trained soldiers at ${target} (region ${n.regionId}) with ${n.amount} ore. Training ${n.before} to ${n.after}.`
    if (input.type === "expand") return `Expanded ${target} (region ${n.regionId}) with ${n.amount} timber. Population max ${n.before} to ${n.after}.`
    return `Bolstered ${target} (region ${n.regionId}) with ${n.amount} stone. Defense ${n.before} to ${n.after}.`
  }
  if (input.type === "trade") {
    const goods = input.names.focus ?? "goods"
    if (input.interrupted) {
      return `Trade for ${goods} at ${target} (region ${n.regionId}) interrupted. ${n.refunded} wealth refunded.`
    }
    const short = n.refunded > 0 ? ` ${n.refunded} wealth refunded because the region had no more room.` : ""
    return `Bought ${n.units} ${goods} for ${n.wealth} wealth, delivered to ${target} (region ${n.regionId}).${short}`
  }
  if (input.type === "move") {
    const from = input.names.from ?? "origin"
    if (input.interrupted) {
      return `Move from ${from} (region ${n.fromRegionId}) to ${target} (region ${n.regionId}) interrupted. Returned ${n.returned}. Lost ${n.lost}.`
    }
    return `Moved ${n.count} ${input.names.focus ?? "people"} from ${from} (region ${n.fromRegionId}) to ${target} (region ${n.regionId}).`
  }
  if (input.type === "attack") {
    if (input.interrupted) {
      return `Attack on ${target} (region ${n.regionId}) interrupted. Survivors ${n.survivors}. Losses ${n.attackerLosses}.`
    }
    const verdict = input.success ? "won" : "failed"
    return `Attack from region ${n.fromRegionId} on ${target} (region ${n.regionId}) ${verdict}. Attacker losses ${n.attackerLosses}. Defender losses ${n.defenderLosses}. Survivors ${n.survivors}. Loot ${n.loot}.`
  }
  if (n.pending) {
    return `Alliance proposal of ${n.ticks} ticks delivered to ${input.names.ally ?? "that nation"}. They can answer until tick ${n.expiresTick}.`
  }
  if (input.interrupted || !input.success) {
    return `Alliance with ${input.names.ally ?? "that nation"} failed.`
  }
  if (n.already) return `You and ${input.names.ally ?? "that nation"} are already allied.`
  return `Alliance formed with ${input.names.ally ?? "that nation"} for ${n.ticks} ticks, until tick ${n.endsTick}.`
}

export function withSummary(input: Omit<Outcome, "summary"> & { names: { target: string; from?: string; ally?: string; focus?: string } }): Outcome {
  const summary = describeOutcome(input)
  return {
    orderId: input.orderId,
    nationId: input.nationId,
    type: input.type,
    success: input.success,
    interrupted: input.interrupted,
    numbers: input.numbers,
    summary,
  }
}
