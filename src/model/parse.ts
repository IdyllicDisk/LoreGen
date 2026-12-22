import { TRADE_NO_TROOPS } from "../sim/formulas.js"
import type { OrderDraft, Resource, World } from "../sim/types.js"

export type ParseResult = { ok: true; draft: OrderDraft } | { ok: false; message: string }

export const COMMAND_HELP: readonly string[] = [
  "develop <farm|timber|ore|stone> at <region> with <n> workers",
  "mine <timber|ore|stone> at <region> with <n> workers",
  "enlist <n> workers at <region>",
  "quell <n> soldiers at <region>  (sends soldiers against its bandits and riots)",
  "quell boat <n> with <n> soldiers",
  "settle <n> workers at <region>",
  "train <region> with <n> ore and <n> workers",
  "expand <region> with <n> timber and <n> workers",
  "bolster <region> with <n> stone and <n> workers",
  "move <n> <workers|soldiers|food|timber|ore|stone> from <region> to <region>",
  "move hero [from <region>] to <region>",
  "move <n> soldiers and hero [from <region>] to <region>",
  "attack <region> [from <region>] with <n> soldiers",
  "attack <region> [from <region>] with hero",
  "attack <region> [from <region>] with <n> soldiers and hero",
  "trade <n> wealth for <workers|food|timber|ore|stone> [at <region>]  (10 wealth buys 1)",
  "declare war on <nation>",
  "declare peace with <nation>",
  "declare alliance with <nation> for <n> ticks",
  "declare surrender to <nation>  (they become your victor: you keep your land, but become their vassal)",
  "assemble boat at <coast region> with <n> workers, <n> soldiers, <n> farmers, <n> food, <n> timber, <n> ore, <n> stone, hero  (leave out what you do not send; where your boat already lies, this loads it)",
  "fish boat <n> with <n> workers",
  "sail boat <n> to <region>",
  "land boat <n>",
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

  const boatOrder = parseBoatCommand(input, world)
  if (boatOrder) return boatOrder

  const heroOrder = parseHeroCommand(input, world)
  if (heroOrder) return heroOrder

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

  // "declare war on <nation>", "declare peace with <nation>", "declare surrender to <nation>", "declare alliance with
  // <nation> for 100 ticks". An alliance's length is required; whether it is a sensible number is checked by the simulation.
  m = /^declare (war|peace|alliance|surrender)(?: (?:on|with|against|to))? (.+?)(?: for (\d{1,9}(?:\.\d+)?)(?: ticks?)?)?$/i.exec(input)
  if (m) {
    const stance = m[1]!.toLowerCase() as "war" | "peace" | "alliance" | "surrender"
    const other = nationRef(world, m[2]!)
    if (!other.ok) return other
    const towards = stance === "war" ? "on" : stance === "surrender" ? "to" : "with"
    if (other.id === nationId) return fail(`You cannot declare ${stance} ${towards} yourself.`)
    if (stance !== "alliance") {
      if (m[3] !== undefined) return fail(`Only an alliance has a length. Write: declare ${stance} ${towards} <nation>.`)
      return { ok: true, draft: { type: "declare", stance, targetRegionId: -1, allyNationId: other.id } }
    }
    if (m[3] === undefined) return fail("Say how long the alliance lasts, e.g. declare alliance with <nation> for 100 ticks.")
    return { ok: true, draft: { type: "declare", stance, targetRegionId: -1, allyNationId: other.id, ticks: Number(m[3]) } }
  }
  if (/^declare\b/i.test(input)) return fail("Declare war, peace, alliance or surrender, e.g. declare war on <nation>, declare peace with <nation>, declare surrender to <nation> or declare alliance with <nation> for 100 ticks.")
  if (/^(?:ally|alliance)\b/i.test(input)) return fail("Alliances are declared now: declare alliance with <nation> for 100 ticks.")

  // "trade 100 wealth for ore at <region>"; the region is optional. The amount is checked by the simulation.
  m = /^trade (-?\d{1,9}(?:\.\d+)?)(?: wealth)? for (workers?|soldiers?|farmers?|food|timber|ore|stone)(?: (?:at|in|to) (.+))?$/i.exec(input)
  if (m) {
    const word = m[2]!.toLowerCase()
    if (word.startsWith("soldier") || word.startsWith("farmer")) return fail(TRADE_NO_TROOPS)
    const unit = word.startsWith("worker") ? "workers" : (word as Resource)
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

  m = /^quell(?: with)? boat (\d{1,6}) with (\d{1,6})(?: soldiers?)?$/i.exec(input)
  if (m) return { ok: true, draft: { type: "quell", targetRegionId: -1, boatId: Number(m[1]), soldiers: Number(m[2]) } }
  m = /^quell (\d{1,6})(?: soldiers?)? (?:at|in|from) (.+)$/i.exec(input)
  if (m) {
    const region = regionRef(world, m[2]!)
    if (!region.ok) return region
    return { ok: true, draft: { type: "quell", targetRegionId: region.id, soldiers: Number(m[1]) } }
  }
  if (/^quell\b/i.test(input)) return fail("Say how many soldiers and where, e.g. quell 5 soldiers at <region>, or quell boat 3 with 2 soldiers.")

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

/**
 * A move or attack the hero goes on, alone or with soldiers. There is only one hero, so where it sets out from can be left
 * out. Returns null when the text is not one of these.
 */
function parseHeroCommand(input: string, world: World): ParseResult | null {
  // "hero", "10 soldiers and hero" or "hero and 10 soldiers".
  const group = "(?:(?:(?:my|your|the) )?hero(?: and (\\d{1,6})(?: ([a-z]+))?)?|(\\d{1,6})(?: ([a-z]+))? and (?:(?:my|your|the) )?hero)"
  const company = (count: string | undefined, word: string | undefined): { ok: true; soldiers?: number } | { ok: false; message: string } => {
    if (count === undefined) return { ok: true }
    if (word && !/^soldiers?$/i.test(word)) return fail("A hero travels alone or with soldiers.")
    return { ok: true, soldiers: Number(count) }
  }
  const finish = (draft: OrderDraft, target: string, from: string | undefined, soldiers: number | undefined): ParseResult => {
    const to = regionRef(world, target)
    if (!to.ok) return to
    draft.targetRegionId = to.id
    if (from) {
      const origin = regionRef(world, from)
      if (!origin.ok) return origin
      draft.fromRegionId = origin.id
    }
    if (soldiers !== undefined) {
      draft.soldiers = soldiers
      if (draft.type === "move") draft.unit = "soldiers"
    }
    return { ok: true, draft }
  }

  let m = new RegExp(`^move ${group}(?: from (.+?))? to (.+)$`, "i").exec(input)
  if (m) {
    const party = company(m[1] ?? m[3], m[2] ?? m[4])
    return party.ok ? finish({ type: "move", targetRegionId: -1, hero: true }, m[6]!, m[5], party.soldiers) : party
  }
  m = new RegExp(`^attack (.+?)(?: from (.+?))? with ${group}$`, "i").exec(input)
  if (m) {
    const party = company(m[3] ?? m[5], m[4] ?? m[6])
    return party.ok ? finish({ type: "attack", targetRegionId: -1, hero: true }, m[1]!, m[2], party.soldiers) : party
  }
  if (/^move (?:.* )?hero\b/i.test(input)) return fail("Say where your hero goes, e.g. move hero to <region>, or move 10 soldiers and hero to <region>.")
  return null
}

/** The four boat orders. Returns null when the text is not one of them. */
function parseBoatCommand(input: string, world: World): ParseResult | null {
  let m = /^assemble (?:a )?boat(?: (?:at|in|on))? (.+?)(?: with (.+))?$/i.exec(input)
  if (m) {
    const region = regionRef(world, m[1]!)
    if (!region.ok) return region
    const draft: OrderDraft = { type: "assemble", targetRegionId: region.id }
    const cargo: NonNullable<OrderDraft["cargo"]> = {}
    const seen = new Set<string>()
    const rest = (m[2] ?? "").trim()
    if (rest) {
      for (const part of rest.split(/\s*(?:,|\band\b)\s*/i).filter(Boolean)) {
        if (/^(?:my |your |the )?hero$/i.test(part.trim())) {
          draft.hero = true
          continue
        }
        const item = /^(\d{1,6}) (workers?|soldiers?|farmers?|food|timber|ore|stone)$/i.exec(part.trim())
        if (!item) return fail(`I did not understand "${part.trim()}". Name counts of workers, soldiers, farmers, food, timber, ore or stone, or hero, e.g. 5 workers, 2 soldiers and 10 food.`)
        const word = item[2]!.toLowerCase()
        const key = word.startsWith("worker") ? "workers" : word.startsWith("soldier") ? "soldiers" : word.startsWith("farmer") ? "farmers" : word
        if (seen.has(key)) return fail(`You named ${key} twice.`)
        seen.add(key)
        const n = Number(item[1])
        if (key === "workers" || key === "soldiers" || key === "farmers") draft[key] = n
        else cargo[key as "food" | "timber" | "ore" | "stone"] = n
      }
    }
    draft.cargo = cargo
    return { ok: true, draft }
  }
  if (/^assemble\b/i.test(input)) return fail("Say where, e.g. assemble boat at <coast region> with 5 workers, 2 soldiers and 10 food.")

  m = /^fish(?: with)? boat (\d{1,6}) with (\d{1,6})(?: workers?)?$/i.exec(input)
  if (m) return { ok: true, draft: { type: "fish", targetRegionId: -1, boatId: Number(m[1]), workers: Number(m[2]) } }
  if (/^fish\b/i.test(input)) return fail("Say which boat and how many workers, e.g. fish boat 3 with 5 workers.")

  m = /^sail boat (\d{1,6}) (?:to|towards?) (.+)$/i.exec(input)
  if (m) {
    const region = regionRef(world, m[2]!)
    if (!region.ok) return region
    return { ok: true, draft: { type: "sail", targetRegionId: region.id, boatId: Number(m[1]) } }
  }
  if (/^sail\b/i.test(input)) return fail("Say which boat and where, e.g. sail boat 3 to <region>.")

  m = /^land boat (\d{1,6})$/i.exec(input)
  if (m) return { ok: true, draft: { type: "land", targetRegionId: -1, boatId: Number(m[1]) } }
  if (/^land\b/i.test(input)) return fail("Say which boat, e.g. land boat 3.")
  return null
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
