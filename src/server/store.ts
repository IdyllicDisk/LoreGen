import { createHash, randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import type { World } from "../sim/types.js"

/** A player an admin has barred from founding nations. */
export interface Ban {
  id: string
  /** The nation the player held when banned, to tell one ban from another. */
  name: string
  at: number
  /** sha256(browser id) of every browser that player was known to use. */
  browsers: string[]
}

/** One line of the admin's log: a button or map press in a visitor's browser, or an order carried out. */
export interface ClickEntry {
  at: number
  /** The player's nation, if any. */
  nation?: string
  /** True when the visitor was signed in as an admin. */
  admin?: boolean
  /** A button's label, a region, a field's name, or the order completed. Never anything typed. */
  what: string
}

export interface SaveData {
  version: 1
  savedAt: number
  /** Wall-clock time (ms) at which the last tick was due. */
  lastTickAt: number
  world: World
  /** sha256(token) -> nation id. Raw tokens are never written to disk. */
  players: Record<string, string>
  /** Nation id -> sha256(browser id) of the browsers its player has used. Absent in saves written before bans. */
  browsers?: Record<string, string[]>
  /** Banned players. Kept when the world is restarted. */
  bans?: Ban[]
  /** The newest clicks, oldest first. Kept when the world is restarted. */
  clicks?: ClickEntry[]
  /** Chat history. Absent in saves written before chat existed. */
  chat?: unknown[]
  /** Lobby, votes and game speed (see flow.ts). Absent in saves written before game modes; those are games under way. */
  flow?: unknown
}

const SNAPSHOTS_KEPT = 30

/**
 * What the game server needs from a save backend (disk or remote database).
 *
 * `save` hands over the newest state; it may return before the data is durable and may coalesce several saves into one
 * write. `flush` resolves once everything handed over so far is durable (used when shutting down).
 * Pass `urgent` for changes that must not wait for a throttled backend (a freshly claimed nation).
 */
export interface SaveStore {
  load(): Promise<SaveData | null>
  save(data: SaveData, options?: { urgent?: boolean }): Promise<void>
  flush(): Promise<void>
  /** Keeps a named copy of a world that is about to be discarded (an admin reset). Optional. */
  archive?(name: string, data: SaveData): Promise<void>
}

export function newToken(): string {
  return randomBytes(24).toString("hex")
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

export function looksLikeSave(value: unknown): value is SaveData {
  if (!value || typeof value !== "object") return false
  const v = value as Record<string, unknown>
  if (v.version !== 1) return false
  if (typeof v.lastTickAt !== "number" || !Number.isFinite(v.lastTickAt)) return false
  if (!v.players || typeof v.players !== "object" || Array.isArray(v.players)) return false
  const w = v.world as Record<string, unknown> | null | undefined
  if (!w || typeof w !== "object") return false
  return (
    typeof w.seed === "number" &&
    typeof w.tick === "number" &&
    typeof w.nextId === "number" &&
    Array.isArray(w.regions) &&
    Array.isArray(w.nations) &&
    Array.isArray(w.orders) &&
    Array.isArray(w.conflicts) &&
    Array.isArray(w.log)
  )
}

type ReadResult = { kind: "ok"; data: SaveData } | { kind: "missing" } | { kind: "bad"; reason: string }

/**
 * Durable save file for a long-running world.
 *
 * - Writes go to a temp file and are renamed into place, so a crash never leaves a half-written save.
 * - The previous save is kept as `world.json.bak`.
 * - One snapshot per UTC day is kept in `snapshots/` (the newest 30).
 * - A corrupt save is never silently replaced by a fresh world: load() throws instead.
 */
export class Store implements SaveStore {
  readonly file: string
  private readonly backup: string
  private readonly snapshotDir: string
  private chain: Promise<void> = Promise.resolve()

  constructor(readonly dir: string) {
    this.file = path.join(dir, "world.json")
    this.backup = `${this.file}.bak`
    this.snapshotDir = path.join(dir, "snapshots")
  }

  async load(): Promise<SaveData | null> {
    const primary = await this.read(this.file)
    if (primary.kind === "ok") return primary.data
    const fallback = await this.read(this.backup)
    if (fallback.kind === "ok") return fallback.data
    if (primary.kind === "missing" && fallback.kind === "missing") return null
    const reason = primary.kind === "bad" ? primary.reason : "missing"
    throw new Error(
      `Save file ${this.file} is unreadable (${reason}) and no valid backup exists. Refusing to start a new world over it.`,
    )
  }

  save(data: SaveData): Promise<void> {
    // Serialise now so later mutations cannot leak into this save.
    const text = JSON.stringify(data)
    const run = this.chain.catch(() => undefined).then(() => this.write(text, data.savedAt))
    this.chain = run
    return run
  }

  async archive(name: string, data: SaveData): Promise<void> {
    const dir = path.join(this.dir, "archive")
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, `world-${name.replace(/[^A-Za-z0-9_-]/g, "_")}.json`), JSON.stringify(data), "utf8")
  }

  /** Resolves when every save accepted so far has been written. */
  async flush(): Promise<void> {
    await this.chain.catch(() => undefined)
  }

  private async read(file: string): Promise<ReadResult> {
    let text: string
    try {
      text = await readFile(file, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" }
      return { kind: "bad", reason: (error as Error).message }
    }
    try {
      const parsed: unknown = JSON.parse(text)
      if (!looksLikeSave(parsed)) return { kind: "bad", reason: "unexpected structure" }
      return { kind: "ok", data: parsed }
    } catch (error) {
      return { kind: "bad", reason: (error as Error).message }
    }
  }

  private async write(text: string, savedAt: number): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const tmp = `${this.file}.tmp`
    await writeFile(tmp, text, "utf8")
    try {
      await copyFile(this.file, this.backup)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    await rename(tmp, this.file)
    await this.snapshot(savedAt).catch(() => undefined)
  }

  private async snapshot(savedAt: number): Promise<void> {
    const day = new Date(savedAt).toISOString().slice(0, 10)
    await mkdir(this.snapshotDir, { recursive: true })
    try {
      await copyFile(this.file, path.join(this.snapshotDir, `world-${day}.json`), constants.COPYFILE_EXCL)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      return
    }
    const names = (await readdir(this.snapshotDir)).filter((name) => /^world-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort()
    for (const name of names.slice(0, Math.max(0, names.length - SNAPSHOTS_KEPT))) {
      await rm(path.join(this.snapshotDir, name), { force: true })
    }
  }
}
