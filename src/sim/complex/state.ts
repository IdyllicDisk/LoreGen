// What the bot governments remember between ticks: recent invasions, so they can tell aggressors from defenders and
// come to the aid of their victims. Personalities are not stored: they follow from the seed (see personality.ts).

import type { World } from "../types.js"
import { personality, type Personality } from "./personality.js"

export interface Incident {
  orderId: string
  tick: number
  attacker: string
  victim: string
  regionId: number
  /** The victim was weak: an empty region, or a nation with less than half the attacker's soldiers. */
  vulnerable: boolean
  /** The attack answered an earlier aggression by the victim, so it does not count against the attacker. */
  response?: boolean
}

export interface BotMemory {
  version: 1
  incidents: Incident[]
  /** Attack orders already recorded, by order id, with the tick they were first seen. */
  seen: Record<string, number>
  /** Homeland slots left for players: bots never invade them while they are unclaimed. */
  reserved: number[]
}

/** How long an invasion is remembered. */
export const MEMORY_TICKS = 180

/** Gives a world its bot memory if it has none (new worlds, and saves from before bots had personalities). */
export function ensureBotMemory(world: World): BotMemory {
  if (!world.botMemory || world.botMemory.version !== 1) {
    world.botMemory = { version: 1, incidents: [], seen: {}, reserved: [...(world.playerStarts ?? [])] }
  }
  return world.botMemory
}

export function governmentOf(world: World, nationId: string): Personality {
  return personality(world.seed, `government:${nationId}`)
}

export function regionalOf(world: World, region: { id: number; code?: string }): Personality {
  return personality(world.seed, `region:${region.code ?? region.id}`)
}

/** Records actual invasion orders, including failed invasions; one entry per order, not per tick. */
export function observeInvasions(world: World, justifiedOrderId?: string): void {
  const s = world.botMemory
  if (!s) return
  const cutoff = world.tick - MEMORY_TICKS
  s.incidents = s.incidents.filter((incident) => incident.tick >= cutoff)
  for (const [id, tick] of Object.entries(s.seen)) {
    if (tick < cutoff && !world.orders.some((order) => order.id === id && order.status === "active")) delete s.seen[id]
  }
  for (const order of world.orders) {
    if (order.type !== "attack" || order.status !== "active" || s.seen[order.id] !== undefined) continue
    s.seen[order.id] = world.tick
    const target = world.regions.find((region) => region.id === order.targetRegionId)
    if (!target?.ownerId || target.ownerId === order.nationId) continue
    const victim = target.ownerId
    const defenders = world.regions.filter((region) => region.ownerId === victim).reduce((sum, region) => sum + region.soldiers, 0)
    const attackers = world.regions.filter((region) => region.ownerId === order.nationId).reduce((sum, region) => sum + region.soldiers, 0) + order.lockedSoldiers
    const nation = world.nations.find((item) => item.id === order.nationId)
    const response =
      order.id === justifiedOrderId ||
      s.incidents.some(
        (incident) => incident.attacker === victim && !incident.response && (incident.victim === order.nationId || nation?.alliances.some((alliance) => alliance.nationId === incident.victim)),
      )
    s.incidents.push({
      orderId: order.id,
      tick: world.tick,
      attacker: order.nationId,
      victim,
      regionId: target.id,
      vulnerable: target.soldiers <= 1 || defenders * 2 < attackers,
      response,
    })
  }
}
