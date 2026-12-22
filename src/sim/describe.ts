import type { Outcome, OrderType } from "./types.js"

/** Sentences built only from the outcome's recorded numbers and names. */
export function describeOutcome(input: {
  type: OrderType
  success: boolean
  interrupted: boolean
  numbers: Record<string, number>
  names: { target: string; from?: string; ally?: string; focus?: string; stop?: string }
}): string {
  const n = input.numbers
  const target = input.names.target
  if (input.type === "develop") {
    if (input.interrupted) {
      return `Develop at ${target} (region ${n.regionId}) interrupted. Workers returned ${n.returned}. Workers lost ${n.lost}.`
    }
    const focus = input.names.focus ?? "goods"
    return `Developed ${target} (region ${n.regionId}) with ${n.workers} workers for ${focus}. Yield ${n.yield}. Wealth +${n.wealth}. Temperature ${n.temperature}. Farmability index ${n.farmabilityPct}. Unrest ${n.unrest}.${tribute(n, input.names.ally)}`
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
  if (input.type === "assemble") {
    if (n.gone) return `Work on Boat ${n.boatId} off ${target} (region ${n.regionId}) ended: the boat was lost.`
    if (n.loaded) return `Boat ${n.boatId} finished loading at ${target} (region ${n.regionId}): ${n.workers} workers, ${n.soldiers} soldiers and ${n.farmers} farmers aboard${n.hero ? ", with your hero" : ""}.`
    return `Boat ${n.boatId} is afloat off ${target} (region ${n.regionId}) with ${n.workers} workers, ${n.soldiers} soldiers and ${n.farmers} farmers${n.hero ? ", and your hero" : ""}.`
  }
  if (input.type === "fish") {
    if (input.interrupted) return `Fishing from Boat ${n.boatId} off ${target} (region ${n.regionId}) interrupted. Workers lost ${n.lost}.`
    return `Boat ${n.boatId} fished off ${target} (region ${n.regionId}) with ${n.workers} workers. Yield ${n.yield}. Wealth +${n.wealth}. Temperature ${n.temperature}. Farmability index ${n.farmabilityPct}. Unrest ${n.unrest}.${tribute(n, input.names.ally)}`
  }
  if (input.type === "sail") {
    const from = input.names.from ?? "origin"
    if (n.gone) return `The voyage of Boat ${n.boatId} to ${target} (region ${n.regionId}) ended: the boat was lost. Lost ${n.lost}.`
    if (input.interrupted && n.stoppedAtRegionId !== undefined) return `Boat ${n.boatId} could not take the shores of ${target} (region ${n.regionId}): a boat of yours, or of a nation you are not at war with, lies there. It put in at ${input.names.stop ?? "the last free shore"} (region ${n.stoppedAtRegionId}), the last free shore on its route.`
    if (input.interrupted) return `Boat ${n.boatId} could not take the shores of ${target} (region ${n.regionId}) and stays off ${from} (region ${n.fromRegionId}): a boat of yours, or of a nation you are not at war with, lies there, and no shore on its route was free.`
    if (n.fought) {
      return input.success
        ? `Boat ${n.boatId} ${n.escaped ? "drove away" : "sank"} the boat off ${target} (region ${n.regionId}) and now lies off its shores. Attacker losses ${n.attackerLosses}. Defender losses ${n.defenderLosses}. Survivors ${n.survivors}.`
        : `Boat ${n.boatId} failed to take the shores of ${target} (region ${n.regionId}) and stays off ${from} (region ${n.fromRegionId}). Attacker losses ${n.attackerLosses}. Defender losses ${n.defenderLosses}. Survivors ${n.survivors}.`
    }
    return `Boat ${n.boatId} sailed from ${from} (region ${n.fromRegionId}) to the shores of ${target} (region ${n.regionId}).`
  }
  if (input.type === "land") {
    if (n.gone) return `The landing of Boat ${n.boatId} at ${target} (region ${n.regionId}) ended: the boat was lost. Lost ${n.lost}.`
    if (input.interrupted) return `Boat ${n.boatId} could not land at ${target} (region ${n.regionId}): ${input.names.focus ?? "something stopped it"}.`
    if (!n.attack) {
      return `Boat ${n.boatId} landed at ${target} (region ${n.regionId}): ${n.workers} workers, ${n.soldiers} soldiers and ${n.farmers} farmers came ashore with the cargo${n.hero ? ", and your hero" : ""}.`
    }
    return input.success
      ? `Boat ${n.boatId}${n.hero ? ", led by a hero," : ""} stormed ${target} (region ${n.regionId}) and took it. Attacker losses ${n.attackerLosses}. Defender losses ${n.defenderLosses}. Survivors ${n.survivors}. Loot ${n.loot}. ${n.workers} workers and ${n.farmers} farmers came ashore.`
      : `Boat ${n.boatId}${n.hero ? ", led by a hero," : ""} failed to land at ${target} (region ${n.regionId}) and stays off the shore. Attacker losses ${n.attackerLosses}. Defender losses ${n.defenderLosses}. Survivors ${n.survivors}.`
  }
  if (input.type === "quell") {
    const where = n.boatId != null ? `aboard Boat ${n.boatId} off ${target} (region ${n.regionId})` : `at ${target} (region ${n.regionId})`
    if (n.gone) return `The quelling aboard Boat ${n.boatId} off ${target} (region ${n.regionId}) ended: the boat was lost. Lost ${n.lost}.`
    if (input.interrupted) return `Quell ${where} interrupted. Soldiers lost ${n.lost}.`
    if (n.failed) return `The ${n.hadRiot && n.hadBandits ? "riot and bandits" : n.hadRiot ? "riot" : "bandits"} resisted, and efforts to quell them failed.`
    if (n.none) return `Quell ${where}: no bandits or riot were left. ${n.soldiers} soldiers came back.`
    const left = n.bandits + n.riot > 0 ? ` Bandits ${n.bandits}, riot ${n.riot}.` : " The unrest is over."
    return `Quelled unrest ${where} with ${n.soldiers} soldiers. Intensity cut by ${n.cut}.${left} Morale -${n.morale}.`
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
      const people = n.hero && !n.count ? "" : ` Returned ${n.returned}. Lost ${n.lost}.`
      return `Move from ${from} (region ${n.fromRegionId}) to ${target} (region ${n.regionId}) interrupted.${people}${n.hero ? ` Your hero went back to ${input.names.stop ?? from}.` : ""}`
    }
    if (n.hero) return `Moved ${withHero(n.count)} from ${from} (region ${n.fromRegionId}) to ${target} (region ${n.regionId}).`
    if (input.names.ally) return `Sent ${n.count} ${input.names.focus} from ${from} (region ${n.fromRegionId}) to ${target} (region ${n.regionId}), a region of ${input.names.ally}. It now belongs to them.`
    return `Moved ${n.count} ${input.names.focus ?? "people"} from ${from} (region ${n.fromRegionId}) to ${target} (region ${n.regionId}).`
  }
  if (input.type === "attack") {
    if (n.vassal) {
      return `Attack on ${target} (region ${n.regionId}) called off: you are a vassal now and cannot attack. ${n.disbanded ? `With no region of yours left to go back to, ${n.disbanded} soldiers disbanded.` : `${n.survivors} soldiers returned to ${input.names.focus ?? "their origin"}.`}`
    }
    if (n.hero && (n.redundant || n.peaceful)) {
      const party = withHero(n.survivors)
      return `Attack on ${target} (region ${n.regionId}) called off: ${n.redundant ? "it is already yours" : `you are not at war with ${input.names.ally ?? "its owner"}`}. ${party.charAt(0).toUpperCase()}${party.slice(1)} returned to ${input.names.focus ?? "their origin"}.`
    }
    if (n.redundant) {
      return `Attack on ${target} (region ${n.regionId}) called off: it is already yours. ${n.survivors} soldiers returned to ${input.names.focus ?? "their origin"}.`
    }
    if (n.peaceful) {
      return `Attack on ${target} (region ${n.regionId}) called off: you are not at war with ${input.names.ally ?? "its owner"}. ${n.disbanded ? `With no region of yours left to go back to, ${n.disbanded} soldiers disbanded.` : `${n.survivors} soldiers returned to ${input.names.focus ?? "their origin"}.`}`
    }
    if (input.interrupted) {
      return `Attack on ${target} (region ${n.regionId}) interrupted. Survivors ${n.survivors}. Losses ${n.attackerLosses}.`
    }
    const verdict = input.success ? "won" : "failed"
    return `Attack${n.hero ? " led by a hero" : ""} from region ${n.fromRegionId} on ${target} (region ${n.regionId}) ${verdict}. Attacker losses ${n.attackerLosses}. Defender losses ${n.defenderLosses}. Survivors ${n.survivors}. Loot ${n.loot}.`
  }
  const other = input.names.ally ?? "that nation"
  if (n.surrender && n.pending) {
    return `Your surrender was delivered to ${other}. They can answer until tick ${n.expiresTick}. If they accept, you become their vassal and half of your wealth goes to them.`
  }
  if (n.revolt) {
    return n.free
      ? `You declared war on ${other} for the last time needed. You are free, and at war with them.`
      : `You declared war on ${other}, your victor: ${n.revolt} of ${n.needed}. You are still their vassal. Declare war on them again to be free.`
  }
  if (n.war) {
    if (n.already) return `You were already at war with ${other}.`
    return n.morale ? `You declared war on ${other}, your ally. The alliance is over, and every region of yours lost ${n.morale} morale.` : `You declared war on ${other}.`
  }
  if (n.peace) {
    if (n.pending) return `Peace offer delivered to ${other}. They can answer until tick ${n.expiresTick}.`
    return `You made peace with ${other}. Your war is over.`
  }
  if (n.noWar) return `Peace with ${other} failed: you are no longer at war.`
  if (input.interrupted || !input.success) {
    if (input.names.focus === "peace") return `Peace with ${other} failed.`
    if (input.names.focus === "war") return `The declaration of war on ${other} failed.`
    if (input.names.focus === "surrender") return `Surrender to ${other} failed.`
    return `Alliance with ${other} failed.`
  }
  if (n.pending) {
    return `Alliance proposal of ${n.ticks} ticks delivered to ${other}. They can answer until tick ${n.expiresTick}.`
  }
  if (n.already) return `You and ${input.names.ally ?? "that nation"} are already allied.`
  return `Alliance formed with ${input.names.ally ?? "that nation"} for ${n.ticks} ticks, until tick ${n.endsTick}.`
}

/** "10 soldiers and your hero", or "your hero" when it goes alone. */
function withHero(soldiers: number | undefined): string {
  return soldiers ? `${soldiers} soldiers and your hero` : "your hero"
}

/** The sentence that says what a vassal's earnings sent on to its victor, or nothing. */
function tribute(n: Record<string, number>, lord: string | undefined): string {
  return n.tribute ? ` ${n.tribute} more went to ${lord ?? "your victor"} as tribute.` : ""
}

export function withSummary(input: Omit<Outcome, "summary"> & { names: { target: string; from?: string; ally?: string; focus?: string; stop?: string } }): Outcome {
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
