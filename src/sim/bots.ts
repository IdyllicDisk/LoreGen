import { acceptOrder, allianceBlockReason, atWar, slotsUsed } from "./orders.js"
import { BOT_ALLIANCE_TICKS, foodUpkeep, movementCost, slotLimit } from "./formulas.js"
import { nationById } from "./map.js"
import type { OrderDraft, Region, World } from "./types.js"

/** A bot farms a region whose food would not last this many ticks of upkeep (its "need"). */
const FOOD_RUNWAY_TICKS = 8
/** Food below which a bot farms regardless of how few people eat it. */
const FOOD_FLOOR = 10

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

  // Keep every region fed first: farm wherever the food on hand will not last, hungriest region first.
  const farming = new Set(
    world.orders
      .filter((order) => order.status === "active" && order.type === "develop" && order.focus === "farm")
      .map((order) => order.targetRegionId),
  )
  const need = (region: Region) => Math.max(FOOD_FLOOR, foodUpkeep(region.workers + region.soldiers) * FOOD_RUNWAY_TICKS)
  const hungry = owned
    .filter((region) => region.workers >= 1 && !farming.has(region.id))
    .filter((region) => region.resources.food < need(region))
    .sort((a, b) => a.resources.food - b.resources.food || a.id - b.id)
  if (hungry[0]) {
    return { type: "develop", targetRegionId: hungry[0].id, workers: Math.min(14, hungry[0].workers), focus: "farm" }
  }

  // Poor land and too few workers cannot always feed themselves, so fed regions send food to regions about to run dry.
  const supplied = new Set(world.orders.filter((order) => order.status === "active" && order.type === "move" && order.unit === "food").map((order) => order.targetRegionId))
  const starving = owned
    .filter((region) => !supplied.has(region.id) && region.resources.food < foodUpkeep(region.workers + region.soldiers) * 3 + 1)
    .sort((a, b) => a.resources.food - b.resources.food || a.id - b.id)
  for (const target of starving) {
    const donors = owned
      .filter((region) => region.id !== target.id && region.resources.food - need(region) >= FOOD_FLOOR)
      .sort((a, b) => b.resources.food - need(b) - (a.resources.food - need(a)) || a.id - b.id)
    for (const donor of donors) {
      if (movementCost(world.regions, donor.id, target.id, nationId, false) == null) continue
      const amount = Math.min(donor.resources.food - need(donor), need(target))
      return { type: "move", fromRegionId: donor.id, targetRegionId: target.id, unit: "food", amount }
    }
  }

  for (const region of owned) {
    if (region.soldiers < 24) continue
    const targets = region.neighbors
      .map((id) => world.regions.find((item) => item.id === id))
      .filter((item): item is NonNullable<typeof item> => item != null && item.ownerId != null && item.ownerId !== nationId)
      // Bots keep faith with their allies: breaking an alliance costs every region morale.
      .filter((item) => !nation.alliances.some((alliance) => alliance.nationId === item.ownerId))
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

  // Every bot works towards an alliance with every other bot, wherever it lies, until none is left.
  for (const other of world.nations) {
    if (!other.isBot || other.id === nationId) continue
    if (nation.alliances.some((item) => item.nationId === other.id)) continue
    if (!world.regions.some((region) => region.ownerId === other.id)) continue
    if (atWar(world, nationId, other.id) || allianceBlockReason(world, nationId, other.id)) continue
    return { type: "alliance", targetRegionId: -1, allyNationId: other.id, ticks: BOT_ALLIANCE_TICKS }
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
    if (allianceBlockReason(world, nationId, otherId)) continue
    const other = nationById(world, otherId)
    if (!other) continue
    const selfRegions = owned.length
    const otherRegions = world.regions.filter((region) => region.ownerId === otherId).length
    if (otherRegions <= selfRegions) return { type: "alliance", targetRegionId: -1, allyNationId: otherId, ticks: BOT_ALLIANCE_TICKS }
  }
  return null
}
