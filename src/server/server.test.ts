import assert from "node:assert/strict"
import { cleanEntry } from "./clicks.js"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import WebSocket from "ws"
import { offerAbility } from "../sim/index.js"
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

  static async open(port: number, headers: Record<string, string> = {}): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers })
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
    await client.next("state", (m) => m.info?.status.slotsUsed === 1)

    for (let i = 0; i < 12; i++) await server.tickNow()
    const done = await client.next("state", (m) => m.info?.status.slotsUsed === 0 && m.tick === 12)
    assert.equal(done.info.status.slotsUsed, 0, "the order finished and freed its slot")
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

test("a hero is ordered about by command and by draft, and its owner is shown where it is", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const { client } = await join(server)
    const first = await client.next("state", (m) => m.info !== null)
    const home = first.info.ownRegions[0] as { id: number; name: string; hero: string | null }
    assert.deepEqual(first.info.status.hero, { power: 1, regionId: home.id, regionName: home.name, order: null, boat: null, abilities: [], offers: [] })
    assert.equal(home.hero, "Test Realm")
    const target = server.world.regions.find((region) => region.id === server.world.regions[home.id]!.neighbors[0])!
    target.ownerId = null
    client.send({ type: "command", text: `attack ${target.name} with hero` })
    assert.equal((await client.next("result")).ok, true)
    const away = await client.next("state", (m) => m.info?.status.hero?.order)
    assert.equal(away.info.status.hero.order, `attack ${target.name} from region ${home.id} with hero`)
    client.send({ type: "order", draft: { type: "attack", targetRegionId: target.id, hero: true } })
    const again = await client.next("result")
    assert.deepEqual([again.ok, /already on its way/.test(again.message)], [false, true], "the draft's hero reached the simulation")
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("a player picks one of the abilities on offer over the wire", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const { client } = await join(server)
    const { client: other } = await join(server, "Other Realm")
    const [me, them] = server.world.nations.filter((nation) => !nation.isBot)
    offerAbility(server.world, me!, them!)
    await server.tickNow()
    const state = await client.next("state", (m) => m.info?.status.hero?.offers.length === 1)
    const [offer] = state.info.status.hero.offers as { nationId: string; nationName: string; options: { id: string; name: string }[] }[]
    assert.deepEqual([offer!.nationName, offer!.options.length], ["Other Realm", 2])
    for (const bad of [{}, { nationId: 5, ability: "medic" }, { nationId: offer!.nationId }, { nationId: offer!.nationId, ability: "nonsense" }]) {
      client.send({ type: "ability", ...bad })
      assert.equal((await client.next("result")).ok, false)
    }
    other.send({ type: "ability", nationId: offer!.nationId, ability: offer!.options[0]!.id })
    assert.equal((await other.next("result")).ok, false, "nobody chooses for another")
    client.send({ type: "ability", nationId: offer!.nationId, ability: offer!.options[1]!.id })
    assert.equal((await client.next("result")).ok, true)
    const after = await client.next("state", (m) => m.info?.status.hero?.abilities.length === 1)
    assert.deepEqual([after.info.status.hero.abilities[0].id, after.info.status.hero.offers], [offer!.options[1]!.id, []])
    await client.close()
    await other.close()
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

test("taxation is set over the wire: whole numbers from 0 to 100, for a nation you control", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    server.world.randomEvents = false
    const spectator = await Client.open(server.port)
    await spectator.next("config")
    spectator.send({ type: "hello" })
    await spectator.next("state")
    spectator.send({ type: "tax", percent: 20 })
    const refusedSpectator = await spectator.next("result")
    assert.equal(refusedSpectator.ok, false, "a spectator has no nation to tax")

    const { client } = await join(server)
    const first = await client.next("state", (m) => m.info !== null)
    assert.equal(first.info.status.economy.tax, 10, "a new nation starts at 10%")
    assert.equal(typeof first.info.status.economy.income, "number")
    assert.equal(typeof first.info.status.economy.upkeep, "number")

    client.send({ type: "tax", percent: 35 })
    const accepted = await client.next("result")
    assert.equal(accepted.ok, true, accepted.message)
    assert.match(accepted.message, /Taxation set to 35%/)
    const changed = await client.next("state", (m) => m.info?.status.economy.tax === 35)
    assert.equal(changed.info.status.economy.moraleLoss, 3)

    for (const bad of [-1, 101, 2.5, "40", null]) {
      client.send({ type: "tax", percent: bad })
      const refused = await client.next("result")
      assert.equal(refused.ok, false, String(bad))
      assert.match(refused.message, /whole number from 0 to 100/)
    }
    assert.equal(server.world.nations.find((nation) => nation.id === first.info.status.nationId)!.tax, 35, "refused values changed nothing")
  } finally {
    await t.cleanup()
  }
})

test("an order can be cancelled over the wire, and shows as cancelled until it is called off", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    server.world.randomEvents = false
    const { client } = await join(server)
    const first = await client.next("state", (m) => m.info !== null)
    const home = first.info.ownRegions[0]
    client.send({ type: "cancel", orderId: "none" })
    assert.equal((await client.next("result")).ok, false, "no such order")

    const nationId = first.info.status.nationId
    client.send({ type: "order", draft: { type: "develop", targetRegionId: home.id, workers: 5, focus: "farm" } })
    assert.equal((await client.next("result")).ok, true)
    const order = server.world.orders.find((item) => item.nationId === nationId)!
    order.duration = 8
    order.resolvesAtTick = server.world.tick + 8
    const listed = await client.next("state", (m) => m.info?.status.orders.length === 1)
    assert.equal(listed.info.status.orders[0].cancellable, true)
    assert.equal(listed.info.status.orders[0].cancelAtTick, null)

    client.send({ type: "cancel", orderId: order.id })
    const answer = await client.next("result")
    assert.equal(answer.ok, true, answer.message)
    const marked = await client.next("state", (m) => m.info?.status.orders[0]?.cancelAtTick != null)
    assert.equal(marked.info.status.orders[0].cancelAtTick, server.world.tick + 4, "8 ticks left means 4 ticks of waiting")
    assert.equal(marked.info.status.orders[0].cancellable, false)
  } finally {
    await t.cleanup()
  }
})

test("the new commands work over the wire", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    server.world.randomEvents = false // wildlife or bandits could otherwise kill a soldier and spoil the count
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

    a.client.send({ type: "command", text: "declare alliance with Beta Realm for 80 ticks" })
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
    a.client.send({ type: "command", text: "declare alliance with Beta Realm for 60 ticks" })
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

// ---- game modes: lobby, vote, rematch -------------------------------------------------------------------------------

const LOBBY = 600_000
const REMATCH = 600_000

/** A clock the test moves by hand. */
function clock(start = 5_000_000) {
  let t = start
  return { now: () => t, set: (value: number) => (t = value), advance: (ms: number) => (t += ms) }
}

/** Opens a connection that has said hello, and waits for its first state. */
async function watch(server: GameServer): Promise<Client> {
  const client = await Client.open(server.port)
  await client.next("config")
  client.send({ type: "hello" })
  await client.next("state")
  return client
}

const flowOf = (state: Msg) =>
  state.flow as {
    phase: string
    stage: string
    lobbyEndsAt: number | null
    rematchAt: number | null
    mode: string | null
    votes: Record<string, number>
    myVote: string | null
    map: string
    mapVotes: Record<string, number>
    myMapVote: string | null
  }

let voterSerial = 0
/** A browser's own id for the map vote, as the client makes one: 32 hex digits. */
const newVoter = (): string => (++voterSerial).toString(16).padStart(32, "0")

/** Opens a connection that has said hello with a voter id, and waits for its first state. */
async function visit(server: GameServer, voter = newVoter()): Promise<Client> {
  const client = await Client.open(server.port)
  await client.next("config")
  client.send({ type: "hello", voter })
  await client.next("state")
  return client
}

/** Presses Start on a visitor's page and waits until the map vote's clock is running. */
async function pressStart(visitor: Client): Promise<void> {
  visitor.send({ type: "start" })
  assert.equal((await visitor.next("result")).ok, true)
  await visitor.next("state", (m) => flowOf(m).lobbyEndsAt !== null)
}

/**
 * Takes a new lobby through its map vote: someone arrives and presses Start (which starts the clock), votes for `map` if
 * given, and the clock runs out. The speed vote is then open, and nations may be founded.
 */
async function passMapVote(server: GameServer, clk: ReturnType<typeof clock>, map?: "random" | "world"): Promise<void> {
  const visitor = await visit(server)
  await pressStart(visitor)
  if (map) {
    visitor.send({ type: "map-vote", map })
    assert.equal((await visitor.next("result")).ok, true)
  }
  // The clock started when Start was pressed, so it runs out exactly one stage later.
  visitor.send({ type: "info" })
  const opened = flowOf(await visitor.next("state", (m) => flowOf(m).lobbyEndsAt !== null))
  clk.set(opened.lobbyEndsAt!)
  await server.checkFlow()
  await visitor.next("state", (m) => flowOf(m).stage === "speed")
  await visitor.close()
}

test("a new world waits in a lobby: no ticks, no orders, and nobody can vote before founding a nation", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    const watcher = await watch(server)
    watcher.send({ type: "info" })
    const waiting = await watcher.next("state")
    assert.equal(flowOf(waiting).phase, "lobby")
    assert.equal(flowOf(waiting).stage, "map", "a lobby opens on the map vote")
    assert.equal(waiting.nextTickAt, null)
    assert.deepEqual(flowOf(waiting).votes, { campaign: 0, classic: 0, frenzy: 0 })
    assert.deepEqual((waiting.flow as { modes: { id: string; tickSeconds: number }[] }).modes.map((m) => [m.id, m.tickSeconds]), [["campaign", 60], ["classic", 45], ["frenzy", 25]])

    await server.tickNow()
    assert.equal(server.world.tick, 0, "the world does not tick in the lobby")

    watcher.send({ type: "vote", mode: "frenzy" })
    assert.match((await watcher.next("result")).message, /speed vote opens when the map vote closes/)
    watcher.send({ type: "claim", name: "Too Early" })
    assert.match((await watcher.next("result")).message, /once the map vote closes/)

    await passMapVote(server, clk)
    watcher.send({ type: "vote", mode: "frenzy" })
    assert.match((await watcher.next("result", (m) => m.ok === false)).message, /nation and pick a homeland before you vote/)

    const { client } = await join(server, "Alpha Realm")
    client.send({ type: "command", text: "enlist 5 workers at region 0" })
    assert.match((await client.next("result")).message, /has not started/)
    client.send({ type: "alliance", requestId: "x", accept: true })
    assert.match((await client.next("result")).message, /has not started/)
    await watcher.close()
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("the map vote opens when someone presses Start, and the speed vote then runs for its own full time", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    const first = await visit(server)
    first.send({ type: "info" })
    const idle = flowOf(await first.next("state"))
    assert.equal(idle.lobbyEndsAt, null, "arriving does not start the clock")
    assert.equal((idle as unknown as { started: boolean }).started, false)
    first.send({ type: "map-vote", map: "world" })
    assert.match((await first.next("result")).message, /Press Start/, "there is nothing to vote on before Start")
    clk.advance(10 * 60_000)
    await server.checkFlow()
    first.send({ type: "info" })
    assert.equal(flowOf(await first.next("state")).stage, "map", "no one present, so nothing runs out")

    const t0 = clk.now()
    first.send({ type: "start" })
    assert.equal((await first.next("result")).ok, true)
    const open = await first.next("state", (m) => flowOf(m).lobbyEndsAt !== null)
    assert.equal(flowOf(open).lobbyEndsAt, t0 + LOBBY)
    assert.equal((open.flow as { started: boolean }).started, true)
    clk.advance(60_000)
    const second = await visit(server)
    second.send({ type: "start" })
    const again = await second.next("result")
    assert.equal(again.ok, false, "Start is pressed once")
    second.send({ type: "info" })
    assert.equal(flowOf(await second.next("state")).lobbyEndsAt, t0 + LOBBY, "a second press does not restart the clock")

    clk.set(t0 + LOBBY)
    await server.checkFlow()
    const speed = await first.next("state", (m) => flowOf(m).stage === "speed")
    assert.equal(flowOf(speed).lobbyEndsAt, t0 + 2 * LOBBY, "the speed vote gets its own five minutes")

    // Nobody founded a nation: the game does not start empty, and the speed vote waits for the first nation.
    clk.set(t0 + 2 * LOBBY)
    await server.checkFlow()
    const waiting = await first.next("state", (m) => flowOf(m).lobbyEndsAt === null)
    assert.equal(flowOf(waiting).phase, "lobby")
    const { client } = await join(server, "Alpha Realm")
    const reopened = await client.next("state", (m) => flowOf(m).lobbyEndsAt !== null)
    assert.equal(flowOf(reopened).lobbyEndsAt, clk.now() + LOBBY)
    for (const c of [first, second, client]) await c.close()
  } finally {
    await t.cleanup()
  }
})

test("each nation votes once, can change or remove its vote, and sees only its own; the winner sets the speed when voting closes", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    await passMapVote(server, clk)
    const watcher = await watch(server)
    const a = await join(server, "Alpha Realm")
    const b = await join(server, "Beta Realm")

    a.client.send({ type: "vote", mode: "frenzy" })
    assert.deepEqual([(await a.client.next("result")).message], ["You voted for Frenzy."])
    const mine = await a.client.next("state", (m) => flowOf(m).myVote === "frenzy")
    assert.equal(flowOf(mine).votes.frenzy, 1)
    const seen = await watcher.next("state", (m) => flowOf(m).votes.frenzy === 1)
    assert.equal(flowOf(seen).myVote, null, "a spectator sees the count but holds no vote")
    assert.equal(JSON.stringify(seen.flow).includes("Alpha"), false, "who voted for what is not shown")

    a.client.send({ type: "vote", mode: "frenzy" })
    assert.match((await a.client.next("result", (m) => m.ok === false)).message, /already voted for Frenzy/)
    a.client.send({ type: "vote", mode: "bogus" })
    assert.match((await a.client.next("result", (m) => m.ok === false)).message, /not a game mode/)
    a.client.send({ type: "vote", mode: 5 })
    assert.equal((await a.client.next("result", (m) => m.ok === false)).ok, false)

    a.client.send({ type: "vote", mode: "campaign" })
    assert.match((await a.client.next("result")).message, /changed your vote to Campaign/)
    a.client.send({ type: "vote", mode: null })
    assert.match((await a.client.next("result")).message, /removed/)
    a.client.send({ type: "vote", mode: null })
    assert.match((await a.client.next("result", (m) => m.ok === false)).message, /no vote to remove/)
    const cleared = await a.client.next("state", (m) => flowOf(m).myVote === null && flowOf(m).votes.campaign === 0)
    assert.equal(flowOf(cleared).votes.frenzy, 0)

    // Both vote again: a for classic, then b for campaign. One vote each, so the earlier vote (a's) wins the tie.
    a.client.send({ type: "vote", mode: "classic" })
    await a.client.next("result")
    b.client.send({ type: "vote", mode: "campaign" })
    await b.client.next("result")

    await server.checkFlow()
    assert.equal(server.world.tick, 0)
    const stillOpen = await b.client.next("state", (m) => flowOf(m).votes.campaign === 1)
    assert.equal(flowOf(stillOpen).phase, "lobby", "nothing happens before the deadline")

    clk.advance(LOBBY)
    await server.checkFlow()
    const started = await a.client.next("state", (m) => flowOf(m).phase === "playing")
    assert.equal(flowOf(started).mode, "classic")
    assert.equal(started.tickMs, 45_000)
    assert.equal(started.nextTickAt, clk.now() + 45_000)
    assert.ok((started.log as { text: string }[]).some((entry) => entry.text === "The game begins in Classic mode: one tick every 45 seconds."))

    a.client.send({ type: "vote", mode: "frenzy" })
    assert.match((await a.client.next("result", (m) => m.ok === false)).message, /Voting is closed/)
    await server.tickNow()
    assert.equal(server.world.tick, 1, "ticks run once the game has started")
    await watcher.close()
    await a.client.close()
    await b.client.close()
  } finally {
    await t.cleanup()
  }
})

test("a campaign slows from 1 minute a tick as half the players reach skill 2, 3 and so on, and never speeds back up", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, now: clk.now })
    await passMapVote(server, clk)
    const alpha = await join(server, "Alpha Realm")
    const beta = await join(server, "Beta Realm")
    alpha.client.send({ type: "vote", mode: "campaign" })
    await alpha.client.next("result")
    clk.advance(LOBBY)
    await server.checkFlow()
    const begun = await alpha.client.next("state", (m) => flowOf(m).phase === "playing")
    assert.equal(begun.tickMs, 60_000, "campaign starts at one tick every minute")

    const nations = (name: string) => server.world.nations.find((nation) => nation.name === name)!
    // Bots do not count, however skilled they are.
    for (const nation of server.world.nations.filter((item) => item.isBot)) nation.max_regions = 15
    await server.tickNow()
    assert.equal(server.tickMsNow, 60_000)

    nations("Alpha Realm").max_regions = 3
    await server.tickNow()
    assert.equal(server.tickMsNow, 120_000, "one of two players at skill 2 is half, which is enough: 2 minutes")
    const slowed = await alpha.client.next("state", (m) => m.tickMs === 120_000)
    assert.ok((slowed.log as { text: string }[]).some((entry) => /one tick every 2 minutes/.test(entry.text)))

    nations("Alpha Realm").max_regions = 6
    nations("Beta Realm").max_regions = 6
    await server.tickNow()
    assert.equal(server.tickMsNow, 7_200_000, "2 hours once half have skill 3")
    nations("Alpha Realm").max_regions = 10
    await server.tickNow()
    assert.equal(server.tickMsNow, 14_400_000, "4 hours once half have skill 4")
    nations("Beta Realm").max_regions = 15
    nations("Alpha Realm").max_regions = 15
    await server.tickNow()
    assert.equal(server.tickMsNow, 28_800_000, "8 hours at skill 5")
    await alpha.client.next("state", (m) => m.tickMs === 28_800_000)

    // A player who falls back does not speed the game up again.
    nations("Alpha Realm").max_regions = 0
    nations("Beta Realm").max_regions = 0
    for (const nation of server.world.nations) nation.skill = 1
    await server.tickNow()
    assert.equal(server.tickMsNow, 28_800_000)
    await alpha.client.close()
    await beta.client.close()
  } finally {
    await t.cleanup()
  }
})

test("a campaign does not count players who have lost everything", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, now: clk.now })
    await passMapVote(server, clk)
    const alpha = await join(server, "Alpha Realm")
    const beta = await join(server, "Beta Realm")
    const gamma = await join(server, "Gamma Realm")
    alpha.client.send({ type: "vote", mode: "campaign" })
    await alpha.client.next("result")
    clk.advance(LOBBY)
    await server.checkFlow()
    await alpha.client.next("state", (m) => flowOf(m).phase === "playing")
    const nations = (name: string) => server.world.nations.find((nation) => nation.name === name)!

    nations("Alpha Realm").max_regions = 3
    await server.tickNow()
    assert.equal(server.tickMsNow, 60_000, "one of three at skill 2 is under half")

    // Beta loses its land. It has no boats and no orders, so it is out, and one of two is half.
    for (const region of server.world.regions) if (region.ownerId === nations("Beta Realm").id) region.ownerId = null
    await server.tickNow()
    assert.equal(server.tickMsNow, 120_000, "Beta no longer counts")
    await alpha.client.close()
    await beta.client.close()
    await gamma.client.close()
  } finally {
    await t.cleanup()
  }
})

test("a campaign does not count vassals, neither as players nor for their skill", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, now: clk.now })
    await passMapVote(server, clk)
    const alpha = await join(server, "Alpha Realm")
    const beta = await join(server, "Beta Realm")
    const gamma = await join(server, "Gamma Realm")
    alpha.client.send({ type: "vote", mode: "campaign" })
    await alpha.client.next("result")
    clk.advance(LOBBY)
    await server.checkFlow()
    await alpha.client.next("state", (m) => flowOf(m).phase === "playing")
    const nations = (name: string) => server.world.nations.find((nation) => nation.name === name)!

    // Counting everyone, one of three at skill 2 would be under half and stay at a minute. A vassal is not counted as
    // a player, so Alpha is one of two (Alpha and Gamma): half.
    nations("Alpha Realm").max_regions = 3
    nations("Beta Realm").vassalOf = nations("Gamma Realm").id
    await server.tickNow()
    assert.equal(server.tickMsNow, 120_000, "Beta is a vassal, so one of two (Alpha, Gamma) at skill 2 is half")
    await alpha.client.close()
    await beta.client.close()
    await gamma.client.close()
  } finally {
    await t.cleanup()
  }
})

test("a campaign is not pushed on by the skill of a vassal", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, now: clk.now })
    await passMapVote(server, clk)
    const alpha = await join(server, "Alpha Realm")
    const beta = await join(server, "Beta Realm")
    alpha.client.send({ type: "vote", mode: "campaign" })
    await alpha.client.next("result")
    clk.advance(LOBBY)
    await server.checkFlow()
    await alpha.client.next("state", (m) => flowOf(m).phase === "playing")
    const nations = (name: string) => server.world.nations.find((nation) => nation.name === name)!

    // Beta is a skilled vassal of Alpha. Counting it, one of two at skill 2 would be half and slow the game down.
    nations("Beta Realm").max_regions = 3
    nations("Beta Realm").vassalOf = nations("Alpha Realm").id
    await server.tickNow()
    assert.equal(server.tickMsNow, 60_000, "Beta's skill does not count, and Alpha (skill 1) is the only player")
    // Free again, the same skill counts: one of two is half.
    delete nations("Beta Realm").vassalOf
    await server.tickNow()
    assert.equal(server.tickMsNow, 120_000, "once Beta is free its skill counts again")
    await alpha.client.close()
    await beta.client.close()
  } finally {
    await t.cleanup()
  }
})

test("an admin can set the tick length to any whole number of seconds from 1 to 86400, and it is saved and announced", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ adminKey: "open-sesame-123", now: clk.now })
    const { client } = await join(server)
    assert.equal(server.tickMsNow, 60_000)
    const ask = async (extra: Record<string, unknown>) => {
      client.send({ type: "admin", action: "speed", key: "open-sesame-123", ...extra })
      return client.next("admin")
    }

    // Anything but a whole number from 1 to 86400 is refused, and nothing changes.
    for (const seconds of [0, -5, 86_401, 1.5, Number.NaN, "30", null, undefined, [30], 1e9]) {
      const reply = await ask({ seconds })
      assert.equal(reply.ok, false, `refused: ${String(seconds)}`)
      assert.match(reply.message, /whole number of seconds, from 1 to 86400/)
      assert.equal(server.tickMsNow, 60_000)
    }
    // A wrong key is refused first, whatever the number.
    client.send({ type: "admin", action: "speed", key: "nope", seconds: 30 })
    assert.match((await client.next("admin")).message, /not valid/)
    assert.equal(server.tickMsNow, 60_000)

    clk.advance(45_000)
    const slow = await ask({ seconds: 86_400 })
    assert.equal(slow.ok, true, slow.message)
    assert.equal(server.tickMsNow, 86_400_000)
    const state = await client.next("state", (m) => m.tickMs === 86_400_000)
    assert.equal(state.nextTickAt, clk.now() + 86_400_000, "the countdown starts again from now")
    assert.ok((state.log as { text: string }[]).some((entry) => /changed the pace.*one tick every 24 hours/.test(entry.text)))

    const fast = await ask({ seconds: 1 })
    assert.equal(fast.ok, true, fast.message)
    assert.equal(server.tickMsNow, 1000)
    assert.match(fast.message, /1 second from now on/)
    const quick = await ask({ seconds: 37 })
    assert.equal(quick.ok, true)
    assert.equal(server.tickMsNow, 37_000)

    // Shortening the tick does not make the server race through the time already passed.
    clk.advance(36_000)
    assert.equal(server.tickMsNow, 37_000)

    // The pace is saved.
    await client.close()
    await server.close()
    const again = await t.start({ adminKey: "open-sesame-123", now: clk.now })
    assert.equal(again.tickMsNow, 37_000)
  } finally {
    await t.cleanup()
  }
})

test("the admin's tick length waits for the game to begin, and stops a campaign slowing itself", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, now: clk.now, adminKey: "open-sesame-123" })
    await passMapVote(server, clk)
    const alpha = await join(server, "Alpha Realm")
    const beta = await join(server, "Beta Realm")

    // Still in the lobby the vote sets the speed, so the admin has nothing to change yet.
    alpha.client.send({ type: "admin", action: "speed", key: "open-sesame-123", seconds: 30 })
    const early = await alpha.client.next("admin")
    assert.equal(early.ok, false)
    assert.match(early.message, /not begun/)

    alpha.client.send({ type: "vote", mode: "campaign" })
    await alpha.client.next("result")
    clk.advance(LOBBY)
    await server.checkFlow()
    await alpha.client.next("state", (m) => flowOf(m).phase === "playing")
    assert.equal(server.tickMsNow, 60_000)

    alpha.client.send({ type: "admin", action: "speed", key: "open-sesame-123", seconds: 30 })
    const set = await alpha.client.next("admin")
    assert.equal(set.ok, true, set.message)
    assert.match(set.message, /campaign no longer slows itself/)
    assert.equal(server.tickMsNow, 30_000)

    // Skills that would slow an ordinary campaign to hours change nothing now.
    const nations = (name: string) => server.world.nations.find((nation) => nation.name === name)!
    nations("Alpha Realm").max_regions = 15
    nations("Beta Realm").max_regions = 15
    await server.tickNow()
    assert.equal(server.tickMsNow, 30_000, "the admin's number stands")

    // And it stands across a restart.
    await alpha.client.close()
    await beta.client.close()
    await server.close()
    const again = await t.start({ lobbyMs: LOBBY, now: clk.now, adminKey: "open-sesame-123" })
    assert.equal(again.tickMsNow, 30_000)
    await again.tickNow()
    assert.equal(again.tickMsNow, 30_000, "still pinned after the restart")
  } finally {
    await t.cleanup()
  }
})

test("a tie goes to the mode that got there first, and no votes at all means classic", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, now: clk.now })
    await passMapVote(server, clk)
    const a = await join(server, "Alpha Realm")
    const b = await join(server, "Beta Realm")
    // One vote each. Beta votes first, so frenzy reached the tied score before campaign did (the four-vote case is in flow.test.ts).
    for (const [who, mode] of [[b, "frenzy"], [a, "campaign"]] as const) {
      who.client.send({ type: "vote", mode })
      assert.equal((await who.client.next("result")).ok, true)
    }
    clk.advance(LOBBY)
    await server.checkFlow()
    const started = await a.client.next("state", (m) => flowOf(m).phase === "playing")
    assert.equal(flowOf(started).mode, "frenzy")
    assert.equal(started.tickMs, 25_000)
    for (const who of [a, b]) await who.client.close()
  } finally {
    await t.cleanup()
  }

  const quietRig = await rig()
  const quietClock = clock()
  try {
    const server = await quietRig.start({ lobbyMs: LOBBY, now: quietClock.now })
    await passMapVote(server, quietClock)
    const { client } = await join(server, "Alpha Realm")
    quietClock.advance(LOBBY)
    await server.checkFlow()
    const started = await client.next("state", (m) => flowOf(m).phase === "playing")
    assert.equal(flowOf(started).mode, "classic")
    assert.equal(started.tickMs, 45_000)
    await client.close()
  } finally {
    await quietRig.cleanup()
  }
})

test("the lobby, the votes and then the chosen speed all survive a restart", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const first = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    await passMapVote(first, clk)
    const { client, token } = await join(first, "Lasting Realm")
    client.send({ type: "vote", mode: "campaign" })
    await client.next("result")
    const open = await client.next("state", (m) => flowOf(m).votes.campaign === 1)
    const endsAt = flowOf(open).lobbyEndsAt
    await client.close()
    await first.close()

    clk.advance(60_000)
    const second = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    const again = await Client.open(second.port)
    await again.next("config")
    again.send({ type: "hello", token })
    await again.next("hello")
    const back = await again.next("state")
    assert.equal(flowOf(back).phase, "lobby")
    assert.equal(flowOf(back).lobbyEndsAt, endsAt, "the clock keeps its deadline")
    assert.equal(flowOf(back).myVote, "campaign", "the vote is still there, and still belongs to the same nation")

    clk.set(endsAt!)
    await second.checkFlow()
    await again.next("state", (m) => flowOf(m).phase === "playing")
    await again.close()
    await second.close()

    // Restarted into the game itself, with a different default speed configured: the voted speed stands.
    const third = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now, tickMs: 90_000 })
    const last = await Client.open(third.port)
    await last.next("config")
    last.send({ type: "hello", token })
    await last.next("hello")
    const playing = await last.next("state")
    assert.equal(flowOf(playing).phase, "playing")
    assert.equal(flowOf(playing).mode, "campaign")
    assert.equal(playing.tickMs, 60_000)
    await last.close()
  } finally {
    await t.cleanup()
  }
})

test("a save from before game modes loads as a game under way at the configured speed", async () => {
  const t = await rig()
  try {
    const old = await t.start()
    const { client } = await join(old, "Old Realm")
    await client.close()
    await old.close()
    const file = path.join(t.dataDir, "world.json")
    const save = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>
    delete save.flow
    await writeFile(file, JSON.stringify(save))

    const server = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, tickMs: 90_000 })
    const watcher = await watch(server)
    watcher.send({ type: "info" })
    const state = await watcher.next("state")
    assert.equal(flowOf(state).phase, "playing", "no lobby for a game already begun")
    assert.equal(state.tickMs, 90_000)
    assert.equal(flowOf(state).mode, null)
    await watcher.close()
  } finally {
    await t.cleanup()
  }
})

test("with the lobby switched off the game starts at once at the configured speed", async () => {
  const t = await rig()
  try {
    const server = await t.start({ tickMs: 30_000 })
    const watcher = await watch(server)
    watcher.send({ type: "info" })
    const state = await watcher.next("state")
    assert.equal(flowOf(state).phase, "playing")
    assert.equal(state.tickMs, 30_000)
    assert.equal(typeof state.nextTickAt, "number")
    await watcher.close()
  } finally {
    await t.cleanup()
  }
})

test("ten minutes after a game ends a new lobby opens on a new map, and everyone must found a nation again", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    await passMapVote(server, clk)
    const { client, token } = await join(server, "Alpha Realm")
    clk.advance(LOBBY)
    await server.checkFlow()
    await client.next("state", (m) => flowOf(m).phase === "playing")

    const alpha = server.world.nations.find((nation) => nation.name === "Alpha Realm")!
    for (const region of server.world.regions) if (region.ownerId) region.ownerId = alpha.id
    const oldSeed = server.world.seed
    await server.tickNow()
    assert.ok(server.world.gameOver)
    const ended = await client.next("state", (m) => m.ending !== null)
    assert.equal(ended.nextTickAt, null, "a finished game stops ticking")
    assert.equal(flowOf(ended).rematchAt, clk.now() + REMATCH)

    clk.advance(REMATCH - 1)
    await server.checkFlow()
    assert.ok(server.world.gameOver, "not a moment early")

    clk.advance(1)
    await server.checkFlow()
    assert.equal(server.world.gameOver, undefined)
    assert.equal(server.world.tick, 0)
    assert.notEqual(server.world.seed, oldSeed, "a new map")
    await client.next("reset")
    const lobby = await client.next("state", (m) => flowOf(m).phase === "lobby" && flowOf(m).stage === "map" && m.ending === null)
    assert.equal(lobby.info, null, "the old nation is gone")
    assert.equal(flowOf(lobby).stage, "map", "the new lobby starts with the map vote")
    assert.equal(flowOf(lobby).lobbyEndsAt, null, "which waits for someone to press Start, even with players still here")
    assert.deepEqual(flowOf(lobby).votes, { campaign: 0, classic: 0, frenzy: 0 })
    await server.tickNow()
    assert.equal(server.world.tick, 0, "no ticks in the new lobby")

    client.inbox.length = 0 // anything still queued is from the old game
    client.send({ type: "claim", name: "Second Realm" })
    assert.match((await client.next("result")).message, /once the map vote closes/)
    await pressStart(client)
    clk.advance(LOBBY)
    await server.checkFlow()
    client.send({ type: "claim", name: "Second Realm" })
    await client.next("claimed")
    await client.close()

    const old = await Client.open(server.port)
    await old.next("config")
    old.send({ type: "hello", token })
    assert.equal((await old.next("hello")).loggedIn, false, "the old login no longer works")
    await old.close()
  } finally {
    await t.cleanup()
  }
})

test("a game that was already over when the server starts still gets its rematch", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const first = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    await passMapVote(first, clk)
    const { client } = await join(first, "Alpha Realm")
    clk.advance(LOBBY)
    await first.checkFlow()
    const alpha = first.world.nations.find((nation) => nation.name === "Alpha Realm")!
    for (const region of first.world.regions) if (region.ownerId) region.ownerId = alpha.id
    await first.tickNow()
    await client.close()
    await first.close()

    clk.advance(REMATCH + 1)
    const second = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    assert.ok(second.world.gameOver, "the finished game came back as it was")
    clk.advance(REMATCH)
    await second.checkFlow()
    assert.equal(second.world.gameOver, undefined, "and was replaced once the wait was up")
  } finally {
    await t.cleanup()
  }
})

test("an admin reset opens a fresh lobby", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now, adminKey: "open-sesame-123" })
    await passMapVote(server, clk)
    const { client } = await join(server, "Alpha Realm")
    client.send({ type: "vote", mode: "frenzy" })
    await client.next("result")
    clk.advance(LOBBY)
    await server.checkFlow()
    await client.next("state", (m) => flowOf(m).phase === "playing")

    client.send({ type: "admin", action: "reset", key: "open-sesame-123" })
    assert.equal((await client.next("admin")).ok, true)
    const lobby = await client.next("state", (m) => flowOf(m).phase === "lobby" && flowOf(m).stage === "map")
    assert.equal(flowOf(lobby).lobbyEndsAt, null, "the new lobby waits for Start, whoever is still here")
    assert.equal(flowOf(lobby).mode, null)
    assert.deepEqual(flowOf(lobby).votes, { campaign: 0, classic: 0, frenzy: 0 })
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("on real timers the vote closes by itself, and a finished game is replaced by itself", async () => {
  const t = await rig()
  try {
    const server = await t.start({ lobbyMs: 400, rematchMs: 400, autoTick: true, tickMs: 60_000 })
    const visitor = await visit(server)
    visitor.send({ type: "start" })
    await visitor.next("state", (m) => flowOf(m).stage === "speed", 4000)
    await visitor.close()
    const { client } = await join(server, "Alpha Realm")
    client.send({ type: "vote", mode: "frenzy" })
    await client.next("result")
    const started = await client.next("state", (m) => flowOf(m).phase === "playing", 4000)
    assert.equal(flowOf(started).mode, "frenzy")
    assert.equal(started.tickMs, 25_000)

    const alpha = server.world.nations.find((nation) => nation.name === "Alpha Realm")!
    for (const region of server.world.regions) if (region.ownerId) region.ownerId = alpha.id
    await server.tickNow()
    assert.ok(server.world.gameOver)
    await client.next("reset", () => true, 4000)
    const lobby = await client.next("state", (m) => flowOf(m).phase === "lobby", 4000)
    assert.equal(lobby.ending, null)
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("boats work over the wire: assembled by command, seen by everyone, detailed only for their owner, and ordered by draft", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    server.world.randomEvents = false
    const a = await join(server, "Alpha Realm")
    const b = await join(server, "Beta Realm")
    const stateA = await a.client.next("state", (m) => m.info !== null)
    const home = stateA.info.ownRegions[0] as { id: number; name: string }
    const homeRegion = server.world.regions.find((region) => region.id === home.id)!
    homeRegion.terrain = "coast"
    // Homelands are random: make sure this one can afford the boat.
    homeRegion.workers = 40
    homeRegion.soldiers = 20
    homeRegion.resources.food = 200

    a.client.send({ type: "command", text: `assemble boat at ${home.name} with 6 workers, 3 soldiers and 20 food` })
    const made = await a.client.next("result")
    assert.equal(made.ok, true, made.message)
    for (let i = 0; i < 2; i++) await server.tickNow()

    const seenByB = await b.client.next("state", (m) => m.info !== null && m.map.boats.length === 1)
    assert.deepEqual(Object.keys(seenByB.map.boats[0]).sort(), ["color", "id", "name", "ownerId", "ownerName", "regionId"], "others see only whose it is and where")
    assert.equal(seenByB.map.boats[0].regionId, home.id)
    assert.deepEqual(seenByB.info.ownBoats, [], "Beta has no boats of its own")
    assert.ok(!JSON.stringify(seenByB).includes('"farmers":0,"fishing"'), "nothing of Alpha's boat sheet reaches Beta")

    const seenByA = await a.client.next("state", (m) => m.info !== null && m.map.boats.length === 1 && m.info.ownBoats.length === 1)
    const sheet = seenByA.info.ownBoats[0]
    assert.deepEqual([sheet.workers, sheet.soldiers, sheet.food], [6, 3, 20])
    assert.equal(sheet.assembling, false)

    a.client.send({ type: "order", draft: { type: "fish", boatId: sheet.id, workers: 4 } })
    const fishing = await a.client.next("result")
    assert.equal(fishing.ok, true, fishing.message)
    const busy = await a.client.next("state", (m) => m.info?.ownBoats[0]?.fishing === 4)
    assert.equal(busy.info.ownBoats[0].busy, true)
    assert.match(busy.info.status.orders[0].text, /fish with Boat \d+/)

    b.client.send({ type: "order", draft: { type: "land", boatId: sheet.id } })
    const stolen = await b.client.next("result")
    assert.equal(stolen.ok, false)
    assert.match(stolen.message, /not yours/)

    a.client.send({ type: "order", draft: { type: "assemble", targetRegionId: home.id, farmers: 1, cargo: { stone: -3, food: "lots" } } })
    const bad = await a.client.next("result")
    assert.equal(bad.ok, false, "a negative or non-numeric cargo never gets through")
    await a.client.close()
    await b.client.close()
  } finally {
    await t.cleanup()
  }
})

test("quell works over the wire, by command and by draft, and shows as an order in progress", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    server.world.randomEvents = false
    const a = await join(server, "Alpha Realm")
    const stateA = await a.client.next("state", (m) => m.info !== null)
    const home = stateA.info.ownRegions[0] as { id: number; name: string }
    const region = server.world.regions.find((item) => item.id === home.id)!
    region.soldiers = 10
    server.world.conflicts.push({ id: "c-test-1", kind: "bandits", regionId: home.id, intensity: 40 })

    a.client.send({ type: "command", text: `quell 3 soldiers at ${home.name}` })
    const byCommand = await a.client.next("result")
    assert.equal(byCommand.ok, true, byCommand.message)
    const busy = await a.client.next("state", (m) => m.info?.status.orders.some((order: { text: string }) => /^quell unrest at/.test(order.text)))
    assert.equal(busy.info.status.orders.length, 1)

    a.client.send({ type: "order", draft: { type: "quell", targetRegionId: home.id, soldiers: 2 } })
    const byDraft = await a.client.next("result")
    assert.equal(byDraft.ok, true, byDraft.message)
    assert.equal(region.soldiers, 5, "3 and 2 soldiers are away")

    a.client.send({ type: "order", draft: { type: "quell", targetRegionId: home.id, soldiers: "many" } })
    const bad = await a.client.next("result")
    assert.equal(bad.ok, false)
    await a.client.close()
  } finally {
    await t.cleanup()
  }
})

// ---- the map vote ----------------------------------------------------------------------------------------------------

test("visitors vote on the map, one vote per browser; the world map wins and replaces the waiting world", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, rematchMs: REMATCH, now: clk.now })
    const randomRegions = server.world.regions.length
    assert.equal(server.world.mapKind, "random")
    const a = await visit(server)
    const b = await visit(server)
    const anonymous = await watch(server)
    await pressStart(a)

    a.send({ type: "map-vote", map: "world" })
    assert.equal((await a.next("result")).message, "You voted for the world map.")
    const seen = await b.next("state", (m) => flowOf(m).mapVotes.world === 1)
    assert.deepEqual(flowOf(seen).mapVotes, { random: 0, world: 1 })
    assert.equal(flowOf(seen).myMapVote, null, "b has not voted")
    assert.equal(flowOf(await a.next("state", (m) => flowOf(m).mapVotes.world === 1)).myMapVote, "world")

    b.send({ type: "map-vote", map: "random" })
    await b.next("result")
    b.send({ type: "map-vote", map: "moon" })
    assert.match((await b.next("result", (m) => m.ok === false)).message, /not a map/)
    anonymous.send({ type: "map-vote", map: "random" })
    assert.match((await anonymous.next("result")).message, /could not be identified/)

    // The same browser in a second tab holds the same single vote.
    const again = await visit(server, "f".repeat(32))
    again.send({ type: "map-vote", map: "world" })
    assert.ok((await again.next("result")).ok)
    const twin = await visit(server, "f".repeat(32))
    twin.send({ type: "map-vote", map: "world" })
    assert.match((await twin.next("result", (m) => m.ok === false)).message, /already voted for the world map/)

    clk.advance(LOBBY)
    await server.checkFlow()
    const speed = await a.next("state", (m) => flowOf(m).stage === "speed")
    assert.equal(flowOf(speed).map, "world")
    assert.equal((speed.map as { kind: string }).kind, "world")
    assert.equal((speed.map as { regions: unknown[] }).regions.length, 55)
    assert.notEqual(randomRegions, 0)
    assert.ok((speed.log as { text: string }[]).some((entry) => /played on the world map/.test(entry.text)))

    a.send({ type: "map-vote", map: "random" })
    assert.match((await a.next("result", (m) => m.ok === false)).message, /map vote is closed/)
    a.send({ type: "claim", name: "Global Realm" })
    await a.next("claimed")
    assert.equal(server.world.mapKind, "world")
    assert.ok(server.world.regions.some((region) => region.code === "IND"))
    for (const c of [a, b, anonymous, again, twin]) await c.close()
  } finally {
    await t.cleanup()
  }
})

test("with no map votes the map is a coin toss settled by the world's seed, and a vote overrides it", async () => {
  // Seed 7 tosses random land and seed 1 the world map (see hashRandom(seed, 0, "map-coin")).
  const toss = async (seed: number, vote?: "random" | "world"): Promise<string> => {
    const t = await rig()
    const clk = clock()
    try {
      const server = await t.start({ lobbyMs: LOBBY, now: clk.now, seed })
      const regions = JSON.stringify(server.world.regions.map((region) => region.name))
      await passMapVote(server, clk, vote)
      if (server.world.mapKind === "random") {
        assert.equal(server.world.seed, seed)
        assert.equal(JSON.stringify(server.world.regions.map((region) => region.name)), regions, "the same random world, not a new one")
      }
      return server.world.mapKind ?? "random"
    } finally {
      await t.cleanup()
    }
  }
  assert.equal(await toss(7), "random")
  assert.equal(await toss(1), "world")
  assert.equal(await toss(1, "random"), "random", "one vote beats the toss")
  assert.equal(await toss(7, "world"), "world")
})

test("the world map's outlines are served once for every browser to cache", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    const response = await fetch(`http://127.0.0.1:${server.port}/api/world-geometry`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get("cache-control") ?? "", /max-age=86400/)
    const geometry = (await response.json()) as { width: number; view: { y: number }; regions: { code: string; path: string }[] }
    assert.equal(geometry.regions.length, 55)
    assert.ok(geometry.regions.every((region) => region.path.startsWith("M")))
  } finally {
    await t.cleanup()
  }
})

test("a world map chosen in the lobby survives a restart", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const first = await t.start({ lobbyMs: LOBBY, now: clk.now })
    await passMapVote(first, clk, "world")
    const { client, token } = await join(first, "Lasting Realm")
    await client.close()
    await first.close()
    const second = await t.start({ lobbyMs: LOBBY, now: clk.now })
    assert.equal(second.world.mapKind, "world")
    const back = await Client.open(second.port)
    await back.next("config")
    back.send({ type: "hello", token })
    const state = await back.next("state")
    assert.equal(flowOf(state).stage, "speed")
    assert.equal((state.map as { kind: string }).kind, "world")
    await back.close()
  } finally {
    await t.cleanup()
  }
})

test("war, peace and alliances are declared over the wire, by command and by draft, and peace is answered like an alliance", async () => {
  const t = await rig()
  try {
    const server = await t.start()
    server.world.randomEvents = false
    server.world.botsEnabled = false
    const a = await join(server, "Alpha Realm")
    const b = await join(server, "Beta Realm")
    a.client.send({ type: "command", text: "declare war on Beta Realm" })
    const war = await a.client.next("result")
    assert.equal(war.ok, true, war.message)
    for (let i = 0; i < 4; i++) await server.tickNow()
    const seen = await b.client.next("state", (m) => (m.info?.status.wars ?? []).length === 1)
    assert.deepEqual(seen.info.status.wars[0].name, "Alpha Realm")

    b.client.send({ type: "order", draft: { type: "declare", stance: "peace", allyNationId: server.world.nations.find((n) => n.name === "Alpha Realm")!.id } })
    const offer = await b.client.next("result")
    assert.equal(offer.ok, true, offer.message)
    for (let i = 0; i < 4; i++) await server.tickNow()
    const prompt = await a.client.next("state", (m) => (m.info?.status.allianceRequests ?? []).length === 1)
    assert.equal(prompt.info.status.allianceRequests[0].kind, "peace")
    a.client.send({ type: "alliance", requestId: prompt.info.status.allianceRequests[0].id, accept: true })
    assert.match((await a.client.next("result")).message, /made peace with Beta Realm/)
    assert.deepEqual(server.world.wars, [])

    a.client.send({ type: "order", draft: { type: "declare", stance: "surrender", allyNationId: "beta-realm" } })
    assert.equal((await a.client.next("result")).ok, false, "an unknown stance never gets through")
    a.client.send({ type: "command", text: "ally Beta Realm for 50 ticks" })
    assert.match((await a.client.next("result")).message, /declare alliance with/)
    await a.client.close()
    await b.client.close()
  } finally {
    await t.cleanup()
  }
})

test("an admin can skip each lobby stage: the map vote opens the speed vote, and the speed vote starts the game", async () => {
  const t = await rig()
  const clk = clock()
  try {
    const server = await t.start({ lobbyMs: LOBBY, now: clk.now, adminKey: "open-sesame-123" })
    const client = await Client.open(server.port)
    const ask = async (extra: Record<string, unknown>) => {
      client.send({ type: "admin", action: "skip", key: "open-sesame-123", ...extra })
      return client.next("admin")
    }

    client.send({ type: "admin", action: "skip", stage: "map", key: "nope" })
    assert.match((await client.next("admin")).message, /not valid/)
    assert.equal((await ask({ stage: "speed" })).ok, false, "not the stage the lobby is in")

    // The map stage can be skipped even before anyone has pressed Start.
    const first = await ask({ stage: "map" })
    assert.equal(first.ok, true, first.message)
    const speed = await client.next("state", (m) => flowOf(m).stage === "speed")
    assert.equal(flowOf(speed).phase, "lobby")

    // The same press again must not end the next stage as well.
    assert.equal((await ask({ stage: "map" })).ok, false)

    // The speed stage can be skipped even with no nation founded, and takes the default mode.
    const second = await ask({ stage: "speed" })
    assert.equal(second.ok, true, second.message)
    const begun = await client.next("state", (m) => flowOf(m).phase === "playing")
    assert.equal(begun.tickMs, 45_000, "with no votes the default mode is Classic")

    assert.equal((await ask({ stage: "speed" })).ok, false, "no lobby left to skip")
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("an admin can remove a player's nation, which signs that player out for good", async () => {
  const t = await rig()
  try {
    const server = await t.start({ adminKey: "open-sesame-123" })
    const alpha = await join(server, "Alpha Realm")
    const beta = await join(server, "Beta Realm")
    const id = (name: string) => server.world.nations.find((nation) => nation.name === name)!.id
    const target = id("Beta Realm")
    const ask = async (extra: Record<string, unknown>) => {
      alpha.client.send({ type: "admin", action: "remove", key: "open-sesame-123", ...extra })
      return alpha.client.next("admin")
    }

    alpha.client.send({ type: "admin", action: "remove", key: "nope", nationId: target })
    assert.match((await alpha.client.next("admin")).message, /not valid/)
    assert.equal((await ask({})).ok, false, "a nation must be named")
    const bot = server.world.nations.find((nation) => nation.isBot)
    if (bot) assert.match((await ask({ nationId: bot.id })).message, /not a bot/)

    const done = await ask({ nationId: target })
    assert.equal(done.ok, true, done.message)
    await beta.client.next("removed")
    assert.equal(server.world.nations.some((nation) => nation.id === target), false)

    // The old token no longer signs anyone in.
    const back = await Client.open(server.port)
    back.send({ type: "hello", token: beta.token })
    assert.equal((await back.next("hello")).loggedIn, false)
    await back.close()
    await alpha.client.close()
    await beta.client.close()
  } finally {
    await t.cleanup()
  }
})

test("a banned player's browser cannot found a nation, across restarts and world resets, until unbanned", async () => {
  const t = await rig()
  const key = "open-sesame-123"
  const villain = newVoter()
  const bystander = newVoter()
  // `expect` is the one reply to wait for: a second waiter left behind would swallow a later message of its type.
  const claim = async (server: GameServer, voter: string | undefined, name: string, expect: "claimed" | "result" = "claimed") => {
    const client = await Client.open(server.port)
    await client.next("config")
    client.send({ type: "hello", ...(voter ? { voter } : {}) })
    await client.next("hello")
    client.send({ type: "claim", name })
    const answer = await client.next(expect)
    return { client, answer }
  }
  try {
    const first = await t.start({ adminKey: key })
    const bad = await claim(first, villain, "Villain Realm")
    const good = await claim(first, bystander, "Good Realm")
    const target = first.world.nations.find((nation) => nation.name === "Villain Realm")!.id
    const ask = async (client: Client, extra: Record<string, unknown>) => {
      client.send({ type: "admin", key, ...extra })
      return client.next("admin")
    }

    assert.equal((await ask(good.client, { action: "ban", nationId: target, key: "nope" })).ok, false)
    const done = await ask(good.client, { action: "ban", nationId: target })
    assert.equal(done.ok, true, done.message)
    assert.equal((await bad.client.next("removed")).banned, true)
    assert.equal(first.world.nations.some((nation) => nation.id === target), false)
    const state = await good.client.next("state", (m) => (m.bans as unknown[] | undefined)?.length === 1)
    const [ban] = state.bans as { id: string; name: string }[]
    assert.deepEqual(Object.keys(ban!).sort(), ["id", "name"], "browser ids never leave the server")
    assert.equal(ban!.name, "Villain Realm")

    bad.client.send({ type: "claim", name: "Second Try" })
    assert.match((await bad.client.next("result")).message, /banned/)
    const anonymous = await claim(first, undefined, "Nameless Realm", "result")
    assert.equal(anonymous.answer.ok, false, "leaving out the browser id does not get round a ban")
    const innocent = await claim(first, newVoter(), "Newcomer Realm")
    assert.ok(innocent.answer.token, "others are not affected")

    assert.equal((await ask(good.client, { action: "reset" })).ok, true)
    for (const conn of [bad, good, anonymous, innocent]) await conn.client.close()
    await first.close()

    const second = await t.start({ adminKey: key })
    const retry = await claim(second, villain, "Third Try", "result")
    assert.match(retry.answer.message as string, /banned/, "the ban outlives a reset and a restart")

    assert.equal((await ask(retry.client, { action: "unban", banId: "no-such-ban" })).ok, false)
    assert.equal((await ask(retry.client, { action: "unban", banId: ban!.id })).ok, true)
    retry.client.send({ type: "claim", name: "Redeemed Realm" })
    await retry.client.next("claimed")
    await retry.client.close()
  } finally {
    await t.cleanup()
  }
})

test("a player with no browser on record is not banned, and nothing changes", async () => {
  const t = await rig()
  try {
    const server = await t.start({ adminKey: "open-sesame-123" })
    const player = await join(server, "Unknown Realm") // says hello without a browser id
    const nationId = server.world.nations.find((nation) => nation.name === "Unknown Realm")!.id
    player.client.send({ type: "admin", action: "ban", key: "open-sesame-123", nationId })
    const reply = await player.client.next("admin")
    assert.equal(reply.ok, false)
    assert.match(reply.message, /No browser is on record/)
    assert.ok(server.world.nations.some((nation) => nation.id === nationId))
    await player.client.close()
  } finally {
    await t.cleanup()
  }
})

test("the admin password signs a connection in once, and says whether it was accepted, rejected or already given", async () => {
  const t = await rig()
  try {
    const server = await t.start({ adminKey: "open-sesame-123" })
    const admin = await Client.open(server.port)
    const login = async (key: string) => {
      admin.send({ type: "admin", action: "login", key })
      const reply = await admin.next("admin-auth")
      return [reply.status, reply.message]
    }
    admin.send({ type: "admin", action: "clicks" })
    assert.equal((await admin.next("admin")).ok, false, "nothing is shown before signing in")
    assert.deepEqual(await login("guess"), ["rejected", "Password rejected."])
    assert.deepEqual(await login("open-sesame-123"), ["accepted", "Password accepted."])
    assert.deepEqual(await login("open-sesame-123"), ["already", "Already signed in."])
    admin.send({ type: "admin", action: "clicks" })
    assert.ok(Array.isArray((await admin.next("click-log")).groups), "no password is needed once signed in")

    const stranger = await Client.open(server.port)
    stranger.send({ type: "admin", action: "clicks" })
    assert.equal((await stranger.next("admin")).ok, false, "signing in covers only that connection")
    await stranger.close()
    await admin.close()
  } finally {
    await t.cleanup()
  }
})

test("the log records every button press and completed order by nation, holds no addresses, and only admins see it", async () => {
  const t = await rig()
  const key = "open-sesame-123"
  try {
    const server = await t.start({ adminKey: key })
    const first = await Client.open(server.port, { "x-forwarded-for": "198.51.100.7" })
    const second = await Client.open(server.port)
    const admin = await Client.open(server.port)
    admin.send({ type: "admin", action: "login", key })
    await admin.next("admin-auth")

    first.send({ type: "claim", name: "Clicking Realm" })
    await first.next("claimed")
    // More presses than the limit on ordinary messages: the connection stays open and every one is kept.
    for (let i = 0; i < 100; i++) first.send({ type: "click", what: `button: ${i}` })
    second.send({ type: "click", what: "button: Fit" })
    second.send({ type: "click", what: 42 })
    admin.send({ type: "click", what: "button: Admin" })
    for (const client of [first, second]) {
      client.send({ type: "hello" })
      await client.next("hello")
    }

    type Groups = { nation: string | null; entries: { at: number; admin?: boolean; what: string }[] }[]
    const read = async (client: Client): Promise<Groups> => {
      client.send({ type: "admin", action: "clicks", key })
      return (await client.next("click-log")).groups as Groups
    }
    const groups = await read(admin)
    assert.deepEqual(groups.map((group) => group.nation), ["Clicking Realm", null])
    assert.equal(groups[0]!.entries.length, 100)
    assert.equal(groups[0]!.entries[0]!.what, "button: 99", "newest first")
    assert.ok(Number.isFinite(groups[0]!.entries[0]!.at))
    assert.deepEqual(groups[1]!.entries.map((entry) => [entry.what, entry.admin]), [["button: Admin", true], ["button: Fit", undefined]])
    assert.doesNotMatch(JSON.stringify(groups), /198\.51\.100\.7|127\.0\.0\.1/)

    for (const client of [first, second, admin]) await client.close()
    await server.close()
    const again = await t.start({ adminKey: key })
    const back = await Client.open(again.port)
    assert.equal((await read(back)).length, 2, "the log is saved with the game")
    await back.close()
  } finally {
    await t.cleanup()
  }
})

test("an order is logged when it is carried out, not when it is given", async () => {
  const t = await rig()
  const key = "open-sesame-123"
  try {
    const server = await t.start({ adminKey: key })
    const { client, token } = await join(server, "Working Realm")
    const completed = async (): Promise<string[]> => {
      client.send({ type: "admin", action: "clicks", key })
      const groups = (await client.next("click-log")).groups as { nation: string | null; entries: { what: string }[] }[]
      return groups.flatMap((group) => group.entries.map((entry) => `${group.nation}: ${entry.what}`))
    }
    client.send({ type: "hello", token: token })
    const home = ((await client.next("state", (state) => Boolean(state.info))).info as { ownRegions: { id: number }[] }).ownRegions[0]!
    client.send({ type: "order", draft: { type: "develop", targetRegionId: home.id, workers: 5, focus: "farm" } })
    assert.equal((await client.next("result")).ok, true)
    assert.deepEqual(await completed(), [], "giving an order completes nothing")
    let entries: string[] = []
    for (let i = 0; i < 40 && !entries.length; i++) {
      await server.tickNow()
      entries = await completed()
    }
    assert.equal(entries.length, 1)
    assert.match(entries[0]!, /^Working Realm: order completed: develop farm at .+ with 5 workers$/)
    await server.tickNow()
    assert.equal((await completed()).length, 1, "each order is logged once")
    await client.close()
  } finally {
    await t.cleanup()
  }
})

test("addresses saved by an earlier version of the log are dropped", () => {
  const old = { at: 1, ip: "203.0.113.5", nation: "Ithaca", what: "button: Fit" }
  assert.deepEqual(cleanEntry(old), { at: 1, nation: "Ithaca", what: "button: Fit" })
})
