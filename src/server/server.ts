import { createHash, randomInt, timingSafeEqual } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { WebSocket, WebSocketServer } from "ws"
import { narrateOutcome } from "../model/narrate.js"
import type { Narrator } from "../model/narrate.js"
import { parseCommand } from "../model/parse.js"
import { acceptOrder, advanceTick, buildInfo, chooseAbility, claimNation, createWorld, endingFor, hashRandom, homelandsOpen, isEliminated, isResource, isVassal, normalizeWorld, playerStartsOf, publicMap, pushLog, removeNation, requestCancel, respondToAllianceRequest, setTax, visibleLog } from "../sim/index.js"
import type { OrderDraft, World } from "../sim/index.js"
import { worldGeometry } from "../sim/worldmap.js"
import type { Outcome } from "../sim/types.js"
import { ChatLog, cleanChatText } from "./chat.js"
import { CLICKS_KEPT, cleanEntry, clickLabel, clicksByNation } from "./clicks.js"
import { CAMPAIGN_STAGES, GAME_MODES, MAP_CHOICES, campaignTickSeconds, castMapVote, castVote, closeMapVote, isMapId, isModeId, lobbyFlow, mapById, mapVoteCounts, modeById, playingFlow, restoreFlow, startMapVote, voteCounts, winningMode } from "./flow.js"
import type { Flow } from "./flow.js"
import { Store, hashToken, newToken } from "./store.js"
import type { Ban, ClickEntry, SaveData, SaveStore } from "./store.js"

export interface ServerOptions {
  port: number
  host?: string
  /** Where world.json and its backups live when no `store` is given. Must be on a persistent disk in production. */
  dataDir: string
  /** Save backend. Defaults to files in `dataDir`; production on a host with a throwaway disk uses the remote store. */
  store?: SaveStore
  /** Folder served to browsers (index.html, style.css, js/). */
  publicDir: string
  /** Wall-clock milliseconds per simulation tick, for a game that had no vote (an older save, or when the lobby is off). */
  tickMs: number
  /**
   * How long each of the lobby's two votes stays open. A new world waits in a lobby, with no ticks and no orders: first
   * visitors vote on the map (its clock starts when someone presses Start) and nobody may found a nation; then nations are
   * founded on the winning map and vote on the game's speed. Zero or unset: no lobby, a random map, and the game starts at
   * once at `tickMs`.
   */
  lobbyMs?: number
  /** How long after a game ends before the world is replaced by a new lobby. Zero or unset: it never is. */
  rematchMs?: number
  /** After downtime, at most this many missed ticks are replayed; the rest are skipped. */
  maxCatchupTicks?: number
  seed?: number
  /** When set, claiming a nation requires this code. */
  inviteCode?: string
  /** When set, anyone who enters this key in the admin panel can erase the world and start a new one. Unset = disabled. */
  adminKey?: string
  narrator?: Narrator
  /** Set false to drive ticks manually (tests). */
  autoTick?: boolean
  now?: () => number
  log?: (line: string) => void
  maxConnections?: number
}

export interface GameServer {
  readonly port: number
  readonly world: World
  /** Wall-clock milliseconds per tick right now. A campaign lengthens it as its players gain skill. */
  readonly tickMsNow: number
  tickNow(): Promise<void>
  /** Moves the game on if a deadline has passed: voting closing, or a finished game's rematch coming due. */
  checkFlow(): Promise<void>
  /** Saves the world now and resolves when it is durable. */
  saveNow(): Promise<void>
  close(): Promise<void>
}

interface Conn {
  ws: WebSocket
  nationId: string | null
  /** The browser's own random id, for the map vote (nobody has a nation then). Null until it says hello. */
  voterId: string | null
  stamps: number[]
  alive: boolean
  /** Clicks have a budget of their own, so that busy clicking never counts against a player's orders. */
  clickStamps: number[]
  /** True once this connection has given the admin password. */
  isAdmin: boolean
}

/** The world map's outlines, as JSON. Built on first request, then kept: they are the same for every world-map game. */
let geometryJson: string | null = null
function worldGeometryJson(): string {
  geometryJson ??= JSON.stringify(worldGeometry())
  return geometryJson
}

const RATE_WINDOW_MS = 10_000
const RATE_MAX_MESSAGES = 40
/** Clicks logged per connection in one rate window; any more are dropped, and a flood ends the connection. */
const CLICK_MAX_LOGGED = 200
const CLICK_FLOOD = 400
/** The tick lengths an admin may set, in whole seconds. */
/** Browsers remembered for one player, so that a flood of made-up ids cannot grow the save without end. */
const MAX_BROWSERS_PER_PLAYER = 10
export const ADMIN_MIN_TICK_SECONDS = 1
export const ADMIN_MAX_TICK_SECONDS = 86_400
const ADMIN_FAIL_LIMIT = 5
const ADMIN_FAIL_WINDOW_MS = 10 * 60_000
const MAX_TIMER_MS = 2_147_000_000
const FOCI = ["farm", "timber", "ore", "stone"] as const
const ORDER_TYPES = ["develop", "move", "attack", "declare", "enlist", "settle", "mine", "train", "expand", "bolster", "trade", "assemble", "fish", "sail", "land", "quell"] as const

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
}

/** "5 minutes", "1 hour", "2 hours", "45 seconds". */
function paceWords(seconds: number): string {
  const unit = (count: number, name: string): string => `${count} ${name}${count === 1 ? "" : "s"}`
  if (seconds % 3600 === 0) return unit(seconds / 3600, "hour")
  if (seconds % 60 === 0) return unit(seconds / 60, "minute")
  return unit(seconds, "second")
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

export async function createGameServer(opts: ServerOptions): Promise<GameServer> {
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((line: string) => console.log(line))
  const baseTickMs = Math.max(1, Math.floor(opts.tickMs))
  const lobbyMs = Math.max(0, Math.floor(opts.lobbyMs ?? 0))
  const rematchMs = Math.max(0, Math.floor(opts.rematchMs ?? 0))
  /** Speed of the game being played. A vote sets it when the lobby closes. */
  let tickMs = baseTickMs
  const autoTick = opts.autoTick ?? true
  const maxCatchup = opts.maxCatchupTicks ?? 12
  const maxConnections = opts.maxConnections ?? 200
  const publicRoot = path.resolve(opts.publicDir)
  const store: SaveStore = opts.store ?? new Store(opts.dataDir)

  // ---- state -------------------------------------------------------------
  let world: World
  let lastTickAt: number
  let flow: Flow
  const players = new Map<string, string>() // sha256(token) -> nation id
  // There are no accounts, so for a ban a player is known by the random id their browser keeps.
  const browsers = new Map<string, Set<string>>() // nation id -> sha256(browser id) of each browser used for it
  let bans: Ban[] = [] // outlives the world: restarting does not lift a ban
  let clicks: ClickEntry[] = [] // newest last; also outlives the world

  const saved = await store.load()
  const chat = new ChatLog(saved?.chat)
  if (saved) {
    // Older saves gain any fields added since they were written.
    world = normalizeWorld(saved.world)
    lastTickAt = saved.lastTickAt
    for (const [hash, nationId] of Object.entries(saved.players)) players.set(hash, nationId)
    for (const [nationId, known] of Object.entries(saved.browsers ?? {})) browsers.set(nationId, new Set(known))
    bans = saved.bans ?? []
    clicks = (saved.clicks ?? []).map(cleanEntry)
    // A save from before game modes was a game already under way.
    flow = restoreFlow(saved.flow) ?? playingFlow(baseTickMs)
    tickMs = flow.tickMs
    log(`Loaded world at tick ${world.tick} with ${players.size} player(s).`)
  } else {
    // Every new world gets its own map unless a seed is pinned.
    const seed = opts.seed ?? randomInt(1, 2_147_483_647)
    world = createWorld({ seed })
    lastTickAt = now()
    flow = lobbyMs > 0 ? lobbyFlow(baseTickMs) : playingFlow(baseTickMs)
    log(`Created a new world (seed ${seed}, ${world.regions.length} regions).`)
  }

  if (autoTick && flow.phase === "playing" && !world.gameOver) {
    const missed = Math.floor((now() - lastTickAt) / tickMs)
    if (missed > 0) {
      const replay = Math.min(missed, maxCatchup)
      for (let i = 0; i < replay; i++) advanceAndLog()
      lastTickAt += missed * tickMs
      log(`Downtime: replayed ${replay} of ${missed} missed tick(s).`)
    }
  }

  let closed = false
  let ticking = false
  let tickTimer: ReturnType<typeof setTimeout> | null = null
  let flowTimer: ReturnType<typeof setTimeout> | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  const conns = new Set<Conn>()

  // ---- persistence -------------------------------------------------------
  function browsersByNation(): Record<string, string[]> {
    return Object.fromEntries([...browsers].map(([nationId, known]) => [nationId, [...known]]))
  }

  function saveNow(urgent = false): Promise<void> {
    return store.save({ version: 1, savedAt: now(), lastTickAt, world, players: Object.fromEntries(players), browsers: browsersByNation(), bans, clicks, chat: chat.snapshot(), flow }, { urgent })
  }

  function requestSave(): void {
    if (saveTimer || closed) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      saveNow().catch((error) => log(`Save failed: ${(error as Error).message}`))
    }, 1000)
    saveTimer.unref()
  }

  // ---- game flow: lobby, vote, play, rematch --------------------------------
  function ticksRunning(): boolean {
    return flow.phase === "playing" && !world.gameOver
  }

  function flowFor(conn: Conn): Record<string, unknown> {
    return {
      phase: flow.phase,
      stage: flow.stage,
      lobbyEndsAt: flow.lobbyEndsAt,
      /** How long each lobby vote lasts, in seconds. */
      voteSeconds: Math.round(lobbyMs / 1000),
      /** Lobby only: whether anyone has pressed Start. Until then there is nothing to vote on. */
      started: flow.stage !== "map" || flow.lobbyEndsAt !== null,
      map: world.mapKind ?? "random",
      maps: MAP_CHOICES,
      mapVotes: mapVoteCounts(flow),
      myMapVote: conn.voterId ? (flow.mapVotes[conn.voterId]?.mode ?? null) : null,
      rematchAt: world.gameOver && flow.endedAt !== null && rematchMs > 0 ? flow.endedAt + rematchMs : null,
      mode: flow.mode,
      modes: GAME_MODES,
      votes: voteCounts(flow),
      myVote: conn.nationId ? (flow.votes[conn.nationId]?.mode ?? null) : null,
    }
  }

  /**
   * Campaign only: the pace lengthens once at least half of the players have reached the next skill (see CAMPAIGN_STAGES).
   * It never speeds back up. The new pace applies from the next tick on.
   */
  function adjustCampaignSpeed(): void {
    if (flow.phase !== "playing" || flow.mode !== "campaign" || flow.tickPinned) return
    // Bots do not count, nor does a player who has been wiped out (no region, boat or order left), nor a vassal: its
    // skill neither helps a stage along nor counts among the players who have to reach it.
    const skills = world.nations.filter((nation) => !nation.isBot && !isVassal(nation) && !isEliminated(world, nation.id)).map((nation) => nation.skill)
    const seconds = Math.max(campaignTickSeconds(skills), flow.tickMs / 1000)
    if (seconds * 1000 === flow.tickMs) return
    flow.tickMs = seconds * 1000
    tickMs = flow.tickMs
    const stage = CAMPAIGN_STAGES.filter((item) => item.tickSeconds <= seconds).length
    log(`Campaign pace: one tick every ${seconds}s (stage ${stage}).`)
    pushLog(world, { tick: world.tick, audience: "public", text: `The world slows: from now on there is one tick every ${paceWords(seconds)}.` })
  }

  /** Voting has closed: play at the winning speed. */
  function startGame(): void {
    if (flow.phase !== "lobby") return
    const counts = voteCounts(flow)
    const mode = modeById(winningMode(flow))!
    flow.phase = "playing"
    flow.mode = mode.id
    delete flow.tickPinned
    flow.tickMs = mode.tickSeconds * 1000
    tickMs = flow.tickMs
    lastTickAt = now()
    const tally = GAME_MODES.map((item) => `${item.label} ${counts[item.id]}`).join(", ")
    log(`Voting closed (${tally}). ${mode.label} mode: one tick every ${mode.tickSeconds}s.`)
    pushLog(world, { tick: world.tick, audience: "public", text: `The game begins in ${mode.label} mode: one tick every ${mode.tickSeconds} seconds.` })
    saveNow(true).catch((error) => log(`Save failed: ${(error as Error).message}`))
    broadcast()
    schedule()
  }

  /** The map vote has closed: build the winning map if it is not the one already waiting, and open the speed vote. */
  function closeMapStage(): void {
    if (flow.phase !== "lobby" || flow.stage !== "map") return
    const counts = mapVoteCounts(flow)
    // With no votes at all the map is a coin toss, settled by the world's seed.
    const map = closeMapVote(flow, now(), lobbyMs, hashRandom(world.seed, 0, "map-coin"))
    // Nobody can have founded a nation yet, so the world can simply be replaced by one on the chosen map.
    if ((world.mapKind ?? "random") !== map) world = createWorld({ seed: world.seed, map })
    const label = mapById(map)!.label
    log(`Map vote closed (${MAP_CHOICES.map((item) => `${item.label} ${counts[item.id]}`).join(", ")}): ${label}, ${world.regions.length} regions.`)
    pushLog(world, { tick: world.tick, audience: "public", text: `The map vote is over: this game is played on the ${label.toLowerCase()}. Found your nation and vote on the game's speed.` })
    saveNow(true).catch((error) => log(`Save failed: ${(error as Error).message}`))
    broadcast()
  }

  /** Acts on any deadline that has passed. */
  async function checkFlow(): Promise<void> {
    const t = now()
    if (flow.phase === "lobby" && flow.stage === "map" && flow.lobbyEndsAt !== null && t >= flow.lobbyEndsAt) closeMapStage()
    if (flow.phase === "lobby" && flow.stage === "speed" && flow.lobbyEndsAt !== null && t >= flow.lobbyEndsAt) {
      // A game nobody has joined does not start: the speed vote waits for the first nation, then runs its full time.
      if (world.nations.some((nation) => !nation.isBot)) startGame()
      else {
        flow.lobbyEndsAt = null
        broadcast()
      }
    }
    if (world.gameOver && flow.endedAt !== null && rematchMs > 0 && t >= flow.endedAt + rematchMs) {
      await resetWorld("The game ended, so a new lobby has opened")
    }
  }

  /** Arms a timer for the next deadline: voting closing, or the rematch. Needs re-arming whenever either changes. */
  function scheduleFlow(): void {
    if (flowTimer) clearTimeout(flowTimer)
    flowTimer = null
    if (closed || !autoTick) return
    let due: number | null = null
    if (flow.phase === "lobby" && flow.lobbyEndsAt !== null) due = flow.lobbyEndsAt
    else if (world.gameOver && flow.endedAt !== null && rematchMs > 0) due = flow.endedAt + rematchMs
    if (due === null) return
    flowTimer = setTimeout(() => {
      flowTimer = null
      if (closed) return
      checkFlow()
        .catch((error) => log(`Game flow failed: ${(error as Error).message}`))
        .finally(scheduleFlow)
    }, Math.min(Math.max(due - now(), 250), MAX_TIMER_MS))
    flowTimer.unref()
  }

  const notStarted = "The game has not started yet. Orders open when voting closes."

  // ---- views -------------------------------------------------------------
  function stateFor(conn: Conn): Record<string, unknown> {
    return {
      type: "state",
      tick: world.tick,
      tickMs,
      serverTime: now(),
      nextTickAt: ticksRunning() ? lastTickAt + tickMs : null,
      flow: flowFor(conn),
      homelandsTotal: playerStartsOf(world).length,
      homelandsOpen: homelandsOpen(world),
      map: publicMap(world),
      info: conn.nationId ? buildInfo(world, conn.nationId) : null,
      log: visibleLog(world, conn.nationId ?? "~spectator"),
      ending: endingFor(world, conn.nationId),
      // Names only: which browsers are banned never leaves the server.
      ...(opts.adminKey ? { bans: bans.map(({ id, name }) => ({ id, name })) } : {}),
    }
  }

  function send(ws: WebSocket, message: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
  }

  function sendState(conn: Conn): void {
    send(conn.ws, stateFor(conn))
  }

  function broadcast(): void {
    for (const conn of conns) sendState(conn)
  }

  // ---- ticking -----------------------------------------------------------
  async function attachNarration(outcomes: Outcome[]): Promise<void> {
    if (!opts.narrator) return
    for (const outcome of outcomes) {
      const text = await narrateOutcome(outcome, opts.narrator)
      if (!text) continue
      for (let i = world.log.length - 1; i >= 0; i--) {
        const entry = world.log[i]!
        if (entry.tick === world.tick && entry.text === outcome.summary) {
          entry.narration = text
          break
        }
      }
    }
  }

  async function tickNow(): Promise<void> {
    if (ticking || flow.phase !== "playing") return
    ticking = true
    try {
      const report = advanceAndLog()
      lastTickAt += tickMs
      adjustCampaignSpeed()
      if (world.gameOver && flow.endedAt === null) {
        flow.endedAt = now()
        scheduleFlow()
      }
      await attachNarration(report.outcomes)
      await saveNow().catch((error) => log(`Save failed: ${(error as Error).message}`))
      broadcast()
    } finally {
      ticking = false
    }
  }

  function schedule(): void {
    if (tickTimer) clearTimeout(tickTimer)
    tickTimer = null
    if (closed || !autoTick || !ticksRunning()) return
    const delay = Math.min(Math.max(lastTickAt + tickMs - now(), 50), MAX_TIMER_MS)
    tickTimer = setTimeout(() => {
      tickTimer = null
      if (closed) return
      if (now() < lastTickAt + tickMs) return schedule()
      tickNow()
        .catch((error) => log(`Tick failed: ${(error as Error).message}`))
        .finally(schedule)
    }, delay)
    tickTimer.unref()
  }

  // ---- http --------------------------------------------------------------
  const httpServer = http.createServer((req, res) => {
    handleHttp(req, res).catch((error) => {
      log(`HTTP error: ${(error as Error).message}`)
      if (!res.headersSent) respond(res, 500, "text/plain; charset=utf-8", "Server error")
      else res.end()
    })
  })

  function respond(res: http.ServerResponse, status: number, type: string, body: string | Buffer, head = false): void {
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, "Cache-Control": "no-cache" })
    res.end(head ? undefined : body)
  }

  async function handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const head = req.method === "HEAD"
    if (req.method !== "GET" && !head) return respond(res, 405, "text/plain; charset=utf-8", "Method not allowed")
    let pathname: string
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname
    } catch {
      return respond(res, 400, "text/plain; charset=utf-8", "Bad request")
    }

    if (pathname === "/health") {
      const body = JSON.stringify({ ok: true, tick: world.tick, players: players.size, nextTickAt: ticksRunning() ? lastTickAt + tickMs : null })
      return respond(res, 200, "application/json; charset=utf-8", body, head)
    }
    if (pathname === "/api/world-geometry") {
      // The outlines never change, so browsers may keep them for a day.
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=86400" })
      return void res.end(head ? undefined : worldGeometryJson())
    }
    if (pathname === "/api/map") {
      return respond(res, 200, "application/json; charset=utf-8", JSON.stringify({ tick: world.tick, ...publicMap(world) }), head)
    }

    let relative: string
    try {
      relative = decodeURIComponent(pathname)
    } catch {
      return respond(res, 400, "text/plain; charset=utf-8", "Bad request")
    }
    if (relative.includes("\0")) return respond(res, 400, "text/plain; charset=utf-8", "Bad request")
    if (relative.endsWith("/")) relative += "index.html"
    if (relative.split("/").some((segment) => segment.startsWith("."))) {
      return respond(res, 404, "text/plain; charset=utf-8", "Not found")
    }
    const full = path.join(publicRoot, path.normalize(relative))
    if (full !== publicRoot && !full.startsWith(publicRoot + path.sep)) {
      return respond(res, 404, "text/plain; charset=utf-8", "Not found")
    }
    try {
      const info = await stat(full)
      if (!info.isFile()) return respond(res, 404, "text/plain; charset=utf-8", "Not found")
      const type = MIME[path.extname(full).toLowerCase()] ?? "application/octet-stream"
      return respond(res, 200, type, await readFile(full), head)
    } catch {
      return respond(res, 404, "text/plain; charset=utf-8", "Not found")
    }
  }

  // ---- websocket ---------------------------------------------------------
  const wss = new WebSocketServer({ server: httpServer, path: "/ws", maxPayload: 4096 })

  function inviteOk(given: unknown): boolean {
    if (!opts.inviteCode) return true
    if (typeof given !== "string") return false
    const a = createHash("sha256").update(given).digest()
    const b = createHash("sha256").update(opts.inviteCode).digest()
    return timingSafeEqual(a, b)
  }

  // ---- admin -------------------------------------------------------------
  let adminFailures: number[] = []

  function adminKeyOk(given: unknown): boolean {
    if (!opts.adminKey || typeof given !== "string") return false
    const a = createHash("sha256").update(given).digest()
    const b = createHash("sha256").update(opts.adminKey).digest()
    return timingSafeEqual(a, b)
  }

  /** Throws the whole world away and starts a new one with a new map. Players must claim nations again. */
  async function resetWorld(reason = "The world was restarted"): Promise<string> {
    const deadline = Date.now() + 10_000
    while (ticking) {
      if (Date.now() > deadline) throw new Error("A tick is still running. Try again in a moment.")
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    // Everything from here to the swap is synchronous, so no tick can start halfway through it.
    const before: SaveData = { version: 1, savedAt: now(), lastTickAt, world, players: Object.fromEntries(players), browsers: browsersByNation(), bans, clicks, chat: chat.snapshot(), flow }
    const discarded = players.size
    const seed = randomInt(1, 2_147_483_647)
    world = createWorld({ seed })
    lastTickAt = now()
    flow = lobbyMs > 0 ? lobbyFlow(baseTickMs) : playingFlow(baseTickMs)
    // The new lobby waits for someone to press Start, even if players are still connected.
    tickMs = baseTickMs
    players.clear()
    browsers.clear()
    chat.clear()
    for (const conn of conns) {
      conn.nationId = null
      send(conn.ws, { type: "reset" })
    }
    log(`${reason}: new world (seed ${seed}, ${world.regions.length} regions); ${discarded} player(s) cleared.`)
    broadcast()
    scheduleFlow()
    schedule()

    if (store.archive) {
      const name = `before-reset-${new Date(before.savedAt).toISOString().replace(/[:.]/g, "-")}`
      await store.archive(name, before).catch((error) => log(`Could not archive the old world: ${(error as Error).message}`))
    }
    await saveNow(true)
    await store.flush()
    return `${reason} with a new map (${world.regions.length} regions). ${discarded} player(s) must claim nations again.`
  }

  /**
   * Admin: sets the length of a tick, in whole seconds. The countdown to the next tick starts again from now, so a shorter
   * tick never makes the server race through the time that has already passed. In a campaign this also stops the pace
   * from slowing itself as nations grow (see adjustCampaignSpeed): the admin's number stays until the game ends.
   */
  function setTickSeconds(raw: unknown): [boolean, string] {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < ADMIN_MIN_TICK_SECONDS || raw > ADMIN_MAX_TICK_SECONDS) {
      return [false, `A tick must last a whole number of seconds, from ${ADMIN_MIN_TICK_SECONDS} to ${ADMIN_MAX_TICK_SECONDS}.`]
    }
    if (flow.phase !== "playing") return [false, "The game has not begun: the speed is set by the vote until it does."]
    flow.tickMs = raw * 1000
    flow.tickPinned = true
    tickMs = flow.tickMs
    lastTickAt = now()
    log(`Admin: one tick every ${raw}s.`)
    pushLog(world, { tick: world.tick, audience: "public", text: `An admin changed the pace: from now on there is one tick every ${paceWords(raw)}.` })
    saveNow(true).catch((error) => log(`Save failed: ${(error as Error).message}`))
    broadcast()
    schedule()
    const note = flow.mode === "campaign" ? " The campaign no longer slows itself as nations grow." : ""
    return [true, `One tick every ${paceWords(raw)} from now on.${note}`]
  }

  /**
   * Admin: ends the current lobby stage at once, as if its clock had run out. Unlike the clock, it starts the game even if
   * no nation has been founded yet. `stage` is the stage the admin was looking at, so that a skip sent just as the lobby
   * moves on cannot end the next stage too.
   */
  function skipLobbyStage(stage: unknown): [boolean, string] {
    if (flow.phase !== "lobby") return [false, "The game has already begun: there is no lobby stage to skip."]
    if (stage !== flow.stage) return [false, "The lobby has already moved on. Nothing was skipped."]
    const mapStage = flow.stage === "map"
    log(`Admin: skipped the ${mapStage ? "map" : "speed"} vote.`)
    if (mapStage) closeMapStage()
    else startGame()
    scheduleFlow()
    return [true, mapStage ? "The map vote was closed early. The speed vote is open." : "The speed vote was closed early. The game has begun."]
  }

  /** Waits for a tick that is being worked on to finish. False if it takes too long. */
  async function tickSettled(): Promise<boolean> {
    const deadline = Date.now() + 10_000
    while (ticking) {
      if (Date.now() > deadline) return false
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    return true
  }

  /** Forgets the player of a nation that has just been removed, and signs out any page still open on it. */
  function signOut(nationId: string, banned: boolean): void {
    for (const [hash, id] of players) if (id === nationId) players.delete(hash)
    browsers.delete(nationId)
    delete flow.votes[nationId]
    for (const conn of conns) {
      if (conn.nationId !== nationId) continue
      conn.nationId = null
      send(conn.ws, { type: "removed", banned })
      send(conn.ws, { type: "chat-history", messages: chat.historyFor(null) })
    }
  }

  function saveAndShow(): void {
    saveNow(true).catch((error) => log(`Save failed: ${(error as Error).message}`))
    broadcast()
  }

  /** Admin: takes one player's nation out of the game (see removeNation) and signs that player out. */
  async function removePlayer(nationId: unknown): Promise<[boolean, string]> {
    if (typeof nationId !== "string") return [false, "Choose a nation to remove."]
    if (!(await tickSettled())) return [false, "A tick is still running. Try again in a moment."]
    const result = removeNation(world, nationId)
    if (!result.ok) return [false, result.message]
    signOut(nationId, false)
    log(`Admin: removed ${result.name} from the game.`)
    saveAndShow()
    return [true, `${result.name} has been removed from the game.`]
  }

  /** Admin: bars a player from founding nations, for good or until unbanned, and removes their nation. */
  async function banPlayer(nationId: unknown): Promise<[boolean, string]> {
    if (typeof nationId !== "string") return [false, "Choose a nation to ban."]
    if (!(await tickSettled())) return [false, "A tick is still running. Try again in a moment."]
    const nation = world.nations.find((item) => item.id === nationId)
    if (!nation) return [false, "That nation is no longer in the game."]
    if (nation.isBot) return [false, "Only a player can be banned, not a bot."]
    const known = [...(browsers.get(nationId) ?? [])]
    if (known.length === 0) {
      return [false, `No browser is on record for ${nation.name}: its player has not connected since bans were added. Nothing was changed.`]
    }
    bans.push({ id: newToken().slice(0, 16), name: nation.name, at: now(), browsers: known })
    const others = world.nations.filter((item) => item.id !== nationId && known.some((hash) => browsers.get(item.id)?.has(hash))).map((item) => item.name)
    // Once a game has ended its nations stay as they are; the ban still holds for the games after it.
    const removed = removeNation(world, nationId).ok
    if (removed) signOut(nationId, true)
    log(`Admin: banned the player of ${nation.name}.`)
    saveAndShow()
    const fate = removed ? "and the nation has been removed" : "but the game has ended, so the nation stays until the next one"
    const also = others.length > 0 ? ` The same browser also plays ${others.join(" and ")}, which was not removed.` : ""
    return [true, `The player of ${nation.name} is banned, ${fate}.${also}`]
  }

  /** Admin: lifts a ban. The nation that was removed does not come back. */
  function unbanPlayer(banId: unknown): [boolean, string] {
    const ban = bans.find((item) => item.id === banId)
    if (!ban) return [false, "That player is not on the banned list."]
    bans = bans.filter((item) => item !== ban)
    log(`Admin: unbanned the player of ${ban.name}.`)
    saveAndShow()
    return [true, `The player of ${ban.name} may found a nation again.`]
  }

  /** Checks an admin password. Returns why it was refused, or null when it is right. */
  function adminKeyRefusal(given: unknown): string | null {
    const t = now()
    adminFailures = adminFailures.filter((stamp) => t - stamp < ADMIN_FAIL_WINDOW_MS)
    if (adminFailures.length >= ADMIN_FAIL_LIMIT) return "Too many wrong keys. Try again in a few minutes."
    if (!adminKeyOk(given)) {
      adminFailures.push(t)
      log("Admin: a wrong key was entered.")
      return "That key is not valid."
    }
    adminFailures = []
    return null
  }

  /** Signs this connection in as an admin, for as long as it stays open. */
  function adminLogin(conn: Conn, given: unknown): void {
    const answer = (status: "accepted" | "rejected" | "already", message: string) => send(conn.ws, { type: "admin-auth", status, message })
    if (!opts.adminKey) return answer("rejected", "Password rejected: admin tools are not enabled on this server.")
    if (conn.isAdmin) return answer("already", "Already signed in.")
    const refusal = adminKeyRefusal(given)
    if (refusal) return answer("rejected", adminFailures.length >= ADMIN_FAIL_LIMIT ? "Password rejected: too many wrong tries. Wait a few minutes." : "Password rejected.")
    conn.isAdmin = true
    answer("accepted", "Password accepted.")
  }

  async function handleAdmin(conn: Conn, message: Record<string, unknown>): Promise<void> {
    if (message.action === "login") return adminLogin(conn, message.key)
    const reply = (ok: boolean, text: string) => send(conn.ws, { type: "admin", ok, message: text })
    if (!opts.adminKey) return reply(false, "Admin tools are not enabled on this server.")
    // A signed-in connection needs no password again; any other must send the right one with the action.
    if (!conn.isAdmin) {
      const refusal = adminKeyRefusal(message.key)
      if (refusal) return reply(false, refusal)
    }
    // The log goes to the admin who asked and nobody else.
    if (message.action === "clicks") return send(conn.ws, { type: "click-log", groups: clicksByNation(clicks) })
    if (message.action === "speed") return reply(...setTickSeconds(message.seconds))
    if (message.action === "skip") return reply(...skipLobbyStage(message.stage))
    if (message.action === "remove") return reply(...(await removePlayer(message.nationId)))
    if (message.action === "ban") return reply(...(await banPlayer(message.nationId)))
    if (message.action === "unban") return reply(...unbanPlayer(message.banId))
    if (message.action !== "reset") return reply(false, "Unknown admin action.")
    try {
      reply(true, await resetWorld())
    } catch (error) {
      log(`Admin reset failed: ${(error as Error).message}`)
      reply(false, `The world was reset in memory, but saving it failed: ${(error as Error).message}`)
    }
  }

  function finite(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined
  }

  function sanitizeDraft(raw: unknown): OrderDraft | null {
    if (!raw || typeof raw !== "object") return null
    const d = raw as Record<string, unknown>
    if (typeof d.type !== "string" || !(ORDER_TYPES as readonly string[]).includes(d.type)) return null
    const draft: OrderDraft = { type: d.type as OrderDraft["type"], targetRegionId: finite(d.targetRegionId) ?? -1 }
    const amount = finite(d.amount)
    if (amount !== undefined) draft.amount = amount
    const from = finite(d.fromRegionId)
    if (from !== undefined) draft.fromRegionId = from
    const wealth = finite(d.wealth)
    if (wealth !== undefined) draft.wealth = wealth
    const ticks = finite(d.ticks)
    if (ticks !== undefined) draft.ticks = ticks
    const workers = finite(d.workers)
    if (workers !== undefined) draft.workers = workers
    const soldiers = finite(d.soldiers)
    if (soldiers !== undefined) draft.soldiers = soldiers
    const farmers = finite(d.farmers)
    if (farmers !== undefined) draft.farmers = farmers
    const boatId = finite(d.boatId)
    if (boatId !== undefined) draft.boatId = boatId
    if (d.cargo && typeof d.cargo === "object") {
      const cargo: NonNullable<OrderDraft["cargo"]> = {}
      for (const kind of ["food", "timber", "ore", "stone"] as const) {
        const amount = finite((d.cargo as Record<string, unknown>)[kind])
        if (amount !== undefined) cargo[kind] = amount
      }
      draft.cargo = cargo
    }
    if (typeof d.focus === "string" && (FOCI as readonly string[]).includes(d.focus)) draft.focus = d.focus as (typeof FOCI)[number]
    if (d.unit === "workers" || d.unit === "soldiers" || isResource(d.unit)) draft.unit = d.unit
    if (d.hero === true) draft.hero = true
    if (typeof d.allyNationId === "string" && d.allyNationId.length <= 64) draft.allyNationId = d.allyNationId
    if (d.stance === "war" || d.stance === "peace" || d.stance === "alliance" || d.stance === "surrender") draft.stance = d.stance
    return draft
  }

  function placeOrder(conn: Conn, draft: OrderDraft): void {
    if (!conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "Claim a nation first." })
    if (flow.phase === "lobby") return send(conn.ws, { type: "result", ok: false, message: notStarted })
    const result = acceptOrder(world, conn.nationId, draft)
    send(conn.ws, { type: "result", ok: result.ok, message: result.message })
    if (result.ok) {
      requestSave()
      sendState(conn)
    }
  }

  function chatError(conn: Conn, text: string): void {
    send(conn.ws, { type: "chat-error", message: text })
  }

  /** Global messages go to every connection; private ones only to the two nations involved. */
  function handleChat(conn: Conn, message: Record<string, unknown>): void {
    if (!conn.nationId) return chatError(conn, "Claim a nation to take part in the chat.")
    const sender = world.nations.find((nation) => nation.id === conn.nationId)
    if (!sender) return chatError(conn, "Your nation could not be found.")
    if (message.scope !== "global" && message.scope !== "private") return chatError(conn, "Choose global or private chat.")
    const text = cleanChatText(message.text)
    if (!text) return chatError(conn, "Write something to send.")

    let recipient: { id: string; name: string } | undefined
    if (message.scope === "private") {
      const to = message.to
      if (typeof to !== "string" || to.length > 64) return chatError(conn, "Choose a player to write to.")
      if (to === sender.id) return chatError(conn, "You cannot write privately to yourself.")
      const target = world.nations.find((nation) => nation.id === to)
      // Only nations that a person commands can read a private message.
      if (!target || !new Set(players.values()).has(target.id)) return chatError(conn, "That nation is not commanded by a player.")
      recipient = target
    }
    if (!chat.allow(sender.id, now())) return chatError(conn, "You are sending messages too quickly. Wait a few seconds.")

    const sent = chat.add({
      at: now(),
      scope: message.scope,
      fromId: sender.id,
      fromName: sender.name,
      ...(recipient ? { toId: recipient.id, toName: recipient.name } : {}),
      text,
    })
    for (const other of conns) {
      if (sent.scope === "global" || other.nationId === sent.fromId || other.nationId === sent.toId) {
        send(other.ws, { type: "chat", message: sent })
      }
    }
    requestSave()
  }

  /** Remembers which browser a player uses, so that the player can be banned later. */
  function noteBrowser(conn: Conn): void {
    if (!conn.nationId || !conn.voterId) return
    const known = browsers.get(conn.nationId) ?? new Set<string>()
    const hash = hashToken(conn.voterId)
    if (known.has(hash) || known.size >= MAX_BROWSERS_PER_PLAYER) return
    browsers.set(conn.nationId, known.add(hash))
    requestSave()
  }

  /** Why this connection may not found a nation because of a ban, or null when it may. */
  function banRefusal(conn: Conn): string | null {
    if (bans.length === 0) return null
    if (!conn.voterId) return "Your browser could not be identified. Reload the page and try again."
    const hash = hashToken(conn.voterId)
    return bans.some((ban) => ban.browsers.includes(hash)) ? "You have been banned from founding nations." : null
  }

  /**
   * Adds to the click log. It is written out with the next save of the game, and on shutdown: an entry forces no save.
   * With no admin key nobody could read the log, so none is kept.
   */
  function addToLog(entry: ClickEntry): void {
    if (!opts.adminKey) return
    clicks.push(cleanEntry(entry))
    if (clicks.length > CLICKS_KEPT) clicks.splice(0, clicks.length - CLICKS_KEPT)
  }

  function recordClick(conn: Conn, raw: unknown, t: number): void {
    const what = clickLabel(raw)
    if (what === null) return
    const nation = conn.nationId ? world.nations.find((item) => item.id === conn.nationId)?.name : undefined
    addToLog({ at: t, nation, admin: conn.isAdmin, what })
  }

  /** Moves the world on one tick, and logs each player's order that was carried out on it. Bots are not players. */
  function advanceAndLog(): ReturnType<typeof advanceTick> {
    const names = new Map(world.nations.filter((nation) => !nation.isBot).map((nation) => [nation.id, nation.name]))
    const pending = world.orders.filter((order) => order.status === "active" && names.has(order.nationId))
    const report = advanceTick(world)
    for (const order of pending) {
      // Orders that were cancelled or broken off end as "interrupted": they were never completed.
      if (order.status !== "resolved") continue
      const failed = report.outcomes.some((outcome) => outcome.orderId === order.id && !outcome.success)
      addToLog({ at: now(), nation: names.get(order.nationId), what: `order completed: ${order.line ?? order.type}${failed ? " (unsuccessful)" : ""}` })
    }
    return report
  }

  function handleMessage(conn: Conn, message: Record<string, unknown>): void {
    switch (message.type) {
      case "hello": {
        const token = message.token
        conn.nationId = null
        if (typeof token === "string" && /^[0-9a-f]{48}$/.test(token)) {
          conn.nationId = players.get(hashToken(token)) ?? null
        }
        if (typeof message.voter === "string" && /^[0-9a-f]{32}$/.test(message.voter)) conn.voterId = message.voter
        noteBrowser(conn)
        send(conn.ws, { type: "hello", loggedIn: conn.nationId !== null, nationId: conn.nationId })
        sendState(conn)
        return send(conn.ws, { type: "chat-history", messages: chat.historyFor(conn.nationId) })
      }
      case "chat":
        return handleChat(conn, message)
      case "claim": {
        if (conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "You already command a nation." })
        if (flow.phase === "lobby" && flow.stage === "map") {
          return send(conn.ws, { type: "result", ok: false, message: "Nations can be founded once the map vote closes." })
        }
        const barred = banRefusal(conn)
        if (barred) return send(conn.ws, { type: "result", ok: false, message: barred })
        if (!inviteOk(message.invite)) return send(conn.ws, { type: "result", ok: false, message: "That invite code is not valid." })
        if (typeof message.name !== "string" || message.name.length > 64) {
          return send(conn.ws, { type: "result", ok: false, message: "Choose a nation name." })
        }
        const regionId = message.regionId
        if (regionId !== undefined && (typeof regionId !== "number" || !Number.isInteger(regionId))) {
          return send(conn.ws, { type: "result", ok: false, message: "Choose a region on the map for your homeland." })
        }
        const claim = claimNation(world, message.name, regionId)
        if (!claim.ok) return send(conn.ws, { type: "result", ok: false, message: claim.message })
        const token = newToken()
        players.set(hashToken(token), claim.nation.id)
        conn.nationId = claim.nation.id
        noteBrowser(conn)
        send(conn.ws, { type: "claimed", token, nationId: claim.nation.id })
        if (flow.phase === "lobby" && flow.lobbyEndsAt === null && lobbyMs > 0) {
          flow.lobbyEndsAt = now() + lobbyMs
          scheduleFlow()
          log(`The first nation was founded: the speed vote is open for ${Math.round(lobbyMs / 1000)}s.`)
        }
        saveNow(true).catch((error) => log(`Save failed: ${(error as Error).message}`))
        return broadcast()
      }
      case "command": {
        if (!conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "Claim a nation first." })
        const parsed = parseCommand(typeof message.text === "string" ? message.text : "", world, conn.nationId)
        if (!parsed.ok) return send(conn.ws, { type: "result", ok: false, message: parsed.message })
        return placeOrder(conn, parsed.draft)
      }
      case "order": {
        const draft = sanitizeDraft(message.draft)
        if (!draft) return send(conn.ws, { type: "result", ok: false, message: "That order is not valid." })
        return placeOrder(conn, draft)
      }
      case "start": {
        // The map vote's clock starts when someone present presses Start, so a vote never runs out with nobody there.
        const started = startMapVote(flow, now(), lobbyMs)
        send(conn.ws, { type: "result", ok: started.ok, message: started.message })
        if (!started.ok) return
        scheduleFlow()
        requestSave()
        log(`Someone pressed Start: the map vote is open for ${Math.round(lobbyMs / 1000)}s.`)
        return broadcast()
      }
      case "map-vote": {
        if (!conn.voterId) return send(conn.ws, { type: "result", ok: false, message: "Your browser could not be identified. Reload the page and try again." })
        if (flow.phase === "lobby" && flow.stage === "map" && flow.lobbyEndsAt === null) {
          return send(conn.ws, { type: "result", ok: false, message: "Press Start to open the voting first." })
        }
        if (flow.phase !== "lobby" || flow.stage !== "map" || (flow.lobbyEndsAt !== null && now() >= flow.lobbyEndsAt)) {
          return send(conn.ws, { type: "result", ok: false, message: "The map vote is closed." })
        }
        if (message.map !== null && !isMapId(message.map)) return send(conn.ws, { type: "result", ok: false, message: "That is not a map." })
        const result = castMapVote(flow, conn.voterId, message.map as Parameters<typeof castMapVote>[2])
        send(conn.ws, { type: "result", ok: result.ok, message: result.message })
        if (!result.ok) return
        requestSave()
        return broadcast()
      }
      case "vote": {
        if (flow.phase === "lobby" && flow.stage === "map") return send(conn.ws, { type: "result", ok: false, message: "The speed vote opens when the map vote closes." })
        if (!conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "Found a nation and pick a homeland before you vote." })
        if (flow.phase !== "lobby" || flow.lobbyEndsAt === null || now() >= flow.lobbyEndsAt) {
          return send(conn.ws, { type: "result", ok: false, message: "Voting is closed." })
        }
        if (message.mode !== null && !isModeId(message.mode)) return send(conn.ws, { type: "result", ok: false, message: "That is not a game mode." })
        const result = castVote(flow, conn.nationId, message.mode as Parameters<typeof castVote>[2])
        send(conn.ws, { type: "result", ok: result.ok, message: result.message })
        if (!result.ok) return
        requestSave()
        return broadcast()
      }
      case "alliance": {
        if (!conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "Claim a nation first." })
        if (flow.phase === "lobby") return send(conn.ws, { type: "result", ok: false, message: notStarted })
        if (typeof message.requestId !== "string" || message.requestId.length > 64 || typeof message.accept !== "boolean") {
          return send(conn.ws, { type: "result", ok: false, message: "That answer is not valid." })
        }
        const answer = respondToAllianceRequest(world, conn.nationId, message.requestId, message.accept)
        send(conn.ws, { type: "result", ok: answer.ok, message: answer.message })
        if (!answer.ok) return sendState(conn)
        requestSave()
        return broadcast()
      }
      case "ability": {
        if (!conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "Claim a nation first." })
        if (flow.phase === "lobby") return send(conn.ws, { type: "result", ok: false, message: notStarted })
        if (typeof message.nationId !== "string" || message.nationId.length > 64 || typeof message.ability !== "string" || message.ability.length > 64) {
          return send(conn.ws, { type: "result", ok: false, message: "That choice is not valid." })
        }
        const chosen = chooseAbility(world, conn.nationId, message.nationId, message.ability)
        send(conn.ws, { type: "result", ok: chosen.ok, message: chosen.message })
        if (chosen.ok) requestSave()
        // What another nation's hero can do shows to those with Military intelligence, so everyone is refreshed.
        return chosen.ok ? broadcast() : sendState(conn)
      }
      case "cancel": {
        if (!conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "Claim a nation first." })
        if (flow.phase === "lobby") return send(conn.ws, { type: "result", ok: false, message: notStarted })
        const answer = requestCancel(world, conn.nationId, message.orderId)
        send(conn.ws, { type: "result", ok: answer.ok, message: answer.message })
        if (!answer.ok) return sendState(conn)
        requestSave()
        return broadcast()
      }
      case "tax": {
        if (!conn.nationId) return send(conn.ws, { type: "result", ok: false, message: "Claim a nation first." })
        if (flow.phase === "lobby") return send(conn.ws, { type: "result", ok: false, message: notStarted })
        const answer = setTax(world, conn.nationId, message.percent)
        send(conn.ws, { type: "result", ok: answer.ok, message: answer.message })
        if (!answer.ok) return sendState(conn)
        requestSave()
        return broadcast()
      }
      case "admin":
        void handleAdmin(conn, message).catch((error) => log(`Admin error: ${(error as Error).message}`))
        return
      case "info":
        return sendState(conn)
      default:
        return send(conn.ws, { type: "error", message: "Unknown message type." })
    }
  }

  wss.on("connection", (ws) => {
    if (conns.size >= maxConnections) {
      ws.close(1013, "Server is full")
      return
    }
    const conn: Conn = { ws, nationId: null, voterId: null, stamps: [], alive: true, clickStamps: [], isAdmin: false }
    conns.add(conn)
    ws.on("error", () => undefined)
    ws.on("pong", () => {
      conn.alive = true
    })
    ws.on("close", () => {
      conns.delete(conn)
    })
    ws.on("message", (data, isBinary) => {
      conn.alive = true
      const t = now()
      conn.stamps = conn.stamps.filter((stamp) => t - stamp < RATE_WINDOW_MS)
      let parsed: unknown
      try {
        if (!isBinary) parsed = JSON.parse(data.toString())
      } catch {
        parsed = undefined
      }
      if ((parsed as { type?: unknown } | null | undefined)?.type === "click") {
        conn.clickStamps = conn.clickStamps.filter((stamp) => t - stamp < RATE_WINDOW_MS)
        if (conn.clickStamps.length >= CLICK_FLOOD) return ws.close(1008, "Too many messages")
        conn.clickStamps.push(t)
        if (conn.clickStamps.length <= CLICK_MAX_LOGGED) recordClick(conn, (parsed as { what?: unknown }).what, t)
        return
      }
      if (conn.stamps.length >= RATE_MAX_MESSAGES) {
        ws.close(1008, "Too many messages")
        return
      }
      conn.stamps.push(t)
      if (isBinary) return send(ws, { type: "error", message: "Text only." })
      if (parsed === undefined) return send(ws, { type: "error", message: "Invalid JSON." })
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return send(ws, { type: "error", message: "Invalid message." })
      }
      try {
        handleMessage(conn, parsed as Record<string, unknown>)
      } catch (error) {
        log(`Message error: ${(error as Error).message}`)
        send(ws, { type: "error", message: "Something went wrong." })
      }
    })
    send(ws, { type: "config", inviteRequired: Boolean(opts.inviteCode), adminEnabled: Boolean(opts.adminKey) })
  })

  const heartbeat = setInterval(() => {
    for (const conn of conns) {
      if (!conn.alive) {
        conn.ws.terminate()
        continue
      }
      conn.alive = false
      conn.ws.ping()
    }
  }, 30_000)
  heartbeat.unref()

  // ---- start / stop ------------------------------------------------------
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject)
    httpServer.listen(opts.port, opts.host ?? "0.0.0.0", () => resolve())
  })
  const port = (httpServer.address() as AddressInfo).port
  // A save made with the lobby on may be loaded with it off, and a game found over has not yet had its rematch clock started.
  if (flow.phase === "lobby" && lobbyMs === 0) startGame()
  if (world.gameOver && flow.endedAt === null) flow.endedAt = now()
  await saveNow(true).catch((error) => log(`Initial save failed: ${(error as Error).message}`))
  schedule()
  scheduleFlow()
  if (autoTick) void checkFlow().catch((error) => log(`Game flow failed: ${(error as Error).message}`)).finally(scheduleFlow)

  async function close(): Promise<void> {
    if (closed) return
    closed = true
    if (tickTimer) clearTimeout(tickTimer)
    if (flowTimer) clearTimeout(flowTimer)
    if (saveTimer) clearTimeout(saveTimer)
    clearInterval(heartbeat)
    for (const conn of conns) conn.ws.close(1001, "Server restarting")
    await new Promise<void>((resolve) => wss.close(() => resolve()))
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve())
      httpServer.closeAllConnections()
    })
    await saveNow(true).catch((error) => log(`Final save failed: ${(error as Error).message}`))
    await store.flush().catch((error) => log(`Final save failed: ${(error as Error).message}`))
  }

  return {
    port,
    get world() {
      return world
    },
    get tickMsNow() {
      return tickMs
    },
    tickNow,
    checkFlow,
    async saveNow() {
      await saveNow(true)
      await store.flush()
    },
    close,
  }
}
