import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import WebSocket from "ws"
import { createGameServer } from "./server.js"
import type { GameServer, ServerOptions } from "./server.js"

type Msg = { type: string; [key: string]: any }

class Client {
  readonly inbox: Msg[] = []
  closeCode: number | null = null

  private constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => this.inbox.push(JSON.parse(data.toString()) as Msg))
    ws.on("close", (code) => {
      this.closeCode = code
    })
  }

  static async open(port: number): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const client = new Client(ws)
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve())
      ws.once("error", reject)
    })
    return client
  }

  send(message: unknown): void {
    this.ws.send(typeof message === "string" ? message : JSON.stringify(message))
  }

  /** Waits for the next message of this type that satisfies `where`, discarding messages passed over. */
  async next(type: string, where: (m: Msg) => boolean = () => true, timeoutMs = 3000): Promise<Msg> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const index = this.inbox.findIndex((m) => m.type === type && where(m))
      if (index >= 0) return this.inbox.splice(index, 1)[0]!
      if (Date.now() > deadline) throw new Error(`Timed out waiting for "${type}". Inbox: ${JSON.stringify(this.inbox.map((m) => m.type))}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  async waitClosed(timeoutMs = 3000): Promise<number> {
    const deadline = Date.now() + timeoutMs
    while (this.closeCode === null) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for the socket to close.")
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    return this.closeCode
  }

  async close(): Promise<void> {
    if (this.closeCode !== null) return
    this.ws.close()
    await this.waitClosed()
  }
}

interface Rig {
  base: string
  dataDir: string
  publicDir: string
  start(overrides?: Partial<ServerOptions>): Promise<GameServer>
  cleanup(): Promise<void>
}

async function rig(): Promise<Rig> {
  const base = await mkdtemp(path.join(os.tmpdir(), "loregen-server-"))
  const publicDir = path.join(base, "public")
  const dataDir = path.join(base, "data")
  await mkdir(publicDir, { recursive: true })
  await writeFile(path.join(publicDir, "index.html"), "<h1>LoreGen</h1>")
  await writeFile(path.join(publicDir, ".env"), "SECRET=1")
  await writeFile(path.join(base, "secret.txt"), "top secret")
  const servers: GameServer[] = []
  return {
    base,
    dataDir,
    publicDir,
    async start(overrides = {}) {
      const server = await createGameServer({
        port: 0,
        host: "127.0.0.1",
        dataDir,
        publicDir,
        tickMs: 60_000,
        autoTick: false,
        log: () => undefined,
        ...overrides,
      })
      servers.push(server)
      return server
    },
    async cleanup() {
      for (const server of servers) await server.close()
      await rm(base, { recursive: true, force: true })
    },
  }
}

async function join(server: GameServer, name = "Test Realm"): Promise<{ client: Client; token: string }> {
  const client = await Client.open(server.port)
  await client.next("config")
  client.send({ type: "hello" })
  await client.next("hello")
  client.send({ type: "claim", name })
  const claimed = await client.next("claimed")
  return { client, token: claimed.token as string }
}

test("serves the health check, the map and static files, and refuses anything sneaky", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const root = `http://127.0.0.1:${server.port}`

    const health = await fetch(`${root}/health`)
    assert.equal(health.status, 200)
    assert.equal(((await health.json()) as { ok: boolean }).ok, true)

    const map = (await (await fetch(`${root}/api/map`)).json()) as { regions: unknown[] }
    assert.equal(map.regions.length, server.world.regions.length, "the map endpoint serves the world's own map")

    const page = await fetch(`${root}/`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /LoreGen/)
    assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'self'/)
    assert.equal(page.headers.get("x-content-type-options"), "nosniff")

    assert.equal((await fetch(`${root}/%2e%2e/secret.txt`)).status, 404)
    assert.equal((await fetch(`${root}/..%2fsecret.txt`)).status, 404)
    assert.equal((await fetch(`${root}/.env`)).status, 404)
    assert.equal((await fetch(`${root}/missing.js`)).status, 404)
    assert.equal((await fetch(`${root}/`, { method: "POST" })).status, 405)
  } finally {
    await t.cleanup()
  }
})

test("a player can claim a nation, give orders and see them resolve over ticks", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const spectator = await Client.open(server.port)
    await spectator.next("config")
    spectator.send({ type: "hello" })
    const first = await spectator.next("state")
    assert.equal(first.info, null)
    const slots = server.world.playerStarts!.length
    assert.equal(first.homelandsOpen, slots)
    assert.equal(first.homelandsTotal, slots)
    assert.ok(slots >= 3 && slots <= 10, `${slots} places on a map of ${server.world.regions.length} regions`)

    spectator.send({ type: "command", text: "develop farm at region 1 with 10 workers" })
    assert.equal((await spectator.next("result")).ok, false, "orders need a nation")

    const { client } = await join(server)
    const claimedState = await client.next("state", (m) => m.info !== null)
    assert.equal(claimedState.info.status.name, "Test Realm")
    assert.equal((await spectator.next("state", (m) => m.homelandsOpen === slots - 1)).homelandsOpen, slots - 1)

    const home = claimedState.info.ownRegions[0] as { id: number; name: string }
    client.send({ type: "command", text: `develop farm at ${home.name} with 10 workers` })
    const result = await client.next("result")
    assert.equal(result.ok, true, result.message)
    const ordered = await client.next("state", (m) => m.info?.status.slotsUsed === 1)
    const wealthBefore = ordered.info.status.wealth as number

    for (let i = 0; i < 12; i++) await server.tickNow()
    const done = await client.next("state", (m) => m.info?.status.slotsUsed === 0 && m.tick === 12)
    assert.ok(done.info.status.wealth > wealthBefore, "the harvest was paid")
    assert.ok((done.log as { text: string }[]).some((entry) => entry.text.startsWith("Developed")))

    // Private log lines never reach spectators.
    const watching = await spectator.next("state", (m) => m.tick === 12)
    assert.equal(watching.info, null)
    assert.ok(!(watching.log as { text: string }[]).some((entry) => entry.text.startsWith("Order accepted")))

    client.send({ type: "order", draft: { type: "develop", targetRegionId: home.id, workers: 5, focus: "farm" } })
    assert.equal((await client.next("result")).ok, true)
    client.send({ type: "claim", name: "Second Try" })
    assert.equal((await client.next("result")).ok, false, "one nation per player")

    await client.close()
    await spectator.close()
  } finally {
    await t.cleanup()
  }
})

test("a player founds their nation on the region they clicked", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const client = await Client.open(server.port)
    await client.next("config")
    client.send({ type: "hello" })
    await client.next("hello")
    const pick = server.world.regions.find((region) => region.ownerId === null && !(server.world.playerStarts ?? []).includes(region.id))!

    client.send({ type: "claim", name: "Picky Realm", regionId: "7" })
    assert.equal((await client.next("result")).ok, false, "region ids must be numbers")
    const owned = server.world.regions.find((region) => region.ownerId !== null)!
    client.send({ type: "claim", name: "Picky Realm", regionId: owned.id })
    assert.equal((await client.next("result")).ok, false, "held regions cannot be claimed")

    client.send({ type: "claim", name: "Picky Realm", regionId: pick.id })
    await client.next("claimed")
    const state = await client.next("state", (m) => m.info !== null)
    assert.equal(state.info.ownRegions[0].id, pick.id)
    assert.equal(state.homelandsOpen, server.world.playerStarts!.length - 1)
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("the new commands work over the wire", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const { client } = await join(server)
    const state = await client.next("state", (m) => m.info !== null)
    const home = state.info.ownRegions[0] as { id: number; name: string; defense: number; popMax: number; soldiers: number; farmers: number }
    assert.equal(home.defense, 0)
    assert.ok(home.farmers >= 1 && home.farmers <= 5, "a homeland has farmers from the start")
    assert.equal(home.popMax, 68 + home.farmers, "a new homeland starts full: 40 workers, 28 soldiers and its farmers")

    client.send({ type: "command", text: `enlist 4 workers at ${home.name}` })
    const enlisted = await client.next("result")
    assert.equal(enlisted.ok, true, enlisted.message)
    for (let i = 0; i < 2; i++) await server.tickNow()
    client.send({ type: "order", draft: { type: "mine", targetRegionId: home.id, workers: 3, focus: "stone" } })
    const mined = await client.next("result")
    assert.equal(mined.ok, true, mined.message)

    for (let i = 0; i < 4; i++) await server.tickNow()
    const done = await client.next("state", (m) => m.info?.status.slotsUsed === 0 && m.tick === 6)
    assert.equal(done.info.ownRegions[0].soldiers, home.soldiers + 4)
    const log = done.log as { text: string }[]
    assert.ok(log.some((entry) => entry.text.startsWith("Enlisted 4 workers")))
    assert.ok(log.some((entry) => entry.text.startsWith("Mined")))
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("move orders keep a resource unit over the wire and still refuse anything else", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const { client } = await join(server)
    const state = await client.next("state", (m) => m.info !== null)
    const home = state.info.ownRegions[0] as { id: number }
    const other = home.id === 0 ? 1 : 0

    client.send({ type: "order", draft: { type: "move", fromRegionId: home.id, targetRegionId: other, unit: "timber", amount: 5 } })
    const kept = await client.next("result")
    assert.equal(kept.ok, false)
    assert.match(kept.message, /only travels between regions you own/, "the resource unit reached the sim")

    client.send({ type: "order", draft: { type: "move", fromRegionId: home.id, targetRegionId: other, unit: "gold", amount: 5 } })
    const dropped = await client.next("result")
    assert.equal(dropped.ok, false)
    assert.match(dropped.message, /Move requires workers, soldiers, food, timber, ore or stone/)

    client.send({ type: "command", text: `move 5 stone from ${home.id} to ${other}` })
    const typed = await client.next("result")
    assert.equal(typed.ok, false)
    assert.match(typed.message, /only travels between regions you own/, "the typed command parses too")
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("the world, and each player's login, survive a restart", async () => {
  const t = await rig()
  try {
    const first = await t.start()
    const { client, token } = await join(first, "Lasting Realm")
    for (let i = 0; i < 3; i++) await first.tickNow()
    await client.close()
    const tickBefore = first.world.tick
    await first.close()

    const second = await t.start()
    assert.equal(second.world.tick, tickBefore)
    const again = await Client.open(second.port)
    await again.next("config")
    again.send({ type: "hello", token })
    const hello = await again.next("hello")
    assert.equal(hello.loggedIn, true)
    const state = await again.next("state")
    assert.equal(state.info.status.name, "Lasting Realm")

    again.send({ type: "hello", token: "f".repeat(48) })
    assert.equal((await again.next("hello")).loggedIn, false, "unknown tokens do not log in")
    await again.close()
  } finally {
    await t.cleanup()
  }
})

test("an invite code, when set, gates claiming a nation", async () => {
  const t = await rig()
  try {
    const server = await t.start({ inviteCode: "sesame" })
    const client = await Client.open(server.port)
    assert.equal((await client.next("config")).inviteRequired, true)
    client.send({ type: "claim", name: "Gatecrasher" })
    assert.equal((await client.next("result")).ok, false)
    client.send({ type: "claim", name: "Gatecrasher", invite: "wrong" })
    assert.equal((await client.next("result")).ok, false)
    client.send({ type: "claim", name: "Welcome Guest", invite: "sesame" })
    await client.next("claimed")
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("hostile input is refused without harming the connection or the world", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const client = await Client.open(server.port)
    await client.next("config")

    client.send("not json at all")
    assert.equal((await client.next("error")).message, "Invalid JSON.")
    client.send("[1,2,3]")
    assert.equal((await client.next("error")).message, "Invalid message.")
    client.send({ type: "nonsense" })
    await client.next("error")
    client.send({ type: "order", draft: { type: "develop", targetRegionId: "x", workers: "5" } })
    assert.equal((await client.next("result")).ok, false)
    client.send({ type: "claim", name: { toString: "x" } })
    assert.equal((await client.next("result")).ok, false)
    client.send({ type: "info" })
    await client.next("state")
    assert.equal(client.closeCode, null, "the connection survived")
    await client.close()

    const big = await Client.open(server.port)
    big.send("x".repeat(10_000))
    assert.equal(await big.waitClosed(), 1009, "oversized frames are cut off")

    const spammer = await Client.open(server.port)
    for (let i = 0; i < 60; i++) spammer.send({ type: "info" })
    assert.equal(await spammer.waitClosed(), 1008, "message floods are cut off")
  } finally {
    await t.cleanup()
  }
})

test("after downtime only a limited number of missed ticks is replayed", async () => {
  const t = await rig()
  try {
    const start = Date.UTC(2026, 10, 29, 12)
    const first = await t.start({ autoTick: true, tickMs: 1000, now: () => start })
    assert.equal(first.world.tick, 0)
    await first.close()

    const second = await t.start({ autoTick: true, tickMs: 1000, maxCatchupTicks: 3, now: () => start + 5500 })
    assert.equal(second.world.tick, 3)
    await second.close()

    const third = await t.start({ autoTick: true, tickMs: 1000, maxCatchupTicks: 10, now: () => start + 5500 + 2200 })
    assert.equal(third.world.tick, 5, "two further ticks were missed")
  } finally {
    await t.cleanup()
  }
})

test("a narrator adds faithful flavour text to the log and bad narration is dropped", async () => {
  const t = await rig()
  try {
    let calls = 0
    const server = await t.start({
      narrator: async (input) => {
        calls += 1
        return calls % 2 === 1 ? "The fields were gold that season." : `The harvest brought ${(input.numbers.yield ?? 0) + 1000} wealth.`
      },
    })
    const { client } = await join(server)
    const homeName = server.world.regions.find((region) => region.ownerId === "test-realm")!.name
    client.send({ type: "command", text: `develop farm at ${homeName} with 10 workers` })
    assert.equal((await client.next("result")).ok, true)
    for (let i = 0; i < 12; i++) await server.tickNow()
    const narrated = server.world.log.filter((entry) => entry.narration)
    assert.ok(calls >= 1)
    assert.ok(narrated.every((entry) => entry.narration === "The fields were gold that season."))
    await client.close()
  } finally {
    await t.cleanup()
  }
})

// ---- admin reset ---------------------------------------------------------------------------------------------------

async function connect(server: GameServer): Promise<Client> {
  const client = await Client.open(server.port)
  await client.next("config")
  client.send({ type: "hello" })
  await client.next("hello")
  return client
}

test("admin reset is switched off unless a key is configured", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const client = await Client.open(server.port)
    assert.equal((await client.next("config")).adminEnabled, false)
    client.send({ type: "admin", action: "reset", key: "anything" })
    const reply = await client.next("admin")
    assert.equal(reply.ok, false)
    assert.match(reply.message, /not enabled/)
    assert.equal(server.world.tick, 0)
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("a wrong admin key changes nothing, and repeated wrong keys lock the panel", async () => {
  const t = await rig()
  try {
    const logs: string[] = []
    const server = await t.start({ adminKey: "open-sesame-123", log: (line) => logs.push(line) })
    const { client } = await join(server)
    await server.tickNow()
    const seed = server.world.seed
    assert.equal((await Client.open(server.port).then(async (c) => { const m = await c.next("config"); await c.close(); return m })).adminEnabled, true)

    for (let i = 0; i < 5; i++) {
      client.send({ type: "admin", action: "reset", key: i === 0 ? "" : `guess-${i}` })
      const reply = await client.next("admin")
      assert.equal(reply.ok, false)
      assert.match(reply.message, /not valid/)
    }
    client.send({ type: "admin", action: "reset", key: "open-sesame-123" })
    const locked = await client.next("admin")
    assert.equal(locked.ok, false)
    assert.match(locked.message, /Too many/)

    client.send({ type: "admin", action: "reset" }) // no key at all
    assert.equal((await client.next("admin")).ok, false)
    assert.equal(server.world.tick, 1)
    assert.equal(server.world.seed, seed)
    assert.equal(server.world.nations.some((n) => n.name === "Test Realm"), true)
    assert.ok(!logs.some((line) => line.includes("open-sesame-123") || line.includes("guess-")), "keys must never be logged")
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("the right key erases the world, signs everyone out and builds a new map that survives a restart", async () => {
  const t = await rig()
  try {
    const server = await t.start({ adminKey: "open-sesame-123" })
    const { client, token } = await join(server)
    const watcher = await connect(server)
    for (let i = 0; i < 3; i++) await server.tickNow()
    const oldSeed = server.world.seed
    assert.equal(server.world.tick, 3)

    client.send({ type: "admin", action: "explode", key: "open-sesame-123" })
    assert.equal((await client.next("admin")).ok, false, "only known actions run")
    assert.equal(server.world.tick, 3)

    client.send({ type: "admin", action: "reset", key: "open-sesame-123" })
    const done = await client.next("admin")
    assert.equal(done.ok, true, done.message)
    await client.next("reset")
    await watcher.next("reset")

    assert.equal(server.world.tick, 0)
    assert.notEqual(server.world.seed, oldSeed)
    assert.equal(server.world.nations.some((n) => n.name === "Test Realm"), false)
    const fresh = await client.next("state", (m) => m.tick === 0 && m.info === null)
    assert.equal(fresh.homelandsOpen, fresh.homelandsTotal, "every homeland is open again")
    await watcher.next("state", (m) => m.tick === 0 && m.info === null)

    // The old login no longer works; a new nation can be founded.
    const returning = await Client.open(server.port)
    await returning.next("config")
    returning.send({ type: "hello", token })
    assert.equal((await returning.next("hello")).loggedIn, false)
    returning.send({ type: "claim", name: "Second Realm" })
    assert.ok((await returning.next("claimed")).token)
    await server.tickNow()
    assert.equal(server.world.tick, 1)

    // The reset is saved: a restart resumes the new world, and the old one is archived.
    const newSeed = server.world.seed
    await server.close()
    const again = await t.start({ adminKey: "open-sesame-123" })
    assert.equal(again.world.seed, newSeed)
    assert.equal(again.world.tick, 1)
    const archived = (await readdir(path.join(t.dataDir, "archive"))).filter((name) => name.startsWith("world-before-reset-"))
    assert.equal(archived.length, 1)
    await client.close()
    await watcher.close()
    await returning.close()
  } finally {
    await t.cleanup()
  }
})

// ---- alliance proposals over the wire -------------------------------------------------------------------------------

test("an alliance proposal reaches the other player, who accepts it; the pending proposal also survives a restart", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const a = await join(server, "Alpha Realm")
    const b = await join(server, "Beta Realm")

    a.client.send({ type: "command", text: "ally Beta Realm for 80 ticks" })
    assert.equal((await a.client.next("result")).ok, true)
    for (let i = 0; i < 4; i++) await server.tickNow()

    const prompt = await b.client.next("state", (m) => m.info?.status.allianceRequests.length === 1)
    const request = prompt.info.status.allianceRequests[0] as { id: string; fromName: string; lengthTicks: number }
    assert.equal(request.fromName, "Alpha Realm")
    assert.equal(JSON.stringify(request).includes("strength"), false, "alliances carry no strength")
    const sent = await a.client.next("state", (m) => m.info?.status.proposals.length === 1)
    assert.equal(sent.info.status.allianceRequests.length, 0, "the proposer is not prompted")

    // The proposal is saved with the world.
    await server.saveNow()
    const restarted = await t.start()
    assert.equal(restarted.world.allianceRequests.filter((r) => r.status === "pending").length, 1)
    await restarted.close()

    // The wrong nation, a malformed answer and an unknown id are all refused.
    a.client.send({ type: "alliance", requestId: request.id, accept: true })
    assert.equal((await a.client.next("result")).ok, false)
    b.client.send({ type: "alliance", requestId: 7, accept: true })
    assert.match((await b.client.next("result")).message, /not valid/)
    b.client.send({ type: "alliance", requestId: request.id })
    assert.match((await b.client.next("result")).message, /not valid/)
    b.client.send({ type: "alliance", requestId: "r-nope", accept: true })
    assert.equal((await b.client.next("result")).ok, false)
    const spectator = await Client.open(server.port)
    await spectator.next("config")
    spectator.send({ type: "alliance", requestId: request.id, accept: true })
    assert.equal((await spectator.next("result")).ok, false)

    b.client.send({ type: "alliance", requestId: request.id, accept: true })
    const reply = await b.client.next("result")
    assert.equal(reply.ok, true, reply.message)
    const bState = await b.client.next("state", (m) => m.info?.status.alliances.length === 1)
    assert.equal(request.lengthTicks, 80, "the prompt shows how long the alliance would last")
    assert.deepEqual(bState.info.status.alliances, [{ name: "Alpha Realm", endsTick: server.world.tick + 80 }])
    assert.equal(bState.info.status.allianceRequests.length, 0)
    const aState = await a.client.next("state", (m) => m.info?.status.alliances.length === 1)
    assert.deepEqual(aState.info.status.alliances, [{ name: "Beta Realm", endsTick: server.world.tick + 80 }])
    assert.equal(aState.info.status.proposals.length, 0)
    await spectator.close()
    await a.client.close()
    await b.client.close()
  } finally {
    await t.cleanup()
  }
})

test("declining a proposal tells the proposer", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const a = await join(server, "Alpha Realm")
    const b = await join(server, "Beta Realm")
    a.client.send({ type: "command", text: "ally Beta Realm for 60 ticks" })
    await a.client.next("result")
    for (let i = 0; i < 4; i++) await server.tickNow()
    const prompt = await b.client.next("state", (m) => m.info?.status.allianceRequests.length === 1)
    b.client.send({ type: "alliance", requestId: prompt.info.status.allianceRequests[0].id, accept: false })
    assert.equal((await b.client.next("result")).ok, true)
    const after = await a.client.next("state", (m) => (m.log as { text: string }[]).some((entry) => entry.text.includes("Beta Realm declined your alliance proposal")))
    assert.equal(after.info.status.alliances.length, 0)
    assert.equal(after.info.status.proposals.length, 0)
    await a.client.close()
    await b.client.close()
  } finally {
    await t.cleanup()
  }
})

// ---- the end of the game over the wire -------------------------------------------------------------------------------

test("when one nation remains, only its player is told they won; everyone sees the game is over, and it stays over after a restart", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const winner = await join(server, "Alpha Realm")
    const loser = await join(server, "Beta Realm")
    const watcher = await Client.open(server.port)
    await watcher.next("config")
    watcher.send({ type: "hello" })
    await watcher.next("state")

    const alpha = server.world.nations.find((nation) => nation.name === "Alpha Realm")!
    for (const region of server.world.regions) if (region.ownerId && region.ownerId !== alpha.id) region.ownerId = alpha.id
    await server.tickNow()

    const won = await winner.client.next("state", (m) => m.ending !== null)
    assert.equal(won.ending.won, true)
    assert.equal(won.ending.reason, "last-standing")
    assert.ok((won.log as { text: string }[]).some((entry) => entry.text.startsWith("Victory!")))

    const lost = await loser.client.next("state", (m) => m.ending !== null)
    assert.equal(lost.ending.won, false)
    assert.equal((lost.log as { text: string }[]).some((entry) => entry.text.includes("Victory")), false)
    assert.ok((lost.log as { text: string }[]).some((entry) => entry.text.startsWith("The game has ended")))
    assert.equal(JSON.stringify(lost).includes('"winnerNationId"'), false)

    const seen = await watcher.next("state", (m) => m.ending !== null)
    assert.equal(seen.ending.won, false)

    // Nothing more can be done in a finished game.
    loser.client.send({ type: "command", text: "enlist 5 workers at region 1" })
    assert.match((await loser.client.next("result")).message, /has ended/)
    watcher.send({ type: "claim", name: "Latecomer Realm" })
    assert.match((await watcher.next("result")).message, /has ended/)
    const tick = server.world.tick
    await server.tickNow()
    assert.equal(server.world.tick, tick)

    await server.close()
    const again = await t.start()
    assert.equal(again.world.gameOver?.winnerNationId, alpha.id)
    const returning = await Client.open(again.port)
    await returning.next("config")
    returning.send({ type: "hello", token: winner.token })
    await returning.next("hello")
    assert.equal((await returning.next("state")).ending.won, true)
    for (const client of [winner.client, loser.client, watcher, returning]) await client.close()
  } finally {
    await t.cleanup()
  }
})

test("an admin reset after the game has ended starts a fresh, playable world", async () => {
  const t = await rig()
  try {
    const server = await t.start({ adminKey: "open-sesame-123" })
    const { client } = await join(server, "Alpha Realm")
    const alpha = server.world.nations.find((nation) => nation.name === "Alpha Realm")!
    for (const region of server.world.regions) if (region.ownerId) region.ownerId = alpha.id
    await server.tickNow()
    assert.ok(server.world.gameOver)
    client.send({ type: "admin", action: "reset", key: "open-sesame-123" })
    assert.equal((await client.next("admin")).ok, true)
    assert.equal(server.world.gameOver, undefined)
    const fresh = await client.next("state", (m) => m.tick === 0 && m.ending === null)
    assert.equal(fresh.info, null)
    client.send({ type: "claim", name: "Second Realm" })
    assert.ok((await client.next("claimed")).token)
    await client.close()
  } finally {
    await t.cleanup()
  }
})

// ---- chat ----------------------------------------------------------------------------------------------------------

/** Waits long enough for a message that should never come, then reports what did. */
async function quiet(client: Client, type: string, ms = 150): Promise<Msg[]> {
  await new Promise((resolve) => setTimeout(resolve, ms))
  return client.inbox.filter((m) => m.type === type)
}

test("global chat reaches every player and spectator, but only players can speak", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const a = await join(server, "Alder")
    const b = await join(server, "Birch")
    const watcher = await connect(server)

    a.client.send({ type: "chat", scope: "global", text: "  Greetings,   all.  " })
    for (const who of [a.client, b.client, watcher]) {
      const got = (await who.next("chat")).message
      assert.equal(got.text, "Greetings, all.")
      assert.equal(got.fromName, "Alder")
      assert.equal(got.scope, "global")
      assert.equal(got.id, 1)
    }

    watcher.send({ type: "chat", scope: "global", text: "let me in" })
    assert.match((await watcher.next("chat-error")).message, /Claim a nation/)
    assert.equal((await quiet(a.client, "chat")).length, 0, "a spectator's attempt reaches nobody")

    // A late joiner and a spectator both get the room's history.
    const late = await Client.open(server.port)
    await late.next("config")
    late.send({ type: "hello" })
    const history = await late.next("chat-history")
    assert.deepEqual(history.messages.map((m: { text: string }) => m.text), ["Greetings, all."])
    await late.close()
    await a.client.close()
    await b.client.close()
    await watcher.close()
  } finally {
    await t.cleanup()
  }
})

test("a private message reaches only its two players, and only they can ever read it back", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const a = await join(server, "Alder")
    const b = await join(server, "Birch")
    const c = await join(server, "Cedar")
    const spy = await connect(server)
    const idOf = (name: string): string => server.world.nations.find((n) => n.name === name)!.id

    a.client.send({ type: "chat", scope: "private", to: idOf("Birch"), text: "between us" })
    const sent = (await a.client.next("chat")).message
    const received = (await b.client.next("chat")).message
    assert.equal(sent.id, received.id)
    assert.equal(received.text, "between us")
    assert.equal(received.fromName, "Alder")
    assert.equal(received.toName, "Birch")
    assert.equal((await quiet(c.client, "chat")).length, 0, "a third player hears nothing")
    assert.equal((await quiet(spy, "chat")).length, 0, "a spectator hears nothing")

    // Reconnecting restores it for the two, and for nobody else.
    for (const [who, expected] of [
      [a, ["between us"]],
      [b, ["between us"]],
      [c, []],
    ] as const) {
      const again = await Client.open(server.port)
      await again.next("config")
      again.send({ type: "hello", token: who.token })
      const history = await again.next("chat-history")
      assert.deepEqual(history.messages.map((m: { text: string }) => m.text), expected)
      await again.close()
    }
    await spy.close()
    await a.client.close()
    await b.client.close()
    await c.client.close()
  } finally {
    await t.cleanup()
  }
})

test("private messages to yourself, to bots, to strangers or with a bad shape are refused", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const a = await join(server, "Alder")
    const bot = server.world.nations.find((n) => n.isBot)!
    const mine = server.world.nations.find((n) => n.name === "Alder")!.id
    const refused = async (message: Record<string, unknown>, pattern: RegExp): Promise<void> => {
      a.client.send({ type: "chat", ...message })
      assert.match((await a.client.next("chat-error")).message, pattern)
    }
    await refused({ scope: "private", to: mine, text: "hi me" }, /yourself/)
    await refused({ scope: "private", to: bot.id, text: "hello bot" }, /commanded by a player/)
    await refused({ scope: "private", to: "nation-nope", text: "who?" }, /commanded by a player/)
    await refused({ scope: "private", text: "to nobody" }, /Choose a player/)
    await refused({ scope: "private", to: 12, text: "number" }, /Choose a player/)
    await refused({ scope: "shout", text: "loud" }, /global or private/)
    await refused({ text: "no scope" }, /global or private/)
    await refused({ scope: "global", text: "   " }, /something/)
    await refused({ scope: "global", text: { not: "text" } }, /something/)
    assert.equal((await quiet(a.client, "chat")).length, 0)
    assert.equal(server.world.nations.length > 0, true)
    await a.client.close()
  } finally {
    await t.cleanup()
  }
})

test("chat text is cleaned and capped on the server, and markup is passed on as plain text", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const a = await join(server, "Alder")
    a.client.send({ type: "chat", scope: "global", text: `<img src=x onerror=alert(1)>\n‮${"y".repeat(400)}` })
    const got = (await a.client.next("chat")).message
    assert.equal(got.text.length, 300)
    assert.ok(got.text.startsWith("<img src=x onerror=alert(1)> "), "stored as typed, with the line break flattened and the override removed")
    assert.ok(!got.text.includes("‮"))
    await a.client.close()
  } finally {
    await t.cleanup()
  }
})

test("chat is rate limited per nation, even across reconnects", async () => {
  const t = await rig()
  try {
    const server = await t.start({ now: () => 1_000_000 })
    const a = await join(server, "Alder")
    for (let i = 0; i < 6; i++) {
      a.client.send({ type: "chat", scope: "global", text: `line ${i}` })
      await a.client.next("chat")
    }
    a.client.send({ type: "chat", scope: "global", text: "one too many" })
    assert.match((await a.client.next("chat-error")).message, /too quickly/)
    await a.client.close()

    const again = await Client.open(server.port)
    await again.next("config")
    again.send({ type: "hello", token: a.token })
    await again.next("hello")
    again.send({ type: "chat", scope: "global", text: "fresh socket" })
    assert.match((await again.next("chat-error")).message, /too quickly/)
    await again.close()
  } finally {
    await t.cleanup()
  }
})

test("chat survives a restart, is archived with a reset world and starts empty in the new one", async () => {
  const t = await rig()
  try {
    const first = await t.start({ adminKey: "open-sesame-123" })
    const a = await join(first, "Alder")
    const b = await join(first, "Birch")
    const bId = first.world.nations.find((n) => n.name === "Birch")!.id
    a.client.send({ type: "chat", scope: "global", text: "for everyone" })
    await a.client.next("chat")
    a.client.send({ type: "chat", scope: "private", to: bId, text: "for Birch" })
    await a.client.next("chat")
    await b.client.close()
    await a.client.close()
    await first.close()

    const second = await t.start({ adminKey: "open-sesame-123" })
    const back = await Client.open(second.port)
    await back.next("config")
    back.send({ type: "hello", token: b.token })
    const history = await back.next("chat-history")
    assert.deepEqual(history.messages.map((m: { text: string }) => m.text), ["for everyone", "for Birch"])

    back.send({ type: "admin", action: "reset", key: "open-sesame-123" })
    assert.equal((await back.next("admin")).ok, true)
    const fresh = await Client.open(second.port)
    await fresh.next("config")
    fresh.send({ type: "hello" })
    assert.deepEqual((await fresh.next("chat-history")).messages, [])
    await fresh.close()
    await back.close()

    const archive = (await readdir(path.join(t.dataDir, "archive"))).find((name) => name.startsWith("world-before-reset-"))!
    const kept = JSON.parse(await readFile(path.join(t.dataDir, "archive", archive), "utf8")) as { chat: { text: string }[] }
    assert.deepEqual(kept.chat.map((m) => m.text), ["for everyone", "for Birch"])
  } finally {
    await t.cleanup()
  }
})

test("chat keeps working after the game has ended", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const a = await join(server, "Alder")
    server.world.gameOver = { tick: 1, reason: "last-standing", winnerNationId: server.world.nations[0]!.id }
    a.client.send({ type: "chat", scope: "global", text: "well played" })
    assert.equal((await a.client.next("chat")).message.text, "well played")
    await a.client.close()
  } finally {
    await t.cleanup()
  }
})

test("trade works over the wire, refuses wealth that is not a multiple of 10 and ignores forged amounts", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const { client } = await join(server, "Merchant Realm")
    const state = await client.next("state", (m) => m.info !== null)
    const home = state.info.ownRegions[0] as { id: number; name: string }
    const nation = server.world.nations.find((n) => n.name === "Merchant Realm")!
    nation.wealth = 500

    client.send({ type: "command", text: `trade 15 wealth for food at ${home.name}` })
    const refused = await client.next("result")
    assert.equal(refused.ok, false)
    assert.match(refused.message, /multiple of 10/)
    assert.equal(nation.wealth, 500)

    client.send({ type: "order", draft: { type: "trade", targetRegionId: home.id, wealth: "100", unit: "food" } })
    const forged = await client.next("result")
    assert.equal(forged.ok, false, "a text amount is not a number")
    assert.equal(nation.wealth, 500)

    client.send({ type: "order", draft: { type: "trade", targetRegionId: home.id, wealth: 125, unit: "food" } })
    assert.match((await client.next("result")).message, /multiple of 10/)

    client.send({ type: "command", text: `trade 100 wealth for food at ${home.name}` })
    const bought = await client.next("result")
    assert.equal(bought.ok, true, bought.message)
    const ordered = await client.next("state", (m) => m.info?.status.slotsUsed === 1)
    assert.equal(ordered.info.status.wealth, 400)
    assert.match(ordered.info.status.orders[0].text, /trade 100 wealth for 10 food/)

    for (let i = 0; i < 3; i++) await server.tickNow()
    const done = await client.next("state", (m) => m.tick === 3)
    assert.equal(done.info.status.slotsUsed, 0)
    assert.ok((done.log as { text: string }[]).some((entry) => /Bought 10 food for 100 wealth/.test(entry.text)))
    await client.close()
  } finally {
    await t.cleanup()
  }
})
