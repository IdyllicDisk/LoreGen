import {
  BANDIT_STEAL_MAX,
  CONFLICT_INTENSITY_MAX,
  FARMABILITY_REGROW_TICKS,
  FARMABILITY_REGROWTH,
  HARSH_WEATHER_HEALTH_LOSS,
  RAIN_FARMABILITY_GAIN,
  RIOT_HEALTH_LOSS_MAX,
  RIOT_MORALE_BELOW,
  RIOT_SOLDIER_KILL_CHANCE,
  HOT_RAIN_CHANCE,
  HOT_TEMPERATURE,
  RAIN_CHANCE,
  SNOW_CHANCE,
  STORM_CHANCE,
  SNOW_FARMABILITY_LOSS,
  STORM_FARMABILITY_LOSS,
  SOLDIER_DEATH_MORALE_LOSS,
  UNREST_MIN_PEOPLE,
  banditChance,
  harshWeather,
  wornFarmability,
} from "./formulas.js"
import { pressureBoatConflict, recoverBoats, spawnBoatThreats } from "./boats.js"
import { committedPeople, injureCommitted } from "./orders.js"
import { hungerAtStart } from "./population.js"
import type { HungerAtStart } from "./population.js"
import { pushLog } from "./map.js"
import { clamp, hashRandom } from "./rng.js"
import { RESOURCE_KINDS } from "./types.js"
import type { Region, WeatherCondition, World } from "./types.js"

/** Every FARMABILITY_REGROW_TICKS ticks every region regains a point of farmability, rain or not, up to full. */
export function regrowFarmability(world: World): void {
  if (world.tick % FARMABILITY_REGROW_TICKS !== 0) return
  for (const region of world.regions) region.farmability = Math.min(1, Math.round((region.farmability + FARMABILITY_REGROWTH) * 1e6) / 1e6)
}

export function applyEnvironment(world: World): void {
  for (const region of world.regions) {
    driftWeather(world, region)
    driftCondition(world, region)
    // Snow, heat and storms wear down the people of a region somebody holds.
    if (region.ownerId && harshWeather(region.condition)) region.health = clamp(region.health - HARSH_WEATHER_HEALTH_LOSS, 0, 100)
    if (region.condition === "rain") region.farmability = Math.min(1, region.farmability + RAIN_FARMABILITY_GAIN)
    if (region.condition === "storm") region.farmability = wornFarmability(region.farmability, STORM_FARMABILITY_LOSS)
    if (region.condition === "snow") region.farmability = wornFarmability(region.farmability, SNOW_FARMABILITY_LOSS)
    maybeWildlife(world, region)
  }
  for (const conflict of world.conflicts) {
    if (conflict.boatId !== undefined) pressureBoatConflict(world, conflict)
    else if (conflict.kind === "bandits") pressureBandits(world, conflict.regionId, conflict)
    else if (conflict.kind === "riot") pressureRiot(world, conflict.regionId, conflict)
  }
  for (const region of world.regions) maybeSpawnThreats(world, region)
  spawnBoatThreats(world)
  world.conflicts = world.conflicts.filter((conflict) => conflict.intensity > 0)
}

function driftWeather(world: World, region: Region): void {
  const roll = hashRandom(world.seed, world.tick, `wx:${region.id}`)
  const drift = roll < 0.3 ? -1 : roll < 0.7 ? 0 : 1
  region.temperature = clamp(region.temperature + drift, -8, 42)
}

function driftCondition(world: World, region: Region): void {
  const roll = hashRandom(world.seed, world.tick, `cond:${region.id}`)
  const hot = region.temperature >= HOT_TEMPERATURE
  let condition: WeatherCondition = "clear"
  if (region.temperature <= 0 && roll < SNOW_CHANCE) condition = "snow"
  else if (roll < STORM_CHANCE) condition = "storm"
  else if (roll < STORM_CHANCE + (hot ? HOT_RAIN_CHANCE : RAIN_CHANCE)) condition = "rain"
  else if (hot && roll > 0.4) condition = "heat"
  // Storms and snow are announced in the chronicle, but only for regions some nation controls.
  if (condition !== region.condition && (condition === "snow" || condition === "storm") && region.ownerId !== null) {
    const temperature = Math.round(region.temperature)
    pushLog(world, {
      tick: world.tick,
      audience: "public",
      text:
        condition === "snow"
          ? `Snow hits ${region.name} (region ${region.id}). Temperature ${temperature}.`
          : `A storm hits ${region.name} (region ${region.id}).`,
      numbers: condition === "snow" ? { regionId: region.id, temperature } : { regionId: region.id },
    })
  }
  region.condition = condition
}

type WildlifeVictim = "worker" | "soldier" | "farmer"

/**
 * In forest and hills, each tick a claimed region has a 2.5% chance of a wildlife attack. It kills one person, chosen at
 * random from the kinds actually there: a worker, a soldier or a farmer. Workers and soldiers away on orders at the region
 * count as there. If nobody is there, nobody is hurt. Unclaimed regions are never attacked.
 */
export function maybeWildlife(world: World, region: Region): void {
  if (!region.ownerId) return
  if (region.terrain !== "forest" && region.terrain !== "hills") return
  const roll = hashRandom(world.seed, world.tick, `wild:${region.id}`)
  if (roll >= 0.025) return
  const victims: WildlifeVictim[] = []
  if (region.workers > 0 || committedPeople(world, region.id, "workers") > 0) victims.push("worker")
  if (region.soldiers > 0 || committedPeople(world, region.id, "soldiers") > 0) victims.push("soldier")
  if (region.farmers > 0) victims.push("farmer")
  if (victims.length === 0) return
  const pick = hashRandom(world.seed, world.tick, `wild-who:${region.id}`)
  const victim = victims[Math.min(victims.length - 1, Math.floor(pick * victims.length))]!
  if (victim === "worker") {
    if (region.workers > 0) region.workers -= 1
    else injureCommitted(world, region.id, "workers")
  } else if (victim === "soldier") {
    if (region.soldiers > 0) region.soldiers -= 1
    else injureCommitted(world, region.id, "soldiers")
  } else {
    region.farmers -= 1
  }
  region.morale = clamp(region.morale - 2, 0, 100)
  pushLog(world, {
    tick: world.tick,
    audience: region.ownerId,
    text: `Wildlife in ${region.name} (region ${region.id}) killed a ${victim}.`,
    numbers: { regionId: region.id, workers: region.workers, soldiers: region.soldiers, farmers: region.farmers },
  })
}

export function maybeSpawnThreats(world: World, region: Region): void {
  if (!region.ownerId) return
  const hasBandits = world.conflicts.some((conflict) => conflict.kind === "bandits" && conflict.regionId === region.id)
  const hasRiot = world.conflicts.some((conflict) => conflict.kind === "riot" && conflict.regionId === region.id)
  const people = region.workers + region.farmers
  if (!hasBandits && people >= UNREST_MIN_PEOPLE) {
    const roll = hashRandom(world.seed, world.tick, `bandit:${region.id}`)
    if (roll < banditChance(region.soldiers)) {
      world.conflicts.push({
        id: `c${world.nextId++}`,
        kind: "bandits",
        regionId: region.id,
        intensity: 28,
      })
      pushLog(world, {
        tick: world.tick,
        audience: "public",
        text: `Bandits appear in ${region.name} (region ${region.id}). Intensity 28.`,
        numbers: { regionId: region.id, intensity: 28 },
      })
    }
  }
  if (!hasRiot && people >= UNREST_MIN_PEOPLE && region.morale < RIOT_MORALE_BELOW) {
    const roll = hashRandom(world.seed, world.tick, `riot:${region.id}`)
    if (roll < 0.08) {
      world.conflicts.push({
        id: `c${world.nextId++}`,
        kind: "riot",
        regionId: region.id,
        intensity: 36,
      })
      pushLog(world, {
        tick: world.tick,
        audience: "public",
        text: `A riot starts in ${region.name} (region ${region.id}). Morale ${region.morale}. Intensity 36.`,
        numbers: { regionId: region.id, morale: region.morale, intensity: 36 },
      })
    }
  }
}

/** Each tick bandits take 1 to 5 of one resource the region holds, chosen at random. A region with nothing to take loses nothing. */
function stealResource(world: World, region: Region): void {
  const held = RESOURCE_KINDS.filter((kind) => region.resources[kind] > 0)
  if (held.length === 0 || !region.ownerId) return
  const kind = held[Math.min(held.length - 1, Math.floor(hashRandom(world.seed, world.tick, `bandit-res:${region.id}`) * held.length))]!
  const wanted = 1 + Math.floor(hashRandom(world.seed, world.tick, `bandit-amt:${region.id}`) * BANDIT_STEAL_MAX)
  const taken = Math.min(wanted, region.resources[kind])
  region.resources[kind] -= taken
  pushLog(world, {
    tick: world.tick,
    audience: region.ownerId,
    text: `Bandits in ${region.name} (region ${region.id}) steal ${taken} ${kind}.`,
    numbers: { regionId: region.id, taken },
  })
}

function pressureBandits(world: World, regionId: number, conflict: { intensity: number }): void {
  const region = world.regions.find((item) => item.id === regionId)
  if (!region?.ownerId) {
    conflict.intensity = 0
    return
  }
  stealResource(world, region)
  const bite = hashRandom(world.seed, world.tick, `bandit-bite:${region.id}`)
  if (conflict.intensity >= 45 && bite < 0.5) {
    if (region.workers > 0) region.workers -= 1
    else injureCommitted(world, region.id, "workers")
  }
  region.morale = clamp(region.morale - 2, 0, 100)
  conflict.intensity = Math.min(CONFLICT_INTENSITY_MAX, conflict.intensity + (region.soldiers >= 6 ? -8 : 3))
}

function pressureRiot(world: World, regionId: number, conflict: { intensity: number }): void {
  const region = world.regions.find((item) => item.id === regionId)
  if (!region?.ownerId) {
    conflict.intensity = 0
    return
  }
  const hurt = 1 + Math.floor(hashRandom(world.seed, world.tick, `riot-hp:${region.id}`) * RIOT_HEALTH_LOSS_MAX)
  region.health = clamp(region.health - hurt, 0, 100)
  if (region.soldiers > 0 && hashRandom(world.seed, world.tick, `riot-kill:${region.id}`) < RIOT_SOLDIER_KILL_CHANCE) {
    region.soldiers -= 1
    region.morale = clamp(region.morale - SOLDIER_DEATH_MORALE_LOSS, 0, 100)
    pushLog(world, {
      tick: world.tick,
      audience: region.ownerId,
      text: `Rioters kill a soldier in ${region.name} (region ${region.id}).`,
      numbers: { regionId: region.id, soldiers: region.soldiers },
    })
  }
  conflict.intensity = Math.min(CONFLICT_INTENSITY_MAX, conflict.intensity + (region.morale >= 50 ? -6 : 2))
}

/** Calm mends morale and health. Health also needs food: a region (or boat) that began the tick with none (`hungry`) mends no health. */
export function recoverQuietRegions(world: World, hungry: HungerAtStart = hungerAtStart(world)): void {
  for (const region of world.regions) {
    if (!region.ownerId) continue
    const has = (kind: "riot" | "bandits") => world.conflicts.some((conflict) => conflict.regionId === region.id && conflict.kind === kind)
    const bandits = has("bandits")
    // A riot costs health and soldiers but no longer morale, so morale may mend during one: that is how a riot is ended.
    if (!bandits && region.morale < 70 && region.resources.food > 0) region.morale = Math.min(70, region.morale + 1)
    if (!hungry.regions.has(region.id) && !bandits && !has("riot") && region.health < 80) region.health = Math.min(80, region.health + 1)
  }
  recoverBoats(world, hungry)
}
