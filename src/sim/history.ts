import { orderText } from "./orderline.js"
import type { GameOrder, PastCommand, PastOutcome, World } from "./types.js"

/** How many finished commands a nation keeps. The oldest are dropped first. */
export const PAST_COMMAND_LIMIT = 80

function outcomeOf(order: GameOrder): PastOutcome {
  if (order.status === "resolved") return "finished"
  return order.cancelled ? "cancelled" : "interrupted"
}

/**
 * Copies every order that has stopped being in progress into its nation's pastCommands, once. Orders stay in the world
 * for a while after they end, so this can run at the end of each tick and still see them all. Bots keep no history: nobody
 * reads it.
 */
export function archiveFinishedOrders(world: World): void {
  for (const order of world.orders) {
    if (order.status === "active" || order.archived) continue
    order.archived = true
    const nation = world.nations.find((item) => item.id === order.nationId)
    if (!nation || nation.isBot) continue
    // A resolved order ended on the tick it was due; one that was stopped ended on the tick it was found out.
    const endedTick = order.status === "resolved" ? Math.min(order.resolvesAtTick, world.tick) : world.tick
    const record: PastCommand = { id: order.id, text: order.line ?? orderText(world, order), startedTick: order.startedTick, endedTick, outcome: outcomeOf(order) }
    const past = (nation.pastCommands ??= [])
    past.push(record)
    // Keep the history in the order things ended, even when one tick finishes several commands.
    past.sort((a, b) => a.endedTick - b.endedTick)
    if (past.length > PAST_COMMAND_LIMIT) past.splice(0, past.length - PAST_COMMAND_LIMIT)
  }
}
