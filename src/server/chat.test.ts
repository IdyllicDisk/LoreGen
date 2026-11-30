import assert from "node:assert/strict"
import { test } from "node:test"
import { CHAT_GLOBAL_KEPT, CHAT_MAX_LENGTH, CHAT_PRIVATE_KEPT_PER_PAIR, CHAT_RATE_MAX, CHAT_RATE_WINDOW_MS, ChatLog, cleanChatText } from "./chat.js"

test("chat text is tidied, stripped of invisible characters and capped", () => {
  assert.equal(cleanChatText("  hello   there \n friend\t"), "hello there friend")
  assert.equal(cleanChatText("a\u0000b‮c​d"), "abcd")
  assert.equal(cleanChatText("   \n\t "), null)
  assert.equal(cleanChatText("​‮"), null)
  assert.equal(cleanChatText(42), null)
  assert.equal(cleanChatText(undefined), null)
  assert.equal(cleanChatText("x".repeat(CHAT_MAX_LENGTH + 50))?.length, CHAT_MAX_LENGTH)
  // Characters outside the basic plane count once and are never split in half.
  const long = cleanChatText("😀".repeat(CHAT_MAX_LENGTH + 5))!
  assert.equal(Array.from(long).length, CHAT_MAX_LENGTH)
  assert.equal(cleanChatText("<b onclick=x>hi</b>"), "<b onclick=x>hi</b>", "markup is stored as text; the page never parses it")
})

test("each nation sees global chat and only its own private chats", () => {
  const log = new ChatLog()
  log.add({ at: 1, scope: "global", fromId: "a", fromName: "A", text: "hello all" })
  log.add({ at: 2, scope: "private", fromId: "a", fromName: "A", toId: "b", toName: "B", text: "just us" })
  log.add({ at: 3, scope: "private", fromId: "c", fromName: "C", toId: "a", toName: "A", text: "psst" })
  const texts = (id: string | null): string[] => log.historyFor(id).map((m) => m.text)
  assert.deepEqual(texts("a"), ["hello all", "just us", "psst"])
  assert.deepEqual(texts("b"), ["hello all", "just us"])
  assert.deepEqual(texts("c"), ["hello all", "psst"])
  assert.deepEqual(texts("d"), ["hello all"])
  assert.deepEqual(texts(null), ["hello all"], "spectators read global chat only")
})

test("old messages are dropped per conversation, never across conversations", () => {
  const log = new ChatLog()
  log.add({ at: 0, scope: "private", fromId: "a", fromName: "A", toId: "b", toName: "B", text: "keep me" })
  for (let i = 0; i < CHAT_GLOBAL_KEPT + 20; i++) log.add({ at: i, scope: "global", fromId: "a", fromName: "A", text: `g${i}` })
  for (let i = 0; i < CHAT_PRIVATE_KEPT_PER_PAIR + 10; i++) {
    log.add({ at: i, scope: "private", fromId: i % 2 ? "b" : "a", fromName: "x", toId: i % 2 ? "a" : "b", toName: "y", text: `p${i}` })
  }
  const all = log.historyFor("a")
  assert.equal(all.filter((m) => m.scope === "global").length, CHAT_GLOBAL_KEPT)
  assert.equal(all.filter((m) => m.scope === "global")[0]!.text, "g20", "the oldest global lines went first")
  const pair = all.filter((m) => m.scope === "private")
  assert.equal(pair.length, CHAT_PRIVATE_KEPT_PER_PAIR)
  assert.equal(pair.at(-1)!.text, `p${CHAT_PRIVATE_KEPT_PER_PAIR + 9}`)

  // A busy pair does not push out someone else's private chat.
  const other = new ChatLog()
  other.add({ at: 0, scope: "private", fromId: "c", fromName: "C", toId: "d", toName: "D", text: "safe" })
  for (let i = 0; i < CHAT_PRIVATE_KEPT_PER_PAIR * 2; i++) other.add({ at: i, scope: "private", fromId: "a", fromName: "A", toId: "b", toName: "B", text: `n${i}` })
  assert.deepEqual(other.historyFor("c").map((m) => m.text), ["safe"])
})

test("message ids keep rising after a save and reload, and a damaged save is tolerated", () => {
  const log = new ChatLog()
  log.add({ at: 1, scope: "global", fromId: "a", fromName: "A", text: "one" })
  log.add({ at: 2, scope: "global", fromId: "a", fromName: "A", text: "two" })
  const reloaded = new ChatLog(JSON.parse(JSON.stringify(log.snapshot())))
  assert.equal(reloaded.add({ at: 3, scope: "global", fromId: "b", fromName: "B", text: "three" }).id, 3)

  const messy = new ChatLog([
    { id: 5, at: 1, scope: "global", fromId: "a", fromName: "A", text: "fine" },
    { id: "6", at: 1, scope: "global", fromId: "a", fromName: "A", text: "string id" },
    { id: 7, at: 1, scope: "private", fromId: "a", fromName: "A", text: "no recipient" },
    { id: 8, at: 1, scope: "shout", fromId: "a", fromName: "A", text: "bad scope" },
    null,
    "junk",
  ])
  assert.deepEqual(messy.historyFor(null).map((m) => m.text), ["fine"])
  assert.equal(messy.add({ at: 2, scope: "global", fromId: "a", fromName: "A", text: "next" }).id, 6)
  assert.doesNotThrow(() => new ChatLog("not a list"))
  assert.doesNotThrow(() => new ChatLog(undefined))
})

test("posting is rate limited per nation, and the allowance returns with time", () => {
  const log = new ChatLog()
  for (let i = 0; i < CHAT_RATE_MAX; i++) assert.equal(log.allow("a", 1000 + i), true)
  assert.equal(log.allow("a", 1100), false)
  assert.equal(log.allow("b", 1100), true, "another nation is unaffected")
  assert.equal(log.allow("a", 1000 + CHAT_RATE_WINDOW_MS + CHAT_RATE_MAX), true)
})

test("clearing the log empties it and restarts the numbering", () => {
  const log = new ChatLog()
  log.add({ at: 1, scope: "global", fromId: "a", fromName: "A", text: "one" })
  log.clear()
  assert.deepEqual(log.historyFor("a"), [])
  assert.equal(log.add({ at: 2, scope: "global", fromId: "a", fromName: "A", text: "again" }).id, 1)
})
