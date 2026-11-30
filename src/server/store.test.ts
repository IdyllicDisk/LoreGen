import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createWorld } from "../sim/index.js"
import { Store, hashToken, looksLikeSave, newToken } from "./store.js"
import type { SaveData } from "./store.js"

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "loregen-store-"))
}

function sample(tick = 0, savedAt = Date.UTC(2026, 10, 29)): SaveData {
  const world = createWorld({ seed: 5 })
  world.tick = tick
  return { version: 1, savedAt, lastTickAt: savedAt, world, players: { [hashToken("a".repeat(48))]: "river-league" } }
}

test("tokens are random, hashed and never stored in the clear", () => {
  const a = newToken()
  const b = newToken()
  assert.match(a, /^[0-9a-f]{48}$/)
  assert.notEqual(a, b)
  assert.notEqual(hashToken(a), a)
  assert.equal(hashToken(a), hashToken(a))
})

test("a missing save loads as null; a saved world loads back unchanged", async () => {
  const dir = await tempDir()
  try {
    const store = new Store(path.join(dir, "nested", "data"))
    assert.equal(await store.load(), null)
    const data = sample(12)
    await store.save(data)
    assert.deepEqual(await store.load(), data)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("each save keeps the previous one as a backup and one snapshot per day", async () => {
  const dir = await tempDir()
  try {
    const store = new Store(dir)
    await store.save(sample(1, Date.UTC(2026, 10, 29, 8)))
    await store.save(sample(2, Date.UTC(2026, 10, 29, 20)))
    await store.save(sample(3, Date.UTC(2026, 10, 30, 1)))
    assert.equal((await store.load())?.world.tick, 3)
    assert.deepEqual((await readdir(path.join(dir, "snapshots"))).sort(), ["world-2026-11-29.json", "world-2026-11-30.json"])
    assert.ok((await readdir(dir)).includes("world.json.bak"))
    assert.ok(!(await readdir(dir)).includes("world.json.tmp"), "no temp file is left behind")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a corrupt save falls back to the backup", async () => {
  const dir = await tempDir()
  try {
    const store = new Store(dir)
    await store.save(sample(1))
    await store.save(sample(2))
    await writeFile(store.file, "{ this is not json", "utf8")
    assert.equal((await store.load())?.world.tick, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("if nothing readable remains, load refuses instead of starting a new world", async () => {
  const dir = await tempDir()
  try {
    const store = new Store(dir)
    await mkdir(dir, { recursive: true })
    await writeFile(store.file, "garbage", "utf8")
    await assert.rejects(() => store.load(), /Refusing to start a new world/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("concurrent saves are applied in order", async () => {
  const dir = await tempDir()
  try {
    const store = new Store(dir)
    await Promise.all([store.save(sample(1)), store.save(sample(2)), store.save(sample(3))])
    assert.equal((await store.load())?.world.tick, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("looksLikeSave rejects malformed data", () => {
  assert.equal(looksLikeSave(null), false)
  assert.equal(looksLikeSave({}), false)
  assert.equal(looksLikeSave({ ...sample(), version: 2 }), false)
  assert.equal(looksLikeSave({ ...sample(), world: { seed: 1 } }), false)
  assert.equal(looksLikeSave(sample()), true)
})
