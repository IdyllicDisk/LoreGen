import { pushLog } from "./map.js"
import { isVassal, sovereignId } from "./vassal.js"
import type { GameOver, Nation, World } from "./types.js"

/** Nations that still hold at least one region. */
export function survivors(world: World): Nation[] {
  const holding = new Set<string>()
  for (const region of world.regions) if (region.ownerId) holding.add(region.ownerId)
  return world.nations.filter((nation) => holding.has(nation.id))
}

/** A nation with nothing left: no region, no boat and no order in progress. (Soldiers or people on an order count as an order.) */
export function isEliminated(world: World, nationId: string): boolean {
  if (world.regions.some((region) => region.ownerId === nationId)) return false
  if (world.boats.some((boat) => boat.nationId === nationId)) return false
  return !world.orders.some((order) => order.nationId === nationId && order.status === "active")
}

/**
 * Tells everyone, in the public chat, of each nation that holds no region now: "The nation of X has been destroyed." Said once
 * for each fall; a nation that wins a region back (by landing from a boat, say) can be destroyed again later. Called once per tick.
 */
export function announceDestroyed(world: World): void {
  const holding = new Set<string>()
  for (const region of world.regions) if (region.ownerId) holding.add(region.ownerId)
  for (const nation of world.nations) {
    if (holding.has(nation.id)) {
      nation.destroyed = false
    } else if (!nation.destroyed) {
      nation.destroyed = true
      pushLog(world, { tick: world.tick, audience: "public", text: `The nation of ${nation.name} has been destroyed.` })
    }
  }
}

function alliedWith(nation: Nation, otherId: string): boolean {
  return nation.alliances.some((item) => item.nationId === otherId)
}

/** True when every pair in the group is allied, as seen from both sides. (Vassals are not in the group: they stand where their victor stands.) */
export function fullyAllied(group: Nation[]): boolean {
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      const a = group[i]!
      const b = group[j]!
      if (!alliedWith(a, b.id) || !alliedWith(b, a.id)) return false
    }
  }
  return true
}

/**
 * Has the game been won? Either one nation is all that still holds land, or every surviving nation is allied
 * with every other (and then the wealthiest of them wins). Nothing ends before a player has
 * founded a nation, so an empty world is never over.
 */
export function checkEnding(world: World): GameOver | null {
  if (world.gameOver) return world.gameOver
  if (!world.nations.some((nation) => !nation.isBot)) return null
  const holding = survivors(world)
  // A victor and its vassals are one side: only the victors count.
  const sides = [...new Set(holding.map((nation) => sovereignId(world, nation.id)))]
    .map((id) => world.nations.find((nation) => nation.id === id))
    .filter((nation): nation is Nation => nation !== undefined)
  const alive = sides.filter((nation) => !isVassal(nation))
  if (alive.length === 1) return { tick: world.tick, reason: "last-standing", winnerNationId: alive[0]!.id }
  if (alive.length >= 2 && fullyAllied(alive)) {
    const regions = (nation: Nation): number => world.regions.filter((region) => region.ownerId === nation.id).length
    const richest = [...alive].sort((a, b) => b.wealth - a.wealth || regions(b) - regions(a) || a.id.localeCompare(b.id))[0]!
    return { tick: world.tick, reason: "all-allied", winnerNationId: richest.id }
  }
  return null
}

/** Records the end. Everyone is told the game is over; only the winner is told they won. */
export function declareEnding(world: World, over: GameOver): void {
  world.gameOver = over
  const last = over.reason === "last-standing"
  pushLog(world, {
    tick: world.tick,
    audience: "public",
    text: last ? "The game has ended. Only one nation still holds land." : "The game has ended. Every surviving nation is allied with every other.",
  })
  const winner = world.nations.find((nation) => nation.id === over.winnerNationId)
  if (!winner) return
  pushLog(world, {
    tick: world.tick,
    audience: winner.id,
    text: last
      ? `Victory! ${winner.name} is the last nation standing.`
      : `Victory! Every surviving nation stands allied, and ${winner.name} is the wealthiest of them with ${winner.wealth}.`,
  })
}
