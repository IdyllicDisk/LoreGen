import path from "node:path"
import { fileURLToPath } from "node:url"
import { RemoteStore } from "./remote-store.js"
import { createGameServer } from "./server.js"
import type { GameServer } from "./server.js"
import { Store } from "./store.js"
import type { SaveStore } from "./store.js"

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === "") return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) {
    console.warn(`Ignoring ${name}="${raw}": not a number. Using ${fallback}.`)
    return fallback
  }
  return Math.min(max, Math.max(min, Math.floor(value)))
}

const root = fileURLToPath(new URL("../../", import.meta.url))
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, "data"))
const tickSeconds = intFromEnv("TICK_SECONDS", 30, 1, 86_400)
// A new world waits in a lobby while players vote, first on the map and then on the game's speed (see flow.ts). Each of
// the two stages lasts LOBBY_SECONDS. LOBBY_SECONDS=0 skips the lobby: the map is random and every game runs at
// TICK_SECONDS. A finished game is replaced by a new lobby after REMATCH_SECONDS (0 = never).
const lobbySeconds = intFromEnv("LOBBY_SECONDS", 300, 0, 86_400)
const rematchSeconds = intFromEnv("REMATCH_SECONDS", lobbySeconds > 0 ? 600 : 0, 0, 604_800)
const adminKey = process.env.ADMIN_KEY?.trim() || undefined
const seedRaw = process.env.SEED?.trim()
const seed = seedRaw ? Number(seedRaw) : undefined

// Saves go to a Redis database over HTTPS when its URL and token are set (use this on hosts whose disk is wiped on
// restart, such as Render's free tier). Otherwise they go to files in DATA_DIR.
const remoteUrl = process.env.UPSTASH_REDIS_REST_URL?.trim()
const remoteToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
if (Boolean(remoteUrl) !== Boolean(remoteToken)) {
  console.error("Set both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN, or neither.")
  process.exit(1)
}

let server: GameServer | undefined
let stopping = false
async function stop(signal: string, save = true): Promise<void> {
  if (stopping) return
  stopping = true
  console.log(save ? `${signal} received. Saving and shutting down.` : `${signal}. Shutting down without saving.`)
  try {
    await server?.close()
  } finally {
    process.exit(0)
  }
}

let store: SaveStore
let where: string
if (remoteUrl && remoteToken) {
  store = new RemoteStore({
    url: remoteUrl,
    token: remoteToken,
    namespace: process.env.STORE_NAMESPACE || "loregen",
    minWriteIntervalMs: intFromEnv("SAVE_INTERVAL_SECONDS", 20, 1, 600) * 1000,
    // A newer instance owns the world now; saving from this one would only corrupt it.
    onFenced: () => void stop("Superseded by a newer instance", false),
  })
  where = "the remote database"
} else {
  if (process.env.RENDER) {
    console.warn(
      "No save database is configured and this looks like Render. Saves in DATA_DIR are lost on every restart unless a persistent disk is attached. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN to keep the world across restarts.",
    )
  }
  store = new Store(dataDir)
  where = dataDir
}

try {
  server = await createGameServer({
    port: intFromEnv("PORT", 3000, 0, 65535),
    host: process.env.HOST || "0.0.0.0",
    dataDir,
    store,
    publicDir: path.join(root, "public"),
    tickMs: tickSeconds * 1000,
    lobbyMs: lobbySeconds * 1000,
    rematchMs: rematchSeconds * 1000,
    maxCatchupTicks: intFromEnv("MAX_CATCHUP_TICKS", 12, 0, 10_000),
    ...(seed !== undefined && Number.isFinite(seed) ? { seed } : {}),
    ...(process.env.INVITE_CODE ? { inviteCode: process.env.INVITE_CODE } : {}),
    ...(adminKey ? { adminKey } : {}),
  })
} catch (error) {
  // Typically: the save could not be read, so starting would risk replacing the real world. Exit and let the host retry.
  console.error(`Cannot start: ${(error as Error).message}`)
  process.exit(1)
}

const pace = lobbySeconds > 0 ? `Each game opens with a ${lobbySeconds}s vote on its map, then a ${lobbySeconds}s vote on its speed` : `One tick every ${tickSeconds}s`
console.log(`LoreGen is listening on port ${server.port}. ${pace}. Saves in ${where}.`)
if (rematchSeconds > 0) console.log(`A finished game is replaced by a new lobby after ${rematchSeconds}s.`)
if (process.env.INVITE_CODE) console.log("Claiming a nation requires the invite code.")
if (adminKey) {
  console.log("Admin reset is enabled (ADMIN_KEY is set).")
  if (adminKey.length < 12) console.warn("ADMIN_KEY is short. Anyone who guesses it can erase the world; a longer key is safer.")
}

process.on("SIGTERM", () => void stop("SIGTERM"))
process.on("SIGINT", () => void stop("SIGINT"))
process.on("unhandledRejection", (reason) => console.error("Unhandled rejection:", reason))
