// Quick end-to-end check of the save database. Run with:  npm run check:store
// Needs UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN. It uses its own throwaway key prefix, so it never
// touches the real world, and it deletes what it wrote.
import { createWorld } from "../sim/index.js"
import { RemoteStore } from "./remote-store.js"
import type { SaveData } from "./store.js"

const url = process.env.UPSTASH_REDIS_REST_URL?.trim()
const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
if (!url || !token) {
  console.error("Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN first.")
  process.exit(1)
}

const namespace = `loregen-check-${Date.now().toString(36)}`
const options = { url, token, namespace, minWriteIntervalMs: 0, loadAttempts: 2, log: (line: string) => console.log(`  ${line}`) }
let failed = false
function step(ok: boolean, label: string): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`)
  if (!ok) failed = true
}

const world = createWorld({ seed: 1 })
world.tick = 42
const data: SaveData = { version: 1, savedAt: Date.now(), lastTickAt: Date.now(), world, players: { demo: "nation" } }
const a = new RemoteStore(options)
try {
  const started = Date.now()
  step((await a.load()) === null, "fresh prefix loads as empty (connection, token and EVAL work)")
  await a.save(data)
  await a.flush()
  step(true, `save written in ${Date.now() - started} ms`)

  const b = new RemoteStore(options)
  const back = await b.load()
  step(back?.world.tick === 42 && back.players.demo === "nation", "a second instance reads the same world back")

  await a.save({ ...data, savedAt: Date.now() }, { urgent: true })
  await new Promise((resolve) => setTimeout(resolve, 1500))
  step(a.fenced, "the first instance is fenced off once the second has loaded (so overlapping deploys cannot clobber saves)")
} catch (error) {
  console.error(`FAIL  ${(error as Error).message}`)
  failed = true
} finally {
  await a
    .command(["DEL", ...["epoch", "save", "save.prev"].map((k) => `${namespace}:${k}`), `${namespace}:snap:${new Date(data.savedAt).toISOString().slice(0, 10)}`])
    .catch(() => undefined)
}
console.log(failed ? "\nThe save database is NOT ready." : "\nThe save database is ready. The game will survive restarts.")
process.exit(failed ? 1 : 0)
