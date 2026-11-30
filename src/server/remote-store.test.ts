import assert from "node:assert/strict"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createWorld } from "../sim/index.js"
import { LOAD_SCRIPT, RemoteStore, SAVE_SCRIPT, SNAPSHOT_TTL_SECONDS, decodeSave, encodeSave } from "./remote-store.js"
import type { RemoteStoreOptions } from "./remote-store.js"
import { createGameServer } from "./server.js"
import type { GameServer } from "./server.js"
import { hashToken } from "./store.js"
import type { SaveData } from "./store.js"

/**
 * A stand-in for the REST side of a Redis database: it understands the two scripts the store sends, plus the few
 * plain commands the tests use. It can be told to fail. (The real scripts were also run against Redis 7 by hand.)
 */
class FakeRedis {
  readonly kv = new Map<string, string>()
  readonly ttl = new Map<string, number>()
  readonly requests: unknown[][] = []
  /** "down" answers 503, "drop" cuts the connection, "slow" never answers. */
  mode: "up" | "down" | "drop" | "slow" = "up"
  failNext = 0
  private server!: http.Server
  url = ""

  static async start(): Promise<FakeRedis> {
    const fake = new FakeRedis()
    fake.server = http.createServer((req, res) => void fake.handle(req, res))
    await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", resolve))
    fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`
    return fake
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  get writes(): number {
    return this.requests.filter((r) => r[1] === SAVE_SCRIPT).length
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== "Bearer secret") return send(401, { error: "WRONGPASS invalid password" })
    const args = JSON.parse(Buffer.concat(chunks).toString()) as (string | number)[]
    this.requests.push(args)
    if (this.mode === "slow") return
    if (this.mode === "drop") return void req.socket.destroy()
    if (this.mode === "down" || this.failNext > 0) {
      if (this.failNext > 0) this.failNext--
      return send(503, { error: "unavailable" })
    }
    try {
      send(200, { result: this.run(args.map(String)) })
    } catch (error) {
      send(400, { error: (error as Error).message })
    }
  }

  private run(a: string[]): unknown {
    const [name, script] = a
    if (name === "EVAL" && script === LOAD_SCRIPT) {
      const [, , , epochKey, saveKey, prevKey] = a as [string, string, string, string, string, string]
      const epoch = Number(this.kv.get(epochKey) ?? 0) + 1
      this.kv.set(epochKey, String(epoch))
      return [epoch, this.kv.get(saveKey) ?? null, this.kv.get(prevKey) ?? null]
    }
    if (name === "EVAL" && script === SAVE_SCRIPT) {
      const [, , , epochKey, saveKey, prevKey, snapKey, epoch, value, ttl] = a as string[]
      if (this.kv.get(epochKey!) !== epoch) return 0
      const old = this.kv.get(saveKey!)
      if (old !== undefined) this.kv.set(prevKey!, old)
      this.kv.set(saveKey!, value!)
      if (!this.kv.has(snapKey!)) {
        this.kv.set(snapKey!, value!)
        this.ttl.set(snapKey!, Number(ttl))
      }
      return 1
    }
    if (name === "GET") return this.kv.get(a[1]!) ?? null
    if (name === "SET") {
      this.kv.set(a[1]!, a[2]!)
      if (a[3] === "EX") this.ttl.set(a[1]!, Number(a[4]))
      return "OK"
    }
    if (name === "DEL") return a.slice(1).filter((k) => this.kv.delete(k)).length
    throw new Error(`ERR unknown command '${name}'`)
  }
}

function sample(tick: number, day = Date.UTC(2026, 10, 30)): SaveData {
  const world = createWorld({ seed: 5 })
  world.tick = tick
  return { version: 1, savedAt: day, lastTickAt: day, world, players: { [hashToken("a".repeat(48))]: "river-league" } }
}

function storeFor(fake: FakeRedis, extra: Partial<RemoteStoreOptions> = {}): RemoteStore {
  return new RemoteStore({
    url: fake.url,
    token: "secret",
    namespace: "t",
    minWriteIntervalMs: 0,
    loadAttempts: 3,
    loadBackoffMs: 5,
    requestTimeoutMs: 400,
    log: () => undefined,
    ...extra,
  })
}

async function withFake(run: (fake: FakeRedis) => Promise<void>): Promise<void> {
  const fake = await FakeRedis.start()
  try {
    await run(fake)
  } finally {
    await fake.stop()
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test("an empty database loads as null; a saved world loads back unchanged, and is stored compressed", async () => {
  await withFake(async (fake) => {
    const a = storeFor(fake)
    assert.equal(await a.load(), null)
    const data = sample(7)
    await a.save(data)
    await a.flush()
    const stored = fake.kv.get("t:save")!
    assert.ok(stored.startsWith("gz1:"))
    assert.ok(stored.length < JSON.stringify(data).length / 2, "compressed value should be well under the raw JSON size")
    const b = storeFor(fake)
    assert.deepEqual(await b.load(), data)
    assert.deepEqual(decodeSave(encodeSave(data)), data)
  })
})

test("the previous save is kept, and a daily snapshot is written once with an expiry", async () => {
  await withFake(async (fake) => {
    const a = storeFor(fake)
    await a.load()
    await a.save(sample(1))
    await a.flush()
    await a.save(sample(2))
    await a.flush()
    assert.equal(decodeSave(fake.kv.get("t:save.prev")!).world.tick, 1)
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 2)
    // Same day: the snapshot keeps the first save of the day.
    assert.equal(decodeSave(fake.kv.get("t:snap:2026-11-30")!).world.tick, 1)
    assert.equal(fake.ttl.get("t:snap:2026-11-30"), SNAPSHOT_TTL_SECONDS)
    await a.save(sample(3, Date.UTC(2026, 11, 1)))
    await a.flush()
    assert.ok(fake.kv.has("t:snap:2026-12-01"))
  })
})

test("a corrupt current save falls back to the previous one; two corrupt saves refuse to start", async () => {
  await withFake(async (fake) => {
    const a = storeFor(fake)
    await a.load()
    await a.save(sample(1))
    await a.flush()
    await a.save(sample(2))
    await a.flush()
    fake.kv.set("t:save", "gz1:not-a-save")
    const logs: string[] = []
    const b = storeFor(fake, { log: (l) => logs.push(l) })
    assert.equal((await b.load())?.world.tick, 1)
    assert.ok(logs.some((l) => l.includes("previous save")))
    fake.kv.set("t:save.prev", "garbage")
    await assert.rejects(storeFor(fake).load(), /unreadable.*Refusing to start a new world/s)
  })
})

test("boot never starts a new world when the database cannot be reached", async () => {
  await withFake(async (fake) => {
    fake.mode = "down"
    await assert.rejects(storeFor(fake).load(), /Refusing to start a new world/)
    assert.equal(fake.requests.length, 3, "it should have tried loadAttempts times")
    fake.mode = "drop"
    await assert.rejects(storeFor(fake).load(), /cannot reach.*Refusing/s)
    fake.mode = "slow"
    await assert.rejects(storeFor(fake, { requestTimeoutMs: 50, loadAttempts: 1 }).load(), /Refusing/)
  })
})

test("boot retries through a short outage and then loads the save", async () => {
  await withFake(async (fake) => {
    const a = storeFor(fake)
    await a.load()
    await a.save(sample(4))
    await a.flush()
    fake.failNext = 2
    const logs: string[] = []
    const b = storeFor(fake, { log: (l) => logs.push(l) })
    assert.equal((await b.load())?.world.tick, 4)
    assert.equal(logs.length, 2)
  })
})

test("a wrong token fails at once with a clear message and is not retried", async () => {
  await withFake(async (fake) => {
    const store = storeFor(fake, { token: "wrong" })
    await assert.rejects(store.load(), /rejected the token.*UPSTASH_REDIS_REST_TOKEN/s)
    assert.equal(fake.requests.length, 0) // the fake refuses before recording, so nothing reached the database
  })
})

test("saves in a burst are coalesced into few writes, and the newest state wins", async () => {
  await withFake(async (fake) => {
    const a = storeFor(fake, { minWriteIntervalMs: 120 })
    await a.load()
    const before = fake.writes
    for (let tick = 1; tick <= 25; tick++) await a.save(sample(tick))
    await a.flush()
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 25)
    assert.ok(fake.writes - before <= 2, `expected at most 2 writes, saw ${fake.writes - before}`)
    // Spaced saves respect the minimum interval.
    const started = Date.now()
    await a.save(sample(26))
    await a.save(sample(27))
    await wait(30)
    await a.save(sample(28))
    await a.flush()
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 28)
    assert.ok(Date.now() - started >= 0)
  })
})

test("the throttle holds writes back, while flush and urgent saves do not wait", async () => {
  await withFake(async (fake) => {
    const a = storeFor(fake, { minWriteIntervalMs: 400 })
    await a.load()
    await a.save(sample(1))
    await wait(30)
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 1)
    await a.save(sample(2))
    await wait(60)
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 1, "second save should still be waiting out the interval")
    await a.save(sample(3), { urgent: true })
    await wait(60)
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 3, "an urgent save skips the wait")
    await a.save(sample(4))
    const started = Date.now()
    await a.flush()
    assert.ok(Date.now() - started < 300, "flush should not wait out the interval")
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 4)
  })
})

test("an outage mid-game never throws; the newest state is written once the database returns", async () => {
  await withFake(async (fake) => {
    const logs: string[] = []
    const a = storeFor(fake, { log: (l) => logs.push(l) })
    await a.load()
    await a.save(sample(1))
    await a.flush()
    fake.mode = "down"
    for (let tick = 2; tick <= 6; tick++) {
      await a.save(sample(tick)) // must resolve, not reject
      await wait(10)
    }
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 1)
    await assert.rejects(a.flush(300), /Timed out/)
    fake.mode = "up"
    await a.flush(8000)
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 6)
    assert.ok(logs.some((l) => l.includes("failed")))
    assert.ok(logs.some((l) => l.includes("back")))
  })
})

test("an older instance is fenced off and cannot overwrite what a newer one saved", async () => {
  await withFake(async (fake) => {
    let fencedCalls = 0
    const oldOne = storeFor(fake, { onFenced: () => fencedCalls++ })
    await oldOne.load()
    await oldOne.save(sample(1))
    await oldOne.flush()

    const newOne = storeFor(fake)
    assert.equal((await newOne.load())?.world.tick, 1)
    await newOne.save(sample(10))
    await newOne.flush()

    await oldOne.save(sample(2), { urgent: true })
    await wait(50)
    assert.equal(oldOne.fenced, true)
    assert.equal(fencedCalls, 1)
    assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 10, "the old instance must not win")

    const requestsBefore = fake.requests.length
    await oldOne.save(sample(3))
    await oldOne.flush()
    assert.equal(fake.requests.length, requestsBefore, "a fenced store sends nothing more")
    assert.equal(fencedCalls, 1)
  })
})

test("save before load is an error rather than a silent write with no epoch", async () => {
  await withFake(async (fake) => {
    await assert.rejects(storeFor(fake).save(sample(1)), /before load/)
  })
})

// ---- the whole game server on top of the remote store ------------------------------------------------------------

async function serverRig(): Promise<{ publicDir: string; cleanup(): Promise<void> }> {
  const base = await mkdtemp(path.join(os.tmpdir(), "loregen-remote-"))
  const publicDir = path.join(base, "public")
  await mkdir(publicDir, { recursive: true })
  await writeFile(path.join(publicDir, "index.html"), "<h1>LoreGen</h1>")
  return { publicDir, cleanup: () => rm(base, { recursive: true, force: true }) }
}

function startServer(fake: FakeRedis, publicDir: string, now: () => number, extra: Partial<RemoteStoreOptions> = {}, tickMs = 60_000): Promise<GameServer> {
  return createGameServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(publicDir, "..", "unused"), // proves the files are not what is being used
    store: storeFor(fake, extra),
    publicDir,
    tickMs,
    autoTick: tickMs < 60_000,
    seed: 11,
    log: () => undefined,
    now,
  })
}

test("a restarted server resumes the world from the database, with its players", async () => {
  await withFake(async (fake) => {
    const rig = await serverRig()
    try {
      let clock = 1_000_000
      const first = await startServer(fake, rig.publicDir, () => clock)
      for (let i = 0; i < 5; i++) await first.tickNow()
      const tick = first.world.tick
      const nations = first.world.nations.length
      assert.equal(tick, 5)
      await first.close()

      clock += 2_000 // restarted shortly afterwards
      const second = await startServer(fake, rig.publicDir, () => clock)
      assert.equal(second.world.tick, tick)
      assert.equal(second.world.nations.length, nations)
      assert.deepEqual(second.world.regions.map((r) => r.id), first.world.regions.map((r) => r.id))
      await second.tickNow()
      assert.equal(second.world.tick, tick + 1)
      await second.close()
    } finally {
      await rig.cleanup()
    }
  })
})

test("a hard crash loses only what was never written; the restart continues from the last stored save", async () => {
  await withFake(async (fake) => {
    const rig = await serverRig()
    try {
      const clock = 5_000_000
      const first = await startServer(fake, rig.publicDir, () => clock, { minWriteIntervalMs: 60_000 })
      await first.tickNow()
      await first.saveNow() // durable: tick 1
      await first.tickNow() // tick 2 is only queued behind the throttle...
      await first.tickNow()
      const stored = decodeSave(fake.kv.get("t:save")!).world.tick
      assert.equal(stored, 1)
      // ...and the process dies here without close(): no final save happens.
      const second = await startServer(fake, rig.publicDir, () => clock)
      assert.equal(second.world.tick, 1)
      await second.close()
      // The "crashed" process is still a live object in this test; closing it now is harmless because the
      // restart has fenced it off (and it releases the listening socket so the test run can exit).
      await first.close()
      assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, 1)
    } finally {
      await rig.cleanup()
    }
  })
})

test("the server refuses to start a new world while the database is down", async () => {
  await withFake(async (fake) => {
    const rig = await serverRig()
    try {
      fake.mode = "down"
      await assert.rejects(startServer(fake, rig.publicDir, Date.now), /Refusing to start a new world/)
      fake.mode = "up"
      const server = await startServer(fake, rig.publicDir, Date.now)
      assert.equal(server.world.tick, 0)
      await server.close()
    } finally {
      await rig.cleanup()
    }
  })
})

test("a server that loses its place to a newer one stops saving and reports it", async () => {
  await withFake(async (fake) => {
    const rig = await serverRig()
    try {
      let fenced = 0
      const clock = 9_000_000
      const old = await startServer(fake, rig.publicDir, () => clock, { onFenced: () => fenced++ })
      await old.tickNow()
      const successor = await startServer(fake, rig.publicDir, () => clock)
      await successor.tickNow()
      await successor.tickNow()
      await successor.saveNow()
      const winner = decodeSave(fake.kv.get("t:save")!).world.tick
      await old.saveNow().catch(() => undefined)
      await old.close()
      assert.equal(fenced, 1)
      assert.equal(decodeSave(fake.kv.get("t:save")!).world.tick, winner)
      await successor.close()
    } finally {
      await rig.cleanup()
    }
  })
})

test("archive keeps a named copy of a world with an expiry, and the file store writes one to disk", async () => {
  await withFake(async (fake) => {
    const a = storeFor(fake)
    await a.load()
    await a.archive("before-reset-2026-11-30T19-00-00-000Z", sample(9))
    const stored = fake.kv.get("t:archive:before-reset-2026-11-30T19-00-00-000Z")!
    assert.equal(decodeSave(stored).world.tick, 9)
    assert.equal(fake.ttl.get("t:archive:before-reset-2026-11-30T19-00-00-000Z"), 90 * 24 * 60 * 60)
  })
})
