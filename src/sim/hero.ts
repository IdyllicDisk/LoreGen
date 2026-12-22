// The hero: one person each player's nation has, who can move and attack alone or with soldiers, sail aboard a boat, and
// adds strength to any battle on land it is in. Bots have none. A hero stands in a region of its nation (or of a vassal),
// is away on a move or attack order, or is aboard a boat. Only a hero that stands in a region defends it, and only that
// region's fall can hurt it. A hero whose power is spent is gone for good.

import { ABILITY_IDS, heroPower, isStanding } from "./abilities.js"
import { HERO_WOUND_CHANCE, seaRoute } from "./formulas.js"
import { findRegion, pushLog } from "./map.js"
import { orderText } from "./orderline.js"
import { hashRandom } from "./rng.js"
import { controls } from "./vassal.js"
import type { GameOrder, Hero, Nation, Region, World } from "./types.js"

export function newHero(regionId: number): Hero {
  return { regionId, wounds: 0, abilities: [], offers: [], visited: [regionId] }
}

/** The hero aboard a boat, with the nation it belongs to. */
export function heroAboard(world: World, boatId: number): { nation: Nation; hero: Hero } | undefined {
  for (const nation of world.nations) if (nation.hero?.boatId === boatId) return { nation, hero: nation.hero }
  return undefined
}

/** The nation's hero if it can be given an order now, or why it cannot. */
export function idleHero(world: World, nation: Nation): { ok: true; hero: Hero } | { ok: false; message: string } {
  const hero = nation.hero
  if (!hero) return { ok: false, message: nation.hero === null ? `${nation.name} has lost its hero, and a lost hero never returns.` : `${nation.name} has no hero.` }
  if (hero.boatId !== undefined) return { ok: false, message: `Your hero is aboard Boat ${hero.boatId}. Land the boat to bring it ashore.` }
  const order = hero.orderId === undefined ? undefined : world.orders.find((item) => item.id === hero.orderId && item.status === "active")
  if (order) return { ok: false, message: `Your hero is already on its way: ${orderText(world, order)}, until tick ${order.resolvesAtTick}.` }
  return { ok: true, hero }
}

/** The nation's own region nearest to `fromId`, by path or by sea and whoever owns the land between. Ties go to the lower number. */
export function nearestOwnedRegion(world: World, nationId: string, fromId: number): Region | undefined {
  let best: { region: Region; length: number } | undefined
  for (const region of world.regions) {
    if (region.ownerId !== nationId) continue
    const length = seaRoute(world.regions, fromId, region.id)?.length ?? Infinity
    if (!best || length < best.length || (length === best.length && region.id < best.region.id)) best = { region, length }
  }
  return best?.region
}

/** The hero now stands in this region: it is on no order, and aboard no boat. */
export function settleHero(hero: Hero, region: Region): void {
  hero.regionId = region.id
  delete hero.orderId
  delete hero.boatId
}

/**
 * The hero is gone for good. Soldiers on an order with it carry on without it; an order that held nobody else is over.
 * `why` is a sentence for the nation's own log.
 */
export function loseHero(world: World, nation: Nation, why: string): void {
  const hero = nation.hero
  if (!hero) return
  const order = world.orders.find((item) => item.id === hero.orderId && item.status === "active")
  nation.hero = null
  if (order) {
    delete order.hero
    if (order.lockedSoldiers <= 0) order.status = "interrupted"
  }
  pushLog(world, { tick: world.tick, audience: nation.id, text: `${why} A lost hero never returns.` })
}

/**
 * A nation's hero comes back from an order that did not end with it somewhere new: to where it set out from, or, if that has
 * fallen, its nation's nearest region. With no region left it is lost.
 */
export function returnHero(world: World, order: GameOrder): Region | undefined {
  const nation = world.nations.find((item) => item.id === order.nationId)
  const hero = order.hero ? nation?.hero : undefined
  if (!nation || !hero) return undefined
  const from = order.fromRegionId == null ? undefined : findRegion(world, order.fromRegionId)
  const home = from && controls(world, nation.id, from) ? from : nearestOwnedRegion(world, nation.id, hero.regionId)
  if (!home) {
    loseHero(world, nation, "Your hero had no region of yours left to go back to, and is lost.")
    return undefined
  }
  settleHero(hero, home)
  return home
}

/** After a failed attack the hero may be wounded, though never below 1 power. Returns its power before and after. */
export function riskWound(world: World, hero: Hero, key: string): { before: number; after: number } {
  const before = heroPower(hero)
  if (before > 1 && hashRandom(world.seed, world.tick, `hero-wound:${key}`) < HERO_WOUND_CHANCE) hero.wounds += 1
  return { before, after: heroPower(hero) }
}

/**
 * A region has just been captured. The hero standing in it loses 1 power and falls back to its nation's nearest region. At
 * 0 power, or with no region left to fall back to, it is lost. A hero away on an order or aboard a boat is not touched.
 */
export function displaceHero(world: World, captured: Region): void {
  for (const nation of world.nations) {
    const hero = nation.hero
    if (!hero || !isStanding(hero) || hero.regionId !== captured.id || controls(world, nation.id, captured)) continue
    const before = heroPower(hero)
    hero.wounds += 1
    const after = heroPower(hero)
    if (after <= 0) {
      loseHero(world, nation, `${captured.name} has fallen, and your hero, its power spent, fell with it.`)
      continue
    }
    const refuge = nearestOwnedRegion(world, nation.id, captured.id)
    if (!refuge) {
      loseHero(world, nation, `${captured.name} has fallen, and your hero had no region of yours left to fall back to.`)
      continue
    }
    settleHero(hero, refuge)
    pushLog(world, {
      tick: world.tick,
      audience: nation.id,
      text: `${captured.name} has fallen. Your hero was wounded (power ${before} to ${after}) and fell back to ${refuge.name} (region ${refuge.id}).`,
    })
  }
}

/**
 * A hero standing on land its nation may no longer give orders in, because a vassal there has broken free, leaves for the
 * nation's nearest region. It has lost no battle, so it is not wounded; with no region to go to it is lost.
 */
export function recallHeroes(world: World): void {
  for (const nation of world.nations) {
    const hero = nation.hero
    const region = hero && isStanding(hero) ? findRegion(world, hero.regionId) : undefined
    if (!hero || !region || controls(world, nation.id, region)) continue
    const refuge = nearestOwnedRegion(world, nation.id, region.id)
    if (!refuge) {
      loseHero(world, nation, `${region.name} is no longer under your command, and your hero had no region of yours left to go to.`)
      continue
    }
    settleHero(hero, refuge)
    pushLog(world, { tick: world.tick, audience: nation.id, text: `${region.name} is no longer under your command. Your hero left it for ${refuge.name} (region ${refuge.id}).` })
  }
}

/**
 * A nation that holds no region has been destroyed, and a hero of its that stands in a vassal's region with it. One away on
 * an order or aboard a boat lives on, and may yet win its nation land. Called once per tick, after orders resolve.
 */
export function loseHeroesOfFallen(world: World): void {
  for (const nation of world.nations) {
    if (nation.hero && isStanding(nation.hero) && !world.regions.some((region) => region.ownerId === nation.id)) loseHero(world, nation, "Your nation holds no region any more, and its hero fell with it.")
  }
}

/**
 * Heroes in a save: a player's nation from before there were heroes gets one, in its region with the most soldiers. A
 * nation with no land, or one that is a vassal, has none. Bots never do.
 */
export function normalizeHeroes(world: World): void {
  for (const nation of world.nations) {
    if (nation.isBot) {
      delete nation.hero
      continue
    }
    if (nation.vassalOf !== undefined) nation.hero = null
    if (nation.hero === undefined) {
      const owned = world.regions.filter((region) => region.ownerId === nation.id)
      const home = owned.sort((a, b) => b.soldiers - a.soldiers || a.id - b.id)[0]
      nation.hero = home ? newHero(home.id) : null
    }
    const hero = nation.hero
    if (!hero) continue
    hero.wounds = Number.isFinite(hero.wounds) ? hero.wounds : 0
    hero.abilities = Array.isArray(hero.abilities) ? hero.abilities.filter((id) => ABILITY_IDS.includes(id)) : []
    if (!Array.isArray(hero.offers)) hero.offers = []
    if (!Array.isArray(hero.visited)) hero.visited = [hero.regionId]
    if (hero.orderId !== undefined && !world.orders.some((order) => order.id === hero.orderId && order.status === "active" && order.hero)) delete hero.orderId
    if (hero.boatId !== undefined && !world.boats.some((boat) => boat.id === hero.boatId && boat.nationId === nation.id)) delete hero.boatId
  }
}
