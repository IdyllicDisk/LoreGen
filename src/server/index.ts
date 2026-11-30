import path from "node:path"
import { fileURLToPath } from "node:url"
import { createGameServer } from "./server.js"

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
const tickSeconds = intFromEnv("TICK_SECONDS", 3600, 1, 86_400)
const seedRaw = process.env.SEED?.trim()
const seed = seedRaw ? Number(seedRaw) : undefined

if (process.env.RENDER && !process.env.DATA_DIR) {
  console.warn("DATA_DIR is not set. On Render, saves are lost on every restart unless a persistent disk is attached and DATA_DIR points at it.")
}

const server = await createGameServer({
  port: intFromEnv("PORT", 3000, 0, 65535),
  host: process.env.HOST || "0.0.0.0",
  dataDir,
  publicDir: path.join(root, "public"),
  tickMs: tickSeconds * 1000,
  maxCatchupTicks: intFromEnv("MAX_CATCHUP_TICKS", 12, 0, 10_000),
  ...(seed !== undefined && Number.isFinite(seed) ? { seed } : {}),
  ...(process.env.INVITE_CODE ? { inviteCode: process.env.INVITE_CODE } : {}),
})

console.log(`LoreGen is listening on port ${server.port}. One tick every ${tickSeconds}s. Saves in ${dataDir}.`)
if (process.env.INVITE_CODE) console.log("Claiming a nation requires the invite code.")

let stopping = false
async function stop(signal: string): Promise<void> {
  if (stopping) return
  stopping = true
  console.log(`${signal} received. Saving and shutting down.`)
  try {
    await server.close()
  } finally {
    process.exit(0)
  }
}
process.on("SIGTERM", () => void stop("SIGTERM"))
process.on("SIGINT", () => void stop("SIGINT"))
process.on("unhandledRejection", (reason) => console.error("Unhandled rejection:", reason))
