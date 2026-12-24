import { cleanChatText } from "./chat.js"
import type { ClickEntry } from "./store.js"

/** The click log keeps this many entries; the oldest make way for new ones. */
export const CLICKS_KEPT = 5000
export const CLICK_MAX_LENGTH = 100

export function clickLabel(raw: unknown): string | null {
  const text = cleanChatText(raw)
  return text === null ? null : text.slice(0, CLICK_MAX_LENGTH)
}

/** An entry with only the fields the log keeps. Logs saved by an earlier version also held addresses, dropped here. */
export function cleanEntry({ at, nation, admin, what }: ClickEntry): ClickEntry {
  return { at, ...(nation ? { nation } : {}), ...(admin ? { admin } : {}), what }
}

/** The log as the admin reads it: one group for each nation by name, then everyone without one, the newest first. */
export function clicksByNation(clicks: readonly ClickEntry[]): { nation: string | null; entries: ClickEntry[] }[] {
  const groups = new Map<string | null, ClickEntry[]>()
  for (let i = clicks.length - 1; i >= 0; i--) {
    const nation = clicks[i]!.nation ?? null
    const group = groups.get(nation)
    if (group) group.push(clicks[i]!)
    else groups.set(nation, [clicks[i]!])
  }
  return [...groups]
    .map(([nation, entries]) => ({ nation, entries }))
    .sort((a, b) => (a.nation === null ? 1 : b.nation === null ? -1 : a.nation.localeCompare(b.nation)))
}
