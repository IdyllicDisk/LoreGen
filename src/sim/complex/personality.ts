// Bot personalities, from the world-map version of the game. Every bot government and every region has its own set of
// continuous preferences, drawn from the world seed, so the same world always has the same characters.

import { hashRandom } from "../rng.js"

/** Independent, continuous preferences. 0 = low, 1 = high. No mutually exclusive classes. */
export const AXES = [
  "aggression", "expansion", "opportunism", "courage", "caution", "vengeance", "honor",
  "protection", "intervention", "coalition", "loyalty", "trust", "isolation", "deterrence",
  "militarism", "discipline", "fortification", "reserves", "mobilization", "agriculture",
  "foodSecurity", "mining", "forestry", "metallurgy", "masonry", "commerce", "growth",
  "logistics", "regionalism", "patience", "adaptability", "initiative", "seaPower",
] as const
export type Axis = (typeof AXES)[number]
export type Personality = Record<Axis, number>

/** Stable across saves and independent of decision timing. A nation and its territory use different keys. */
export function personality(seed: number, key: string): Personality {
  return Object.fromEntries(AXES.map((axis) => [axis, hashRandom(seed, 0, `complex-v1:${key}:${axis}`)])) as Personality
}

/** A government's preferences, coloured by the local preferences of the region it is deciding about. */
export function mixProfiles(government: Personality, local: Personality): Personality {
  const influence = 0.2 + government.regionalism * 0.45
  return Object.fromEntries(AXES.map((axis) => [axis, government[axis] * (1 - influence) + local[axis] * influence])) as Personality
}

/** A highly protective government reacts to one victim; a reluctant interventionist may require five or more. */
export function interventionThreshold(p: Personality): number {
  return Math.max(1, Math.ceil(6 - 5.5 * (p.protection * 0.65 + p.intervention * 0.35)))
}
