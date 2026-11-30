import { gunzipSync, gzipSync } from "node:zlib"
import { looksLikeSave } from "./store.js"
import type { SaveData, SaveStore } from "./store.js"

/**
 * Save backend that keeps the world in a Redis database reached over HTTPS (the REST format used by Upstash Redis),
 * so a restarted or replaced web instance resumes from the last save instead of from whatever its own disk holds.
 *
 * Properties the game relies on:
 * - One command per write. Redis runs each script atomically, so a save is never half-applied.
 * - Writes are coalesced and throttled (`minWriteIntervalMs`): a free plan has a monthly command budget.
 *   Only the newest state is ever sent; `flush()` (shutdown) and `urgent` saves skip the wait.
 * - A failed write is retried with growing delays and never crashes or stalls the game.
 * - Boot never starts a fresh world unless the database answered and holds no save. If it cannot be reached
 *   or its answer is unusable, `load()` throws, the process exits, and the host restarts it.
 * - Fencing: every boot takes a higher epoch number. A save from an older instance that is still running
 *   (for example during a deploy) is rejected, so it can never overwrite what the newer instance saved.
 * - The previous save is kept as a backup, and one snapshot per UTC day is kept for 30 days.
 */

export interface RemoteStoreOptions {
  /** REST endpoint, e.g. https://example-12345.upstash.io */
  url: string
  token: string
  /** Prefix for every key, so several worlds can share one database. */
  namespace?: string
  /** Minimum gap between two writes. Default 20 s. */
  minWriteIntervalMs?: number
  /** Called once when a newer instance has taken over; this instance must stop playing the world. */
  onFenced?: () => void
  log?: (line: string) => void
  /** Attempts to read the save at boot before giving up. Default 8. */
  loadAttempts?: number
  /** First delay between boot attempts (doubles, capped at 10 s). Default 1000 ms. */
  loadBackoffMs?: number
  requestTimeoutMs?: number
  fetch?: typeof fetch
}

export const SNAPSHOT_TTL_SECONDS = 30 * 24 * 60 * 60
export const ARCHIVE_TTL_SECONDS = 90 * 24 * 60 * 60

/** Takes the next epoch and returns [epoch, current save, previous save]. Missing keys come back as null. */
export const LOAD_SCRIPT = `local epoch = redis.call('INCR', KEYS[1])
return { epoch, redis.call('GET', KEYS[2]), redis.call('GET', KEYS[3]) }`

/** Writes only if this instance still holds the newest epoch. Returns 1 when written, 0 when fenced off. */
export const SAVE_SCRIPT = `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
local old = redis.call('GET', KEYS[2])
if old then redis.call('SET', KEYS[3], old) end
redis.call('SET', KEYS[2], ARGV[2])
redis.call('SET', KEYS[4], ARGV[2], 'NX', 'EX', ARGV[3])
return 1`

const VALUE_PREFIX = "gz1:"

/** Save -> compact text. The world compresses about ten to one, which keeps bandwidth far below free-plan limits. */
export function encodeSave(data: SaveData): string {
  return VALUE_PREFIX + gzipSync(JSON.stringify(data)).toString("base64")
}

export function decodeSave(text: string): SaveData {
  if (!text.startsWith(VALUE_PREFIX)) throw new Error("unknown format")
  const parsed: unknown = JSON.parse(gunzipSync(Buffer.from(text.slice(VALUE_PREFIX.length), "base64")).toString("utf8"))
  if (!looksLikeSave(parsed)) throw new Error("unexpected structure")
  return parsed
}

/** An error that retrying will not fix (wrong token, wrong URL, rejected command). */
export class RemoteConfigError extends Error {}

type Arg = string | number

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class RemoteStore implements SaveStore {
  private readonly url: string
  private readonly token: string
  private readonly ns: string
  private readonly minWriteIntervalMs: number
  private readonly loadAttempts: number
  private readonly loadBackoffMs: number
  private readonly requestTimeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly log: (line: string) => void
  private readonly onFenced: (() => void) | undefined

  private epoch: number | null = null
  private pending: { value: string; day: string; urgent: boolean } | null = null
  private writing: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextWriteAt = 0
  private failures = 0
  private _fenced = false

  constructor(options: RemoteStoreOptions) {
    this.url = options.url.trim().replace(/\/+$/, "")
    this.token = options.token.trim()
    this.ns = (options.namespace ?? "loregen").trim() || "loregen"
    this.minWriteIntervalMs = Math.max(0, options.minWriteIntervalMs ?? 20_000)
    this.loadAttempts = Math.max(1, options.loadAttempts ?? 8)
    this.loadBackoffMs = Math.max(0, options.loadBackoffMs ?? 1000)
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000
    this.fetchImpl = options.fetch ?? fetch
    this.log = options.log ?? ((line) => console.log(line))
    this.onFenced = options.onFenced
  }

  /** True once a newer instance has taken over. A fenced store accepts saves and discards them. */
  get fenced(): boolean {
    return this._fenced
  }

  private key(name: string): string {
    return `${this.ns}:${name}`
  }

  /** Sends one Redis command. Network trouble, timeouts, 429 and 5xx throw plain errors (retryable). */
  async command(args: Arg[]): Promise<unknown> {
    let response: Response
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      })
    } catch (error) {
      throw new Error(`cannot reach the save database (${describe(error)})`)
    }
    let body: { result?: unknown; error?: string } | null = null
    try {
      body = (await response.json()) as { result?: unknown; error?: string }
    } catch {
      body = null
    }
    if (response.ok && body && "result" in body) return body.result
    const detail = body?.error ?? `HTTP ${response.status}`
    if (response.status === 401 || response.status === 403) {
      throw new RemoteConfigError(`the save database rejected the token (${detail}). Check UPSTASH_REDIS_REST_TOKEN.`)
    }
    if (response.status === 404) {
      throw new RemoteConfigError(`the save database URL was not found (${detail}). Check UPSTASH_REDIS_REST_URL.`)
    }
    if (response.status === 429 || response.status >= 500) throw new Error(`the save database is busy or down (${detail})`)
    // Any other 4xx means this command is wrong or refused (script error, quota exceeded, ...).
    throw new Error(`the save database refused the command (${detail})`)
  }

  async load(): Promise<SaveData | null> {
    let reply: unknown
    let delay = this.loadBackoffMs
    for (let attempt = 1; ; attempt++) {
      try {
        // Taking the epoch first fences off any older instance before we read what it last saved.
        reply = await this.command(["EVAL", LOAD_SCRIPT, 3, this.key("epoch"), this.key("save"), this.key("save.prev")])
        break
      } catch (error) {
        if (error instanceof RemoteConfigError || attempt >= this.loadAttempts) {
          throw new Error(
            `${describe(error).replace(/\.$/, "")}. Refusing to start a new world, because the real save may still exist there. Fix the connection and restart.`,
          )
        }
        this.log(`Save database not ready (${describe(error)}). Attempt ${attempt}/${this.loadAttempts}, retrying in ${delay} ms.`)
        await sleep(delay)
        delay = Math.min(delay * 2, 10_000)
      }
    }
    if (!Array.isArray(reply) || typeof reply[0] !== "number") {
      throw new Error("The save database gave an unexpected answer to the load script. Refusing to start a new world.")
    }
    this.epoch = reply[0]
    const current = typeof reply[1] === "string" ? reply[1] : null
    const previous = typeof reply[2] === "string" ? reply[2] : null
    if (current === null && previous === null) return null

    const reasons: string[] = []
    for (const [label, text] of [["current", current], ["previous", previous]] as const) {
      if (text === null) continue
      try {
        const data = decodeSave(text)
        if (label === "previous") this.log("The current save was unreadable; resumed from the previous save instead.")
        return data
      } catch (error) {
        reasons.push(`${label}: ${describe(error)}`)
      }
    }
    throw new Error(`The saved world in the database is unreadable (${reasons.join("; ")}). Refusing to start a new world over it.`)
  }

  save(data: SaveData, options: { urgent?: boolean } = {}): Promise<void> {
    if (this._fenced) return Promise.resolve()
    if (this.epoch === null) return Promise.reject(new Error("RemoteStore.save() called before load()."))
    // Serialise now, so later changes to the live world cannot leak into this save.
    const urgent = (options.urgent ?? false) || (this.pending?.urgent ?? false)
    this.pending = { value: encodeSave(data), day: new Date(data.savedAt).toISOString().slice(0, 10), urgent }
    // An urgent save must not sit behind a timer that is waiting out the throttle.
    if (urgent && this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pump()
    return Promise.resolve()
  }

  /** Keeps a copy of a world that is about to be discarded, for 90 days. */
  async archive(name: string, data: SaveData): Promise<void> {
    const safe = name.replace(/[^A-Za-z0-9_-]/g, "_")
    await this.command(["SET", this.key(`archive:${safe}`), encodeSave(data), "EX", String(ARCHIVE_TTL_SECONDS)])
  }

  /** Waits until the newest save is in the database. Throws if that takes longer than `timeoutMs`. */
  async flush(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    while (!this._fenced && (this.pending !== null || this.writing !== null)) {
      if (Date.now() > deadline) throw new Error("Timed out writing the final save to the database.")
      if (this.writing) {
        await this.writing
        continue
      }
      this.startWrite()
      await this.writing
      if (this.pending !== null) await sleep(Math.min(250, Math.max(0, deadline - Date.now())))
    }
  }

  private pump(): void {
    if (this.timer || this.writing || !this.pending || this._fenced) return
    const wait = this.pending.urgent ? 0 : Math.max(0, this.nextWriteAt - Date.now())
    this.timer = setTimeout(() => {
      this.timer = null
      this.startWrite()
    }, wait)
    this.timer.unref()
  }

  private startWrite(): void {
    if (this.writing || !this.pending || this._fenced || this.epoch === null) return
    const item = this.pending
    this.pending = null
    const epoch = this.epoch
    this.writing = (async () => {
      try {
        const reply = await this.command([
          "EVAL",
          SAVE_SCRIPT,
          4,
          this.key("epoch"),
          this.key("save"),
          this.key("save.prev"),
          this.key("snap:" + item.day),
          String(epoch),
          item.value,
          String(SNAPSHOT_TTL_SECONDS),
        ])
        if (reply === 0) {
          this._fenced = true
          this.pending = null
          this.log("A newer instance has taken over the world. This instance will stop saving and shut down.")
          this.onFenced?.()
          return
        }
        if (this.failures > 0) this.log(`Save database is back after ${this.failures} failed attempt(s); saving again.`)
        this.failures = 0
        this.nextWriteAt = Date.now() + this.minWriteIntervalMs
      } catch (error) {
        this.failures++
        // Keep the failed state unless something newer arrived while we were writing.
        if (!this.pending) this.pending = { ...item, urgent: false }
        const backoff = Math.min(60_000, 1000 * 2 ** Math.min(this.failures - 1, 6))
        this.nextWriteAt = Date.now() + Math.max(backoff, this.minWriteIntervalMs)
        if (this.failures === 1 || this.failures % 10 === 0) {
          this.log(`Save to the database failed (${describe(error)}). Failure ${this.failures}; will keep retrying. The game continues from memory.`)
        }
      } finally {
        this.writing = null
        this.pump()
      }
    })()
  }
}
