// What a hero can learn. A hero gains abilities through dealings with other players' nations: each such nation holds a
// fixed pair of abilities for it, and every declaration the hero's nation makes to that nation, or proposal of theirs it
// accepts, lets it take one of the pair. The pairs a hero is offered never overlap, but two heroes may learn the same.

import { HERO_START_POWER, POP_MAX_CAP, movementStep, populationOf } from "./formulas.js"
import { findRegion, nationById, pushLog } from "./map.js"
import { atWar, reservedHeadcount } from "./orders.js"
import { clamp, hashRandom } from "./rng.js"
import { RESOURCE_KINDS } from "./types.js"
import type { AbilityId, Hero, Nation, Region, World } from "./types.js"

/** The most abilities one hero can have. */
export const HERO_MAX_ABILITIES = 10
/** Siege weapons: defense knocked off a region the hero attacks, for good. */
export const SIEGE_WEAPONS_DEFENSE = 20
/** Armored: defense the hero's region gains in battle while the hero stands in it. */
export const ARMORED_DEFENSE = 20
/** Duelist: power an enemy hero loses in a battle against this one. */
export const DUELIST_POWER = 2
/** Merchant: the fewest and most units of a resource found in a new region. */
export const MERCHANT_MIN = 3
export const MERCHANT_MAX = 8
/** Folk hero: morale the hero's region gains each tick. */
export const FOLK_HERO_MORALE = 1
/** Medic: health the hero's region gains each tick. */
export const MEDIC_HEALTH = 2
/** Siege tactics: health each neighbouring region of an enemy loses each tick. */
export const SIEGE_TACTICS_HEALTH = 2
/** Industrial technology: farmability (0 to 1) the hero's region gains each tick. */
export const INDUSTRIAL_FARMABILITY = 0.02
/** Infiltrator and Military intelligence: how many land paths away they reach. */
export const HERO_REACH = 2
/** The most of a resource, training, health, morale or defense that Wizard can leave in a region. */
const WIZARD_MAX = 100

export interface AbilitySpec {
  name: string
  /** Power the ability adds for as long as the hero has it. */
  power: number
  /** What it does, in the words the player is shown. */
  text: string
}

export const ABILITIES: Record<AbilityId, AbilitySpec> = {
  "siege-weapons": { name: "Siege weapons", power: 0, text: "Every region your hero attacks loses 20 defense for good, before the battle." },
  powerful: { name: "Powerful", power: 2, text: "+2 power." },
  armored: { name: "Armored", power: 1, text: "+1 power. The region your hero stands in defends as if it had 20 more defense, up to 100." },
  knight: { name: "Knight", power: 1, text: "+1 power. A region your hero captures takes on the morale of the region it set out from, instead of 15 less." },
  duelist: { name: "Duelist", power: 1, text: "+1 power. In any battle against another hero, that hero fights with 2 less power." },
  wizard: { name: "Wizard", power: 0, text: "The first time your hero enters a region of yours, one of its figures, from workers to health to ore, is rolled anew. It can come out better or worse, but never above the population max." },
  merchant: { name: "Merchant", power: 0, text: "The first time your hero enters a region of yours, it finds 3 to 8 food, timber, ore or stone there." },
  scout: { name: "Scout", power: 0, text: "Move orders your hero is on go at your hero's pace, whoever is with it, and take half the time (at least 1 tick). Attacks are not faster." },
  "folk-hero": { name: "Folk hero", power: 0, text: "The region your hero stands in gains 1 morale each tick, up to 100." },
  infiltrator: { name: "Infiltrator", power: 0, text: "Attacking alone, your hero can reach any region up to 2 land paths away, whoever owns the land between. Soldiers cannot follow it there." },
  cavalry: { name: "Cavalry", power: 0, text: "Attacks your hero is on take three quarters of the time (at least 1 tick), and the defenders' morale counts half." },
  archer: { name: "Archer", power: 0, text: "Attacks your hero is on take three quarters of the time (at least 1 tick). After a win your hero goes back to where it set out from instead of entering the region." },
  builder: { name: "Builder", power: 0, text: "Expand orders in the region your hero stands in take a quarter of the time (at least 1 tick)." },
  "drill-sergeant": { name: "Drill sergeant", power: 0, text: "Train orders in the region your hero stands in take a quarter of the time (at least 1 tick)." },
  "industrial-technology": { name: "Industrial technology", power: 0, text: "Develop orders in the region your hero stands in take half the time (at least 1 tick), and its farmability gains 2 each tick." },
  captain: { name: "Captain", power: 0, text: "Boats are assembled and loaded in half the time (at least 1 tick) in the region your hero stands in, and a boat with your hero aboard sails in half the time." },
  "military-intelligence": { name: "Military intelligence", power: 0, text: "While your hero stands in a region, you see every region up to 2 land paths from it as if it bordered yours, and the abilities of any hero there." },
  "guerrilla-tactics": { name: "Guerrilla tactics", power: 1, text: "+1 power. When the region your hero stands in is captured, its health is halved." },
  "siege-tactics": { name: "Siege tactics", power: 1, text: "+1 power. Regions next to your hero's that belong to nations you are at war with lose 2 health each tick." },
  medic: { name: "Medic", power: 0, text: "The region your hero stands in gains 2 health each tick, up to 100." },
}

export const ABILITY_IDS = Object.keys(ABILITIES) as AbilityId[]

export function hasAbility(hero: Pick<Hero, "abilities"> | null | undefined, id: AbilityId): boolean {
  return hero?.abilities.includes(id) ?? false
}

/** Starting power, plus what its abilities add, minus its wounds. Never below 0. */
export function heroPower(hero: Pick<Hero, "wounds" | "abilities">): number {
  return Math.max(0, hero.abilities.reduce((sum, id) => sum + ABILITIES[id].power, HERO_START_POWER) - hero.wounds)
}

/** Whether the hero stands in a region: it is neither away on an order nor aboard a boat. */
export function isStanding(hero: Pick<Hero, "orderId" | "boatId">): boolean {
  return hero.orderId === undefined && hero.boatId === undefined
}

/** The hero standing in a region, with the nation it belongs to. */
export function heroStandingIn(world: World, regionId: number): { nation: Nation; hero: Hero } | undefined {
  for (const nation of world.nations) {
    if (nation.hero && nation.hero.regionId === regionId && isStanding(nation.hero)) return { nation, hero: nation.hero }
  }
  return undefined
}

/** The hero whose abilities work on a region: the one standing there, if its own nation (not a vassal of it) holds the land. */
export function heroOnDuty(world: World, region: Region): Hero | undefined {
  const found = heroStandingIn(world, region.id)
  return found && region.ownerId === found.nation.id ? found.hero : undefined
}

/** The power each side's hero fights with, once a duelist on either side has had its say. No hero is 0. */
export function battlePowers(attacker: Hero | undefined, defender: Hero | undefined): { attacker: number; defender: number } {
  const against = (hero: Hero | undefined, foe: Hero | undefined): number => (hero ? Math.max(0, heroPower(hero) - (hasAbility(foe, "duelist") ? DUELIST_POWER : 0)) : 0)
  return { attacker: against(attacker, defender), defender: against(defender, attacker) }
}

// ---- learning -------------------------------------------------------------------------------------------------------

/**
 * `nation` has made a declaration to `other`, or accepted a proposal of its: its hero may take one more of the two abilities
 * `other` holds for it. Bots neither have a hero nor teach one. Does nothing once both are taken, or the hero can learn no more.
 */
export function offerAbility(world: World, nation: Nation, other: Nation): void {
  const hero = nation.hero
  if (!hero || nation.isBot || other.isBot || nation.id === other.id) return
  if (hero.abilities.length + hero.offers.reduce((sum, offer) => sum + offer.picks, 0) >= HERO_MAX_ABILITIES) return
  let offer = hero.offers.find((item) => item.nationId === other.id)
  if (!offer) {
    const pool = ABILITY_IDS.filter((id) => !hero.abilities.includes(id) && !hero.offers.some((item) => item.options.includes(id)))
    const options: AbilityId[] = []
    while (options.length < 2 && pool.length > 0) {
      options.push(...pool.splice(Math.floor(hashRandom(world.seed, world.tick, `ability:${nation.id}:${other.id}:${options.length}`) * pool.length), 1))
    }
    if (options.length === 0) return
    offer = { nationId: other.id, options, picks: 0 }
    hero.offers.push(offer)
  }
  if (offer.picks >= openOptions(hero, offer).length) return
  offer.picks += 1
  pushLog(world, { tick: world.tick, audience: nation.id, text: `Your dealings with ${other.name} have taught your hero something. Choose an ability for it.` })
}

/** The abilities of an offer that the hero has not taken yet. */
export function openOptions(hero: Hero, offer: Hero["offers"][number]): AbilityId[] {
  return offer.options.filter((id) => !hero.abilities.includes(id))
}

/** The player picks one of the abilities offered through its dealings with `fromNationId`. */
export function chooseAbility(world: World, nationId: string, fromNationId: string, ability: string): { ok: boolean; message: string } {
  if (world.gameOver) return { ok: false, message: "The game has ended." }
  const hero = nationById(world, nationId)?.hero
  if (!hero) return { ok: false, message: "You have no hero." }
  const offer = hero.offers.find((item) => item.nationId === fromNationId && item.picks > 0)
  const id = offer ? openOptions(hero, offer).find((item) => item === ability) : undefined
  if (!offer || !id) return { ok: false, message: "That ability is not on offer." }
  hero.abilities.push(id)
  offer.picks = Math.min(offer.picks - 1, openOptions(hero, offer).length)
  const message = `Your hero has learned ${ABILITIES[id].name}. Its power is now ${heroPower(hero)}.`
  pushLog(world, { tick: world.tick, audience: nationId, text: message })
  return { ok: true, message }
}

// ---- entering a region ----------------------------------------------------------------------------------------------

const WIZARD_FIGURES = ["workers", "soldiers", "farmers", "population max", "training", "health", "morale", "defense", "farmability", ...RESOURCE_KINDS] as const

/** Rolls one figure of the region anew, anywhere within its limits. People never go over the population max, counting those away. */
function conjure(world: World, nation: Nation, region: Region): void {
  const roll = (key: string): number => hashRandom(world.seed, world.tick, `wizard:${key}:${nation.id}:${region.id}`)
  const between = (low: number, high: number): number => low + Math.floor(roll("value") * (Math.max(low, high) - low + 1))
  const figure = WIZARD_FIGURES[Math.floor(roll("figure") * WIZARD_FIGURES.length)]!
  const people = populationOf(region) + (reservedHeadcount(world).get(region.id) ?? 0)
  let before: number
  let after: number
  if (figure === "workers" || figure === "soldiers" || figure === "farmers") {
    before = region[figure]
    after = region[figure] = between(0, region.popMax - (people - before))
  } else if (figure === "population max") {
    before = region.popMax
    after = region.popMax = between(Math.min(POP_MAX_CAP, Math.max(1, people)), POP_MAX_CAP)
  } else if (figure === "farmability") {
    before = Math.round(region.farmability * 100)
    after = between(0, 100)
    region.farmability = after / 100
  } else if (figure === "training" || figure === "health" || figure === "morale" || figure === "defense") {
    before = region[figure]
    after = region[figure] = between(0, WIZARD_MAX)
  } else {
    before = region.resources[figure]
    after = region.resources[figure] = between(0, WIZARD_MAX)
  }
  pushLog(world, { tick: world.tick, audience: nation.id, text: `Your hero's wizardry changes ${region.name}: ${figure} ${before} to ${after}.` })
}

/** The hero has entered a region by its own doing: a finished move, a captured region or a landing. */
export function enterRegion(world: World, nation: Nation, hero: Hero, region: Region): void {
  if (region.ownerId !== nation.id || hero.visited.includes(region.id)) return
  hero.visited.push(region.id)
  if (hasAbility(hero, "merchant")) {
    const roll = (key: string): number => hashRandom(world.seed, world.tick, `merchant:${key}:${nation.id}:${region.id}`)
    const kind = RESOURCE_KINDS[Math.floor(roll("kind") * RESOURCE_KINDS.length)]!
    const count = MERCHANT_MIN + Math.floor(roll("count") * (MERCHANT_MAX - MERCHANT_MIN + 1))
    region.resources[kind] += count
    pushLog(world, { tick: world.tick, audience: nation.id, text: `Your hero found ${count} ${kind} in ${region.name}.` })
  }
  if (hasAbility(hero, "wizard")) conjure(world, nation, region)
}

// ---- reach ----------------------------------------------------------------------------------------------------------

/** The regions up to HERO_REACH land paths from one, itself included. */
export function regionsWithinReach(world: World, regionId: number): Set<number> {
  const seen = new Set([regionId])
  let edge = [regionId]
  for (let step = 0; step < HERO_REACH; step++) {
    edge = edge.flatMap((id) => findRegion(world, id)?.neighbors ?? []).filter((id) => !seen.has(id))
    for (const id of edge) seen.add(id)
  }
  return seen
}

/**
 * The path cost of an infiltrator's way from `from` to `target`, at most HERO_REACH land paths long, or null if there is none.
 * It may cross anyone's land, at war or not, but not water.
 */
export function infiltrationCost(world: World, from: Region, target: Region): number | null {
  let best: number | null = null
  const consider = (cost: number): void => {
    if (best === null || cost < best) best = cost
  }
  for (const id of from.neighbors) {
    const next = findRegion(world, id)
    if (!next) continue
    if (next.id === target.id) consider(movementStep(from, target))
    else if (next.neighbors.includes(target.id)) consider(movementStep(from, next) + movementStep(next, target))
  }
  return best === null ? null : Math.round(best * 100) / 100
}

// ---- each tick ------------------------------------------------------------------------------------------------------

/** What heroes standing in their nations' regions do there every tick. */
export function applyHeroEffects(world: World): void {
  for (const nation of world.nations) {
    const hero = nation.hero
    const region = hero ? findRegion(world, hero.regionId) : undefined
    if (!hero || !region || heroOnDuty(world, region) !== hero) continue
    if (hasAbility(hero, "folk-hero")) region.morale = clamp(region.morale + FOLK_HERO_MORALE, 0, 100)
    if (hasAbility(hero, "medic")) region.health = clamp(region.health + MEDIC_HEALTH, 0, 100)
    if (hasAbility(hero, "industrial-technology")) region.farmability = Math.min(1, Math.round((region.farmability + INDUSTRIAL_FARMABILITY) * 1e6) / 1e6)
    if (!hasAbility(hero, "siege-tactics")) continue
    for (const id of region.neighbors) {
      const beside = findRegion(world, id)
      if (beside?.ownerId && atWar(world, nation.id, beside.ownerId)) beside.health = clamp(beside.health - SIEGE_TACTICS_HEALTH, 0, 100)
    }
  }
}
