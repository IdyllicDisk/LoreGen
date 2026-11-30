import type { OrderDraft, World } from "../sim/types.js"

export type ParseResult = { ok: true; draft: OrderDraft } | { ok: false; message: string }

export const COMMAND_HELP: readonly string[] = [
  "develop <farm|timber|ore|stone> at <region> with <n> workers",
  "move <n> <workers|soldiers> from <region> to <region>",
  "attack <region> [from <region>] with <n> soldiers",
  "ally <nation>",
]

const MAX_LENGTH = 200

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

  m = /^move (\d{1,6}) (workers?|soldiers?) from (.+?) to (.+)$/i.exec(input)
  if (m) {
    const from = regionRef(world, m[3]!)
    if (!from.ok) return from
    const to = regionRef(world, m[4]!)
    if (!to.ok) return to
    const unit = m[2]!.toLowerCase().startsWith("w") ? "workers" : "soldiers"
    const draft: OrderDraft = { type: "move", targetRegionId: to.id, fromRegionId: from.id, unit }
    if (unit === "workers") draft.workers = Number(m[1])
    else draft.soldiers = Number(m[1])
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

  m = /^(?:ally|alliance)(?: with)? (.+)$/i.exec(input)
  if (m) {
    const other = nationRef(world, m[1]!)
    if (!other.ok) return other
    if (other.id === nationId) return fail("You cannot ally with yourself.")
    return { ok: true, draft: { type: "alliance", targetRegionId: -1, allyNationId: other.id } }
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
