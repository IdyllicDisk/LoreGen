import { acceptOrder, atWar, slotsUsed } from "./orders.js"
import { slotLimit } from "./formulas.js"
import { nationById } from "./map.js"
import type { OrderDraft, World } from "./types.js"

/** One scripted order per bot per tick, using the same rules as a player. */
export function issueBotOrders(world: World): void {
  for (const nation of world.nations) {
    if (!nation.isBot) continue
    if (slotsUsed(world, nation.id) >= slotLimit(nation.skill)) continue
    const draft = botIntent(world, nation.id)
    if (!draft) continue
    acceptOrder(world, nation.id, draft)
  }
}

export function botIntent(world: World, nationId: string): OrderDraft | null {
  const nation = nationById(world, nationId)
  if (!nation) return null
  const owned = world.regions
    .filter((region) => region.ownerId === nationId)
    .sort((a, b) => a.id - b.id)

  for (const region of owned) {
    if (region.soldiers < 24) continue
    const targets = region.neighbors
      .map((id) => world.regions.find((item) => item.id === id))
      .filter((item): item is NonNullable<typeof item> => item != null && item.ownerId != null && item.ownerId !== nationId)
      .sort((a, b) => a.id - b.id)
    for (const target of targets) {
      if (target.soldiers + 8 < region.soldiers) {
        return { type: "attack", fromRegionId: region.id, targetRegionId: target.id, soldiers: region.soldiers - 6 }
      }
    }
  }

  if (nation.wealth < 400) {
    const fields = owned
      .filter((region) => region.workers >= 6)
      .sort((a, b) => b.farmability - a.farmability || a.id - b.id)
    const field = fields[0]
    if (field) {
      return { type: "develop", targetRegionId: field.id, workers: Math.min(8, field.workers - 2), focus: "farm" }
    }
  }

  const neighborNations = new Set<string>()
  for (const region of owned) {
    for (const id of region.neighbors) {
      const owner = world.regions.find((item) => item.id === id)?.ownerId
      if (owner && owner !== nationId) neighborNations.add(owner)
    }
  }
  const candidates = [...neighborNations].sort()
  for (const otherId of candidates) {
    if (nation.alliances.some((item) => item.nationId === otherId)) continue
    if (atWar(world, nationId, otherId)) continue
    const other = nationById(world, otherId)
    if (!other) continue
    const selfRegions = owned.length
    const otherRegions = world.regions.filter((region) => region.ownerId === otherId).length
    if (otherRegions <= selfRegions) return { type: "alliance", targetRegionId: -1, allyNationId: otherId }
  }
  return null
}
