import { FARMABILITY_REGROW_TICKS, FARMABILITY_REGROWTH, RAIN_FARMABILITY_GAIN } from "./formulas.js"
import { committedPeople, injureCommitted } from "./orders.js"
import { nationById, pushLog } from "./map.js"
import { clamp, hashRandom } from "./rng.js"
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
    if (region.condition === "rain") region.farmability = Math.min(1, region.farmability + RAIN_FARMABILITY_GAIN)
    maybeWildlife(world, region)
  }
  for (const conflict of world.conflicts) {
    if (conflict.kind === "bandits") pressureBandits(world, conflict.regionId, conflict)
    if (conflict.kind === "riot") pressureRiot(world, conflict.regionId, conflict)
  }
  for (const region of world.regions) maybeSpawnThreats(world, region)
  world.conflicts = world.conflicts.filter((conflict) => conflict.intensity > 0)
}

function driftWeather(world: World, region: Region): void {
  const roll = hashRandom(world.seed, world.tick, `wx:${region.id}`)
  const drift = roll < 0.3 ? -1 : roll < 0.7 ? 0 : 1
  region.temperature = clamp(region.temperature + drift, -8, 42)
}

function driftCondition(world: World, region: Region): void {
  const roll = hashRandom(world.seed, world.tick, `cond:${region.id}`)
  let condition: WeatherCondition = "clear"
  if (region.temperature <= 0 && roll < 0.55) condition = "snow"
  else if (roll < 0.06) condition = "storm"
  else if (roll < 0.2) condition = "rain"
  else if (region.temperature >= 32 && roll > 0.4) condition = "heat"
  if (condition !== region.condition && (condition === "storm" || condition === "snow")) {
    pushLog(world, {
      tick: world.tick,
      audience: "public",
      text: `${condition === "storm" ? "A storm" : "Snow"} hits ${region.name} (region ${region.id}). Temperature ${Math.round(region.temperature)}.`,
      numbers: { regionId: region.id, temperature: Math.round(region.temperature) },
    })
  }
  region.condition = condition
}

type WildlifeVictim = "worker" | "soldier" | "farmer"

/**
 * In forest and hills, each tick a region has a 5% chance of a wildlife attack. It hurts one person, chosen at random
 * from the kinds actually there: a worker, a soldier or a farmer. Workers and soldiers away on orders at the region
 * count as there. If nobody is there, nobody is hurt.
 */
export function maybeWildlife(world: World, region: Region): void {
  if (region.terrain !== "forest" && region.terrain !== "hills") return
  const roll = hashRandom(world.seed, world.tick, `wild:${region.id}`)
  if (roll >= 0.05) return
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
  if (region.ownerId) {
    region.morale = clamp(region.morale - 2, 0, 100)
    pushLog(world, {
      tick: world.tick,
      audience: region.ownerId,
      text: `Wildlife in ${region.name} (region ${region.id}) injures a ${victim}.`,
      numbers: { regionId: region.id, workers: region.workers, soldiers: region.soldiers, farmers: region.farmers },
    })
  }
}

function maybeSpawnThreats(world: World, region: Region): void {
  if (!region.ownerId) return
  const hasBandits = world.conflicts.some((conflict) => conflict.kind === "bandits" && conflict.regionId === region.id)
  const hasRiot = world.conflicts.some((conflict) => conflict.kind === "riot" && conflict.regionId === region.id)
  if (!hasBandits && region.soldiers < 4 && region.workers > 15) {
    const roll = hashRandom(world.seed, world.tick, `bandit:${region.id}`)
    if (roll < 0.04) {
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
  if (!hasRiot && region.morale < 28) {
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

function pressureBandits(world: World, regionId: number, conflict: { intensity: number }): void {
  const region = world.regions.find((item) => item.id === regionId)
  if (!region?.ownerId) {
    conflict.intensity = 0
    return
  }
  const nation = nationById(world, region.ownerId)
  const steal = Math.max(1, Math.floor(conflict.intensity / 25))
  if (nation) nation.wealth = Math.max(0, nation.wealth - steal)
  const bite = hashRandom(world.seed, world.tick, `bandit-bite:${region.id}`)
  if (conflict.intensity >= 45 && bite < 0.5) {
    if (region.workers > 0) region.workers -= 1
    else injureCommitted(world, region.id, "workers")
  }
  region.morale = clamp(region.morale - 2, 0, 100)
  conflict.intensity += region.soldiers >= 6 ? -8 : 3
}

function pressureRiot(world: World, regionId: number, conflict: { intensity: number }): void {
  const region = world.regions.find((item) => item.id === regionId)
  if (!region?.ownerId) {
    conflict.intensity = 0
    return
  }
  region.morale = clamp(region.morale - 3, 0, 100)
  region.health = clamp(region.health - 1, 0, 100)
  conflict.intensity += region.morale >= 50 ? -6 : 2
}

export function recoverQuietRegions(world: World): void {
  for (const region of world.regions) {
    if (!region.ownerId) continue
    const troubled = world.conflicts.some(
      (conflict) => conflict.regionId === region.id && (conflict.kind === "riot" || conflict.kind === "bandits"),
    )
    if (troubled) continue
    if (region.morale < 70 && region.resources.food > 0) region.morale = Math.min(70, region.morale + 1)
    if (region.health < 80) region.health = Math.min(80, region.health + 1)
  }
}
