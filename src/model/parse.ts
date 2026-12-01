import type { OrderDraft, Resource, World } from "../sim/types.js"

export type ParseResult = { ok: true; draft: OrderDraft } | { ok: false; message: string }

export const COMMAND_HELP: readonly string[] = [
  "develop <farm|timber|ore|stone> at <region> with <n> workers",
  "mine <timber|ore|stone> at <region> with <n> workers",
  "enlist <n> workers at <region>",
  "settle <n> workers at <region>",
  "train <region> with <n> ore and <n> workers",
  "expand <region> with <n> timber and <n> workers",
  "bolster <region> with <n> stone and <n> workers",
  "move <n> <workers|soldiers|food|timber|ore|stone> from <region> to <region>",
  "attack <region> [from <region>] with <n> soldiers",
  "trade <n> wealth for <workers|soldiers|food|timber|ore|stone> [at <region>]  (10 wealth buys 1)",
  "ally <nation> for <n> ticks",
]

const MAX_LENGTH = 200

/** The one material each improvement spends. */
const IMPROVE_MATERIAL = { train: "ore", expand: "timber", bolster: "stone" } as const

/**
 * Turns a typed command into an order draft. Regions may be given by name or number
 * ("Redridge", "5", "region 5"); nations by name or id. The simulation still performs
 * every rule check when the draft is accepted.
 */
export function parseCommand(text: string, world: World, nationId: string): ParseResult {
  if (typeof text !== "string") return fail("Type a command.")
  const input = text.trim().replace(/\s+/g, " ")
  if (!input) return fail("Type a command.")
  if (input.length > MAX_LENGTH) return fail("That command is too long.")

  let m = /^develop (farm|timber|ore|stone)(?: (?:at|in))? (.+?) with (\d{1,6})(?: workers?)?$/i.exec(input)
  if (m) {
    const region = regionRef(world, m[2]!)
    if (!region.ok) return region
    return {
      ok: true,
      draft: { type: "develop", targetRegionId: region.id, workers: Number(m[3]), focus: m[1]!.toLowerCase() as "farm" | "timber" | "ore" | "stone" },
    }
  }

  m = /^move (\d{1,6}) (workers?|soldiers?|food|timber|ore|stone) from (.+?) to (.+)$/i.exec(input)
  if (m) {
    const from = regionRef(world, m[3]!)
    if (!from.ok) return from
    const to = regionRef(world, m[4]!)
    if (!to.ok) return to
    const word = m[2]!.toLowerCase()
    const unit = word.startsWith("worker") ? "workers" : word.startsWith("soldier") ? "soldiers" : (word as Resource)
    const draft: OrderDraft = { type: "move", targetRegionId: to.id, fromRegionId: from.id, unit }
    if (unit === "workers") draft.workers = Number(m[1])
    else if (unit === "soldiers") draft.soldiers = Number(m[1])
    else draft.amount = Number(m[1])
    return { ok: true, draft }
  }

  m = /^attack (.+?)(?: from (.+?))? with (\d{1,6})(?: soldiers?)?$/i.exec(input)
  if (m) {
    const target = regionRef(world, m[1]!)
    if (!target.ok) return target
    const draft: OrderDraft = { type: "attack", targetRegionId: target.id, soldiers: Number(m[3]) }
    if (m[2]) {
      const from = regionRef(world, m[2])
      if (!from.ok) return from
      draft.fromRegionId = from.id
    }
    return { ok: true, draft }
  }

  // "ally <nation> for 100 ticks"; the length is required. Whether it is a sensible number is checked by the simulation.
  m = /^(?:ally|alliance)(?: with)? (.+?)(?: for (\d{1,9}(?:\.\d+)?)(?: ticks?)?)?$/i.exec(input)
  if (m) {
    const other = nationRef(world, m[1]!)
    if (!other.ok) return other
    if (other.id === nationId) return fail("You cannot ally with yourself.")
    if (m[2] === undefined) return fail("Say how long the alliance lasts, e.g. ally <nation> for 100 ticks.")
    return { ok: true, draft: { type: "alliance", targetRegionId: -1, allyNationId: other.id, ticks: Number(m[2]) } }
  }

  // "trade 100 wealth for ore at <region>"; the region is optional. The amount is checked by the simulation.
  m = /^trade (-?\d{1,9}(?:\.\d+)?)(?: wealth)? for (workers?|soldiers?|food|timber|ore|stone)(?: (?:at|in|to) (.+))?$/i.exec(input)
  if (m) {
    const word = m[2]!.toLowerCase()
    const unit = word.startsWith("worker") ? "workers" : word.startsWith("soldier") ? "soldiers" : (word as Resource)
    const draft: OrderDraft = { type: "trade", targetRegionId: -1, wealth: Number(m[1]), unit }
    if (m[3]) {
      const region = regionRef(world, m[3])
      if (!region.ok) return region
      draft.targetRegionId = region.id
    }
    return { ok: true, draft }
  }
  if (/^trade\b/i.test(input)) {
    return fail("Say how much wealth and what to buy, e.g. trade 100 wealth for ore at <region>. 10 wealth buys 1.")
  }

  m = /^enlist (\d{1,6})(?: workers?)? (?:at|in|from) (.+)$/i.exec(input)
  if (m) {
    const region = regionRef(world, m[2]!)
    if (!region.ok) return region
    return { ok: true, draft: { type: "enlist", targetRegionId: region.id, workers: Number(m[1]) } }
  }

  m = /^settle (\d{1,6})(?: workers?)?(?: as farmers)? (?:at|in|from) (.+)$/i.exec(input)
  if (m) {
    const region = regionRef(world, m[2]!)
    if (!region.ok) return region
    return { ok: true, draft: { type: "settle", targetRegionId: region.id, workers: Number(m[1]) } }
  }

  m = /^mine (timber|ore|stone) (?:at|in) (.+?) with (\d{1,6})(?: workers?)?$/i.exec(input)
  if (m) {
    const region = regionRef(world, m[2]!)
    if (!region.ok) return region
    return {
      ok: true,
      draft: { type: "mine", targetRegionId: region.id, workers: Number(m[3]), focus: m[1]!.toLowerCase() as "timber" | "ore" | "stone" },
    }
  }

  // "train <region> with 20 ore and 5 workers", or the same with workers first.
  let improve: { verb: string; place: string; amount: string; material: string; workers: string } | null = null
  m = /^(train|expand|bolster)(?: (?:at|in))? (.+?) with (\d{1,6}) (ore|timber|stone) and (\d{1,6})(?: workers?)?$/i.exec(input)
  if (m) improve = { verb: m[1]!, place: m[2]!, amount: m[3]!, material: m[4]!, workers: m[5]! }
  m = improve ? null : /^(train|expand|bolster)(?: (?:at|in))? (.+?) with (\d{1,6}) workers? and (\d{1,6}) (ore|timber|stone)$/i.exec(input)
  if (m) improve = { verb: m[1]!, place: m[2]!, workers: m[3]!, amount: m[4]!, material: m[5]! }
  if (improve) {
    const verb = improve.verb.toLowerCase() as keyof typeof IMPROVE_MATERIAL
    const needed = IMPROVE_MATERIAL[verb]
    if (improve.material.toLowerCase() !== needed) {
      return fail(`${verb.charAt(0).toUpperCase()}${verb.slice(1)} uses ${needed}, not ${improve.material.toLowerCase()}.`)
    }
    const region = regionRef(world, improve.place)
    if (!region.ok) return region
    return { ok: true, draft: { type: verb, targetRegionId: region.id, amount: Number(improve.amount), workers: Number(improve.workers) } }
  }

  if (/^(train|expand|bolster)\b/i.test(input)) {
    return fail("Say how much material and how many workers, e.g. train <region> with 20 ore and 5 workers.")
  }
  return fail(`I did not understand that. Try: ${COMMAND_HELP.join(" | ")}`)
}

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message }
}

function regionRef(world: World, ref: string): { ok: true; id: number } | { ok: false; message: string } {
  const text = ref.trim().replace(/^region\s+/i, "")
  if (/^\d+$/.test(text)) {
    const id = Number(text)
    return world.regions.some((region) => region.id === id) ? { ok: true, id } : fail(`There is no region ${id}.`)
  }
  const found = world.regions.find((region) => region.name.toLowerCase() === text.toLowerCase())
  return found ? { ok: true, id: found.id } : fail(`I do not know a region called "${text}".`)
}

function nationRef(world: World, ref: string): { ok: true; id: string } | { ok: false; message: string } {
  const text = ref.trim().toLowerCase()
  const found = world.nations.find((nation) => nation.id === text || nation.name.toLowerCase() === text)
  return found ? { ok: true, id: found.id } : fail(`I do not know a nation called "${ref.trim()}".`)
}
