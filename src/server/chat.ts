// Chat is kept outside the simulation: it is not part of the deterministic world, only of the saved game.

export interface ChatMessage {
  id: number
  /** Wall-clock time the message was accepted (ms since epoch). */
  at: number
  scope: "global" | "private"
  fromId: string
  fromName: string
  /** Private messages only. */
  toId?: string
  toName?: string
  text: string
}

export const CHAT_MAX_LENGTH = 300
export const CHAT_GLOBAL_KEPT = 200
export const CHAT_PRIVATE_KEPT_PER_PAIR = 100
export const CHAT_RATE_WINDOW_MS = 15_000
export const CHAT_RATE_MAX = 6

// Control characters, zero-width characters and the bidirectional overrides that can make text read backwards.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g

/** Returns the text ready to store, or null when nothing is left after cleaning. */
export function cleanChatText(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const text = raw.replace(/\s+/g, " ").replace(INVISIBLE, "").trim()
  if (!text) return null
  return Array.from(text).slice(0, CHAT_MAX_LENGTH).join("")
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

function isMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object") return false
  const m = value as Record<string, unknown>
  if (typeof m.id !== "number" || !Number.isInteger(m.id) || m.id < 1) return false
  if (typeof m.at !== "number" || !Number.isFinite(m.at)) return false
  if (typeof m.fromId !== "string" || typeof m.fromName !== "string" || typeof m.text !== "string") return false
  if (m.scope === "global") return true
  return m.scope === "private" && typeof m.toId === "string" && typeof m.toName === "string"
}

export class ChatLog {
  private messages: ChatMessage[] = []
  private nextId = 1
  private stamps = new Map<string, number[]>()

  /** `saved` comes straight from a save file, so anything malformed in it is dropped rather than trusted. */
  constructor(saved?: unknown) {
    if (Array.isArray(saved)) {
      this.messages = saved.filter(isMessage).sort((a, b) => a.id - b.id)
      this.nextId = (this.messages.at(-1)?.id ?? 0) + 1
    }
  }

  /** Whether this nation may post now. Counts the attempt when it does. */
  allow(nationId: string, t: number): boolean {
    const recent = (this.stamps.get(nationId) ?? []).filter((stamp) => t - stamp < CHAT_RATE_WINDOW_MS)
    if (recent.length >= CHAT_RATE_MAX) {
      this.stamps.set(nationId, recent)
      return false
    }
    recent.push(t)
    this.stamps.set(nationId, recent)
    return true
  }

  add(fields: Omit<ChatMessage, "id">): ChatMessage {
    const message: ChatMessage = { id: this.nextId++, ...fields }
    this.messages.push(message)
    this.trim(message)
    return message
  }

  /** Everything this nation may see: global chat, and private chats it took part in. Spectators (null) see global only. */
  historyFor(nationId: string | null): ChatMessage[] {
    return this.messages.filter((m) => m.scope === "global" || (nationId !== null && (m.fromId === nationId || m.toId === nationId)))
  }

  snapshot(): ChatMessage[] {
    return this.messages.map((m) => ({ ...m }))
  }

  clear(): void {
    this.messages = []
    this.nextId = 1
    this.stamps.clear()
  }

  private trim(added: ChatMessage): void {
    const same = (m: ChatMessage): boolean =>
      added.scope === "global" ? m.scope === "global" : m.scope === "private" && pairKey(m.fromId, m.toId ?? "") === pairKey(added.fromId, added.toId ?? "")
    const limit = added.scope === "global" ? CHAT_GLOBAL_KEPT : CHAT_PRIVATE_KEPT_PER_PAIR
    let over = this.messages.filter(same).length - limit
    if (over <= 0) return
    this.messages = this.messages.filter((m) => !(same(m) && over-- > 0))
  }
}
