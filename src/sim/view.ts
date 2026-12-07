import { FARMER_HARVEST_FOOD, TRADE_WEALTH_PER_UNIT, harvestInterval, populationOf, regionMarks, slotLimit } from "./formulas.js"
import type { RegionMarks } from "./formulas.js"
import { afloatBoats, boatConflictIntensity, boatName, boatPeopleByRegion, fishingWorkers } from "./boats.js"
import { canCancel } from "./cancel.js"
import { economyOf } from "./economy.js"
import { nationById } from "./map.js"
import { nationSize, requestKind, slotsUsed, workersOnJobs } from "./orders.js"
import { isResource } from "./types.js"
import { commandedIds, overlordOf, sovereignId, vassalsOf } from "./vassal.js"
import type { Boat, GameOrder, LogEntry, Region, RequestKind, World } from "./types.js"

export interface RegionPublic {
  id: number
  name: string
  x: number
  y: number
  terrain: Region["terrain"]
  ownerId: string | null
  ownerName: string | null
  color: string | null
  neighbors: number[]
  /** Pictures the map draws on this region. */
  marks: RegionMarks
  /** World map only: the region's outline code, and a short label that fits on the map. */
  code?: string
  short?: string
  /** World map only: neighbours reached over water, drawn as sea lanes. */
  sea?: number[]
  /** Set when the owner is a vassal: the victor it surrendered to, whose colour the map stripes the region with. */
  overlord?: { id: string; name: string; color: string }
}

/** What anyone can see of a boat: whose it is and where it lies. Never what is aboard. */
export interface BoatPublic {
  id: number
  name: string
  regionId: number
  ownerId: string
  ownerName: string
  color: string
}

/** Everything the owner knows about a boat. */
export interface BoatSheet {
  id: number
  name: string
  regionId: number
  regionName: string
  workers: number
  soldiers: number
  farmers: number
  /** Workers away fishing, who are still the boat's people. */
  fishing: number
  food: number
  timber: number
  ore: number
  stone: number
  training: number
  health: number
  morale: number
  /** The boat's order in progress, e.g. "sail to Fenmoor", or null when it is idle. */
  order: string | null
  busy: boolean
  /** True while the boat is still being assembled. */
  assembling: boolean
  /** The nation the boat belongs to. */
  ownerName: string
  unrest: "riot" | "bandits" | null
}

export interface OrderView {
  id: string
  text: string
  resolvesAtTick: number
  /** The tick on which the order is called off, once cancelling has been asked for. It still fills its slot until then. */
  cancelAtTick: number | null
  /** Whether a cancel can be asked for now. */
  cancellable: boolean
}

export interface StatusView {
  nationId: string
  name: string
  color: string
  wealth: number
  /** The tax rate (percent) and what the next tick's taxes and upkeep come to. */
  economy: { tax: number; income: number; tribute: number; upkeep: number; moraleLoss: number }
  skill: number
  maxActions: number
  slotsUsed: number
  regions: number
  population: number
  orders: OrderView[]
  /** The nations this nation is allied with, and the tick at which each alliance ends. A vassal shows its victor's. */
  alliances: { name: string; endsTick: number }[]
  /** The nations this nation is at war with: who declared it, and since when. A vassal shows its victor's wars. */
  wars: { name: string; declaredByUs: boolean; sinceTick: number }[]
  /** Proposals (alliances, peace offers and surrenders) waiting for this nation's answer. */
  allianceRequests: AllianceRequestView[]
  /** Proposals this nation has made that are still waiting for an answer. */
  proposals: { toName: string; expiresTick: number; kind: RequestKind }[]
  /** The victor this nation surrendered to, or null when it is its own master. */
  overlord: string | null
  /** The nations that have surrendered to this one. */
  vassals: string[]
}

export interface AllianceRequestView {
  id: string
  fromName: string
  fromRegions: number
  fromWealth: number
  expiresTick: number
  /** An alliance, peace (the end of a war between the two), or the sender's surrender (it would become the vassal of the one asked). */
  kind: RequestKind
  /** How many ticks the alliance would last (zero for peace). */
  lengthTicks: number
}

export interface InfoReport {
  tick: number
  status: StatusView
  ownRegions: RegionSheet[]
  borderRegions: RegionSheet[]
  /** Regions of this nation's vassals, which it may give orders in. Empty when it has none. */
  vassalRegions: RegionSheet[]
  conflicts: { kind: string; regionId: number; regionName: string; intensity: number; boatId?: number }[]
  ownBoats: BoatSheet[]
  /** Other nations' boats lying off a region next to one where a boat of yours lies. Only the figures, no orders. */
  borderBoats: BoatSheet[]
}

export interface RegionSheet {
  id: number
  name: string
  terrain: string
  owner: string
  farmabilityPct: number
  temperature: number
  condition: string
  food: number
  timber: number
  ore: number
  stone: number
  workers: number
  soldiers: number
  farmers: number
  /** Food each harvest brings in. */
  harvestFood: number
  /** Ticks between harvests, or 0 with no farmers. */
  harvestEvery: number
  /** Ticks until the next harvest, or 0 with no farmers. */
  harvestIn: number
  training: number
  health: number
  morale: number
  defense: number
  popMax: number
  /** Workers away on an order in this region. They are still its people, though they are not in `workers`. */
  onJobs: number
  /** People aboard a boat that set out from this region: still part of its population. */
  aboard: number
  /** Soldiers of the region away quelling its bandits and riots. */
  quelling: number
  /** Everyone who lives here: idle workers, workers and soldiers on orders, soldiers and farmers. This is what the population max limits. */
  population: number
}

export function publicMap(world: World): {
  /** "world" is the real-world map, drawn from outlines the client fetches once (/api/world-geometry). */
  kind: "random" | "world"
  /** World map only: the width at which the map wraps round, so routes across the date line are drawn off each edge. */
  wrapWidth?: number
  regions: RegionPublic[]
  nations: { id: string; name: string; color: string; isBot: boolean }[]
  boats: BoatPublic[]
} {
  const onJobs = workersOnJobs(world)
  const kind = world.mapKind === "world" ? "world" : "random"
  return {
    kind,
    ...(kind === "world" && world.regions[0]?.wrapWidth ? { wrapWidth: world.regions[0].wrapWidth } : {}),
    boats: afloatBoats(world).flatMap((boat) => {
      const owner = nationById(world, boat.nationId)
      if (!owner) return []
      return [{ id: boat.id, name: boatName(boat), regionId: boat.regionId, ownerId: owner.id, ownerName: owner.name, color: owner.color }]
    }),
    nations: world.nations.map((nation) => ({
      id: nation.id,
      name: nation.name,
      color: nation.color,
      isBot: nation.isBot,
    })),
    regions: world.regions.map((region) => {
      const owner = region.ownerId ? nationById(world, region.ownerId) : undefined
      const lord = owner ? overlordOf(world, owner) : undefined
      return {
        id: region.id,
        name: region.name,
        x: region.x,
        y: region.y,
        terrain: region.terrain,
        ownerId: region.ownerId,
        ownerName: owner?.name ?? null,
        color: owner?.color ?? null,
        neighbors: region.neighbors,
        marks: regionMarks({ ...region, workers: region.workers + (onJobs.get(region.id) ?? 0) }),
        ...(lord ? { overlord: { id: lord.id, name: lord.name, color: lord.color } } : {}),
        ...(region.code ? { code: region.code, short: region.short ?? region.name } : {}),
        ...(region.code || region.seaNeighbors ? { sea: region.seaNeighbors ?? [] } : {}),
      }
    }),
  }
}

export function statusFor(world: World, nationId: string): StatusView | null {
  const nation = nationById(world, nationId)
  if (!nation) return null
  const size = nationSize(world, nationId)
  // A vassal stands where its victor stands: its wars and alliances are the victor's.
  const stands = nationById(world, sovereignId(world, nationId)) ?? nation
  const lord = overlordOf(world, nation)
  return {
    nationId: nation.id,
    name: nation.name,
    color: nation.color,
    wealth: nation.wealth,
    economy: economyOf(world, nation),
    skill: nation.skill,
    maxActions: slotLimit(nation.skill),
    slotsUsed: slotsUsed(world, nationId),
    regions: size.regions,
    population: size.population,
    orders: world.orders
      .filter((order) => order.nationId === nationId && order.status === "active")
      .map((order) => ({
        id: order.id,
        resolvesAtTick: order.resolvesAtTick,
        cancelAtTick: order.cancelAtTick ?? null,
        cancellable: canCancel(world, order),
        text:
          order.boatId != null
            ? boatOrderLine(world, order)
            : orderLine(world, order.type, order.targetRegionId, order.fromRegionId, order.focus, order.unit, order.lockedWorkers, order.lockedSoldiers, order.allyNationId, order.amount, order.stance),
      })),
    overlord: lord?.name ?? null,
    vassals: vassalsOf(world, nationId).map((item) => item.name),
    alliances: stands.alliances.map((item) => ({ name: nationById(world, item.nationId)?.name ?? item.nationId, endsTick: item.endsTick })),
    wars: world.wars
      .filter((war) => war.a === stands.id || war.b === stands.id)
      .map((war) => {
        const otherId = war.a === stands.id ? war.b : war.a
        return { name: nationById(world, otherId)?.name ?? otherId, declaredByUs: war.declaredBy === stands.id, sinceTick: war.startedTick }
      }),
    allianceRequests: world.allianceRequests
      .filter((request) => request.status === "pending" && request.toNationId === nationId)
      .flatMap((request) => {
        const from = nationById(world, request.fromNationId)
        if (!from) return []
        return [
          {
            id: request.id,
            fromName: from.name,
            fromRegions: nationSize(world, from.id).regions,
            fromWealth: from.wealth,
            expiresTick: request.expiresTick,
            kind: requestKind(request),
            lengthTicks: request.lengthTicks,
          },
        ]
      }),
    proposals: world.allianceRequests
      .filter((request) => request.status === "pending" && request.fromNationId === nationId)
      .map((request) => ({ toName: nationById(world, request.toNationId)?.name ?? request.toNationId, expiresTick: request.expiresTick, kind: requestKind(request) })),
  }
}

export function buildInfo(world: World, nationId: string): InfoReport | null {
  const status = statusFor(world, nationId)
  if (!status) return null
  const owned = world.regions.filter((region) => region.ownerId === nationId)
  // The nation sees its vassals' land as it sees its own: what is beside it is the border.
  const commanded = commandedIds(world, nationId)
  const held = world.regions.filter((region) => region.ownerId !== null && commanded.has(region.ownerId))
  const vassalLand = held.filter((region) => region.ownerId !== nationId)
  const borderIds = new Set<number>()
  for (const region of held) {
    for (const id of region.neighbors) {
      const neighbor = world.regions.find((item) => item.id === id)
      if (neighbor && (neighbor.ownerId === null || !commanded.has(neighbor.ownerId))) borderIds.add(id)
    }
  }
  const visibleConflicts = world.conflicts.filter(
    (conflict) => conflict.boatId === undefined && (held.some((region) => region.id === conflict.regionId) || borderIds.has(conflict.regionId)),
  )
  const ownBoats = world.boats.filter((boat) => boat.nationId === nationId)
  const waters = new Set<number>()
  for (const boat of ownBoats) {
    if (boat.readyTick !== undefined) continue
    for (const id of world.regions.find((region) => region.id === boat.regionId)?.neighbors ?? []) waters.add(id)
  }
  const borderBoats = afloatBoats(world).filter((boat) => boat.nationId !== nationId && waters.has(boat.regionId))
  const boatConflicts = world.conflicts.flatMap((conflict) => {
    const boat = ownBoats.find((item) => item.id === conflict.boatId)
    if (!boat) return []
    const region = world.regions.find((item) => item.id === boat.regionId)
    return [{ kind: conflict.kind, regionId: boat.regionId, regionName: `${boatName(boat)} off ${region?.name ?? "the coast"}`, intensity: conflict.intensity, boatId: boat.id }]
  })
  return {
    ownBoats: ownBoats.map((boat) => boatSheet(world, boat, true)),
    borderBoats: borderBoats.map((boat) => boatSheet(world, boat, false)),
    tick: world.tick,
    status,
    ownRegions: owned.map((region) => sheet(world, region)),
    vassalRegions: vassalLand.map((region) => sheet(world, region)),
    borderRegions: [...borderIds].sort((a, b) => a - b).map((id) => sheet(world, world.regions.find((region) => region.id === id)!)),
    conflicts: [
      ...visibleConflicts.map((conflict) => ({
        kind: conflict.kind,
        regionId: conflict.regionId,
        regionName: world.regions.find((region) => region.id === conflict.regionId)?.name ?? "unknown",
        intensity: conflict.intensity,
      })),
      ...boatConflicts,
    ],
  }
}

function boatSheet(world: World, boat: Boat, own: boolean): BoatSheet {
  const region = world.regions.find((item) => item.id === boat.regionId)
  const active = own ? world.orders.find((order) => order.status === "active" && order.boatId === boat.id) : undefined
  const riot = boatConflictIntensity(world, boat.id, "riot")
  const bandits = boatConflictIntensity(world, boat.id, "bandits")
  return {
    id: boat.id,
    name: boatName(boat),
    regionId: boat.regionId,
    regionName: region?.name ?? "the coast",
    workers: boat.workers,
    soldiers: boat.soldiers,
    farmers: boat.farmers,
    fishing: fishingWorkers(world, boat.id),
    food: boat.resources.food,
    timber: boat.resources.timber,
    ore: boat.resources.ore,
    stone: boat.resources.stone,
    training: boat.training,
    health: boat.health,
    morale: boat.morale,
    order: active ? boatOrderLine(world, active) : null,
    busy: active !== undefined,
    assembling: boat.readyTick !== undefined,
    ownerName: nationById(world, boat.nationId)?.name ?? boat.nationId,
    unrest: own ? (riot > 0 ? "riot" : bandits > 0 ? "bandits" : null) : null,
  }
}

function boatOrderLine(world: World, order: GameOrder): string {
  const target = world.regions.find((region) => region.id === order.targetRegionId)?.name ?? `region ${order.targetRegionId}`
  const name = `Boat ${order.boatId}`
  if (order.type === "assemble") return world.boats.some((boat) => boat.id === order.boatId && boat.readyTick === undefined) ? `load ${name} at ${target}` : `assemble ${name} at ${target}`
  if (order.type === "fish") return `fish with ${name} off ${target} with ${order.lockedWorkers} workers`
  if (order.type === "quell") return `quell unrest aboard ${name} off ${target} with ${order.lockedSoldiers} soldiers`
  if (order.type === "sail") return `sail ${name} to ${target}`
  return `land ${name} at ${target}`
}

export function formatInfo(info: InfoReport): string {
  const s = info.status
  const lines = [
    `Tick ${info.tick}. ${s.name}. Wealth ${s.wealth}. Skill ${s.skill}. Slots ${s.slotsUsed}/${s.maxActions}. Regions ${s.regions}. Population ${s.population}.`,
    s.alliances.length
      ? `Alliances: ${s.alliances.map((item) => `${item.name} until tick ${item.endsTick}`).join("; ")}.`
      : "Alliances: none.",
    s.wars.length ? `At war with: ${s.wars.map((item) => `${item.name} since tick ${item.sinceTick}`).join("; ")}.` : "At war with: nobody.",
    ...(s.overlord ? [`Vassal of ${s.overlord}: half of your earnings go to them, and you cannot enlist, attack or declare anything.`] : []),
    ...(s.vassals.length ? [`Vassals: ${s.vassals.join(", ")}. You may give orders in their regions.`] : []),
    ...(s.allianceRequests.length
      ? [`Proposals awaiting your answer: ${s.allianceRequests.map((item) => `${item.kind === "peace" ? "peace with" : item.kind === "surrender" ? "the surrender of" : "alliance with"} ${item.fromName} (id ${item.id}${item.kind === "alliance" ? `, ${item.lengthTicks} ticks` : ""}, answer by tick ${item.expiresTick})`).join("; ")}.`]
      : []),
    s.orders.length
      ? `In progress: ${s.orders.map((order) => `${order.text} until tick ${order.resolvesAtTick}`).join(" | ")}.`
      : "In progress: none.",
    "Your regions:",
    ...info.ownRegions.map(formatSheet),
    ...(info.vassalRegions.length ? ["Regions of your vassals:", ...info.vassalRegions.map(formatSheet)] : []),
    "Border regions:",
    ...(info.borderRegions.length ? info.borderRegions.map(formatSheet) : ["none"]),
    "Your boats:",
    ...(info.ownBoats.length ? info.ownBoats.map((boat) => formatBoat(boat)) : ["none"]),
    ...(info.borderBoats.length ? ["Boats beside yours:", ...info.borderBoats.map((boat) => `${formatBoat(boat, false)} Owner ${boat.ownerName}.`)] : []),
    info.conflicts.length
      ? `Conflicts: ${info.conflicts.map((item) => `${item.kind} in ${item.regionName} (region ${item.regionId}) intensity ${item.intensity}`).join("; ")}.`
      : "Conflicts: none.",
  ]
  return lines.join("\n")
}

export function visibleLog(world: World, nationId: string): LogEntry[] {
  return world.log.filter((entry) => entry.audience === "public" || entry.audience === nationId).slice(-80)
}

function sheet(world: World, region: Region): RegionSheet {
  const onJobs = workersOnJobs(world).get(region.id) ?? 0
  const aboard = world.boats.reduce((sum, boat) => sum + (boatPeopleByRegion(world, boat).get(region.id) ?? 0), 0)
  const quelling = world.orders
    .filter((order) => order.status === "active" && order.type === "quell" && order.boatId == null && order.targetRegionId === region.id)
    .reduce((sum, order) => sum + order.lockedSoldiers, 0)
  const owner = region.ownerId ? nationById(world, region.ownerId)?.name ?? region.ownerId : "unclaimed"
  return {
    id: region.id,
    name: region.name,
    terrain: region.terrain,
    owner,
    farmabilityPct: Math.round(region.farmability * 100),
    temperature: Math.round(region.temperature),
    condition: region.condition,
    food: region.resources.food,
    timber: region.resources.timber,
    ore: region.resources.ore,
    stone: region.resources.stone,
    workers: region.workers,
    soldiers: region.soldiers,
    farmers: region.farmers ?? 0,
    harvestFood: FARMER_HARVEST_FOOD,
    harvestEvery: harvestInterval(region.farmers ?? 0) ?? 0,
    harvestIn: Math.max(0, (harvestInterval(region.farmers ?? 0) ?? 0) - (region.farmProgress ?? 0)),
    training: region.training,
    health: region.health,
    morale: region.morale,
    defense: region.defense ?? 0,
    popMax: region.popMax ?? populationOf(region),
    onJobs,
    aboard,
    quelling,
    population: populationOf(region) + onJobs + quelling + aboard,
  }
}

function formatBoat(boat: BoatSheet, showState = true): string {
  const state = boat.assembling ? "being assembled" : boat.order ? `busy: ${boat.order}` : "idle"
  return `${boat.name} off ${boat.regionName} (region ${boat.regionId}),${showState ? ` ${state},` : ""} workers ${boat.workers}${boat.fishing ? ` (+${boat.fishing} fishing)` : ""}, soldiers ${boat.soldiers}, farmers ${boat.farmers}, food ${boat.food}, timber ${boat.timber}, ore ${boat.ore}, stone ${boat.stone}, training ${boat.training}, health ${boat.health}, morale ${boat.morale}${boat.unrest ? `, ${boat.unrest}` : ""}.`
}

function formatSheet(region: RegionSheet): string {
  return `${region.name} (region ${region.id}) ${region.terrain}, owner ${region.owner}, farmability ${region.farmabilityPct}, temperature ${region.temperature}, ${region.condition}, food ${region.food}, timber ${region.timber}, ore ${region.ore}, stone ${region.stone}, workers ${region.workers}, soldiers ${region.soldiers}, farmers ${region.farmers}, training ${region.training}, health ${region.health}, morale ${region.morale}, defense ${region.defense}, population ${region.population}/${region.popMax}${region.onJobs || region.quelling || region.aboard ? ` (including ${[region.onJobs || region.quelling ? `${[region.onJobs ? `${region.onJobs} workers` : "", region.quelling ? `${region.quelling} soldiers` : ""].filter(Boolean).join(" and ")} on orders` : "", region.aboard ? `${region.aboard} aboard boats` : ""].filter(Boolean).join(" and ")})` : ""}.`
}

function orderLine(
  world: World,
  type: string,
  targetRegionId: number,
  fromRegionId: number | null,
  focus: string | null,
  unit: string | null,
  workers: number,
  soldiers: number,
  allyNationId: string | null,
  amount?: number,
  stance?: string,
): string {
  if (type === "declare") {
    const other = allyNationId ? nationById(world, allyNationId)?.name ?? allyNationId : "unknown"
    if (stance === "war") return `declare war on ${other}`
    if (stance === "peace") return `declare peace with ${other}`
    if (stance === "surrender") return `declare surrender to ${other}`
    return `declare alliance with ${other} for ${amount ?? 0} ticks`
  }
  const target = world.regions.find((region) => region.id === targetRegionId)?.name ?? `region ${targetRegionId}`
  if (type === "develop") return `develop ${focus} at ${target} with ${workers} workers`
  if (type === "enlist") return `enlist ${workers} workers at ${target}`
  if (type === "quell") return `quell unrest at ${target} with ${soldiers} soldiers`
  if (type === "settle") return `settle ${workers} workers as farmers at ${target}`
  if (type === "trade") return `trade ${(amount ?? 0) * TRADE_WEALTH_PER_UNIT} wealth for ${amount ?? 0} ${unit} at ${target}`
  if (type === "mine") return `mine ${focus} at ${target} with ${workers} workers`
  if (type === "train" || type === "expand" || type === "bolster") return `${type} ${target} with ${amount ?? 0} ${focus} and ${workers} workers`
  if (type === "move") return `move ${isResource(unit) ? amount ?? 0 : unit === "workers" ? workers : soldiers} ${unit} to ${target}`
  const from = fromRegionId == null ? "" : ` from region ${fromRegionId}`
  return `attack ${target}${from} with ${soldiers} soldiers`
}

export interface EndingView {
  tick: number
  reason: "last-standing" | "all-allied"
  /** True only for the winner's own connection. Nobody else is told who won. */
  won: boolean
}

export function endingFor(world: World, nationId: string | null): EndingView | null {
  const over = world.gameOver
  if (!over) return null
  return { tick: over.tick, reason: over.reason, won: nationId !== null && nationId === over.winnerNationId }
}
