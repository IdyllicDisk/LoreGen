import { isEliminated } from "./ending.js"
import { pushLog } from "./map.js"
import type { Nation, Region, World } from "./types.js"

/**
 * Vassals. A nation that surrenders to a nation it is at war with becomes its vassal (Nation.vassalOf holds the victor).
 * A vassal keeps its land. Towards the rest of the world it stands where its victor stands: at war when the victor is,
 * allied when the victor is. A victor can command the land of its vassals as if it were its own; the vassal cannot enlist or
 * attack, and half of what it earns goes to the victor. The one thing it may declare is war on its victor: the first time
 * changes nothing by itself, and the second (Nation.revolt counts them) makes it free, and at war with the victor. If it
 * accepts a peace offer from the victor in between, the count starts over.
 */

/** How many declarations of war on its victor, with no peace between, free a vassal. */
export const REVOLT_DECLARATIONS = 2

/** The middle morale of the nation's own regions (not its vassals'), rounded; of an even number, the mean of the middle two. Null with no region. */
export function medianMorale(world: World, nationId: string): number | null {
  const all = world.regions.filter((region) => region.ownerId === nationId).map((region) => region.morale).sort((a, b) => a - b)
  if (all.length === 0) return null
  const upper = Math.floor(all.length / 2)
  return Math.round(all.length % 2 === 1 ? all[upper]! : (all[upper - 1]! + all[upper]!) / 2)
}

/** Whether `vassal` has declared war on `lord`, its victor, and not made peace since. */
export function isRevolting(vassal: Pick<Nation, "vassalOf" | "revolt">, lord: Pick<Nation, "id">): boolean {
  return vassal.vassalOf === lord.id && (vassal.revolt ?? 0) > 0
}

/** The victor a vassal serves, or undefined for a nation that is its own master (or when the victor is gone). */
export function overlordOf(world: World, nation: Pick<Nation, "vassalOf">): Nation | undefined {
  return nation.vassalOf ? world.nations.find((item) => item.id === nation.vassalOf) : undefined
}

export function isVassal(nation: Pick<Nation, "vassalOf">): boolean {
  return nation.vassalOf !== undefined
}

/** The nation whose wars and alliances this one follows: its victor, or itself. */
export function sovereignId(world: World, nationId: string): string {
  const nation = world.nations.find((item) => item.id === nationId)
  return nation?.vassalOf && world.nations.some((item) => item.id === nation.vassalOf) ? nation.vassalOf : nationId
}

export function vassalsOf(world: World, nationId: string): Nation[] {
  return world.nations.filter((item) => item.vassalOf === nationId)
}

/** The nation itself and its vassals: everyone whose land it may command. */
export function commandedIds(world: World, nationId: string): Set<string> {
  const ids = new Set<string>([nationId])
  for (const vassal of vassalsOf(world, nationId)) ids.add(vassal.id)
  return ids
}

/** Whether the nation may give orders in this region: it owns it, or a vassal of it does. */
export function controls(world: World, nationId: string, region: Pick<Region, "ownerId">): boolean {
  if (region.ownerId === null) return false
  if (region.ownerId === nationId) return true
  return world.nations.find((item) => item.id === region.ownerId)?.vassalOf === nationId
}

/** The ids of the nations a nation's vassals belong to, for the routes of its soldiers: only its vassals, never its allies. */
export function vassalIdSet(world: World, nationId: string): Set<string> {
  return new Set(vassalsOf(world, nationId).map((item) => item.id))
}

/** Why a vassal may not do this, or null when it is free to. `what` is a verb phrase such as "enlist soldiers". */
export function vassalRefusal(world: World, nation: Nation, what: string): string | null {
  if (!isVassal(nation)) return null
  const lord = overlordOf(world, nation)
  return `${nation.name} is a vassal${lord ? ` of ${lord.name}` : ""} and cannot ${what}.`
}

/**
 * A vassal whose victor holds nothing at all any more (no land, boats or orders) is free again. Called once per tick,
 * before the game's ending is judged.
 */
export function releaseVassalsOfFallen(world: World): void {
  for (const nation of world.nations) {
    if (!nation.vassalOf) continue
    const lord = world.nations.find((item) => item.id === nation.vassalOf)
    if (lord && !isEliminated(world, lord.id)) continue
    delete nation.vassalOf
    delete nation.revolt
    pushLog(world, {
      tick: world.tick,
      audience: "public",
      text: `${nation.name} is free: ${lord ? `${lord.name} has fallen` : "its victor is gone"}, and it is a vassal no longer.`,
    })
  }
}
