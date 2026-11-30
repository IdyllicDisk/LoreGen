import { TRADE_WEALTH_PER_UNIT, slotLimit, strengthAfterDecline } from "./formulas.js"
import { nationById } from "./map.js"
import { nationSize, slotsUsed, strengthIfAccepted } from "./orders.js"
import { isResource } from "./types.js"
import type { LogEntry, Region, World } from "./types.js"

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
}

export interface OrderView {
  id: string
  text: string
  resolvesAtTick: number
}

export interface StatusView {
  nationId: string
  name: string
  color: string
  wealth: number
  skill: number
  maxActions: number
  slotsUsed: number
  regions: number
  population: number
  orders: OrderView[]
  alliances: { name: string; strength: number }[]
  /** Proposals waiting for this nation's answer, with what each answer would do to the alliance strength. */
  allianceRequests: AllianceRequestView[]
  /** Proposals this nation has made that are still waiting for an answer. */
  proposals: { toName: string; expiresTick: number }[]
}

export interface AllianceRequestView {
  id: string
  fromName: string
  fromRegions: number
  fromWealth: number
  expiresTick: number
  /** Current alliance strength with the proposer, or null when there is no alliance yet. */
  strength: number | null
  ifAccepted: number
  /** Strength after declining; 0 means the alliance would end. Null when there is no alliance to lower. */
  ifDeclined: number | null
}

export interface InfoReport {
  tick: number
  status: StatusView
  ownRegions: RegionSheet[]
  borderRegions: RegionSheet[]
  conflicts: { kind: string; regionId: number; regionName: string; intensity: number }[]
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
  training: number
  health: number
  morale: number
  defense: number
  popMax: number
}

export function publicMap(world: World): { regions: RegionPublic[]; nations: { id: string; name: string; color: string; isBot: boolean }[] } {
  return {
    nations: world.nations.map((nation) => ({
      id: nation.id,
      name: nation.name,
      color: nation.color,
      isBot: nation.isBot,
    })),
    regions: world.regions.map((region) => {
      const owner = region.ownerId ? nationById(world, region.ownerId) : undefined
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
      }
    }),
  }
}

export function statusFor(world: World, nationId: string): StatusView | null {
  const nation = nationById(world, nationId)
  if (!nation) return null
  const size = nationSize(world, nationId)
  return {
    nationId: nation.id,
    name: nation.name,
    color: nation.color,
    wealth: nation.wealth,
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
        text: orderLine(world, order.type, order.targetRegionId, order.fromRegionId, order.focus, order.unit, order.lockedWorkers, order.lockedSoldiers, order.allyNationId, order.amount),
      })),
    alliances: nation.alliances.map((item) => ({
      name: nationById(world, item.nationId)?.name ?? item.nationId,
      strength: item.strength,
    })),
    allianceRequests: world.allianceRequests
      .filter((request) => request.status === "pending" && request.toNationId === nationId)
      .flatMap((request) => {
        const from = nationById(world, request.fromNationId)
        if (!from) return []
        const current = nation.alliances.find((item) => item.nationId === from.id)?.strength ?? null
        return [
          {
            id: request.id,
            fromName: from.name,
            fromRegions: nationSize(world, from.id).regions,
            fromWealth: from.wealth,
            expiresTick: request.expiresTick,
            strength: current,
            ifAccepted: strengthIfAccepted(world, from, nation),
            ifDeclined: current === null ? null : strengthAfterDecline(current),
          },
        ]
      }),
    proposals: world.allianceRequests
      .filter((request) => request.status === "pending" && request.fromNationId === nationId)
      .map((request) => ({ toName: nationById(world, request.toNationId)?.name ?? request.toNationId, expiresTick: request.expiresTick })),
  }
}

export function buildInfo(world: World, nationId: string): InfoReport | null {
  const status = statusFor(world, nationId)
  if (!status) return null
  const owned = world.regions.filter((region) => region.ownerId === nationId)
  const borderIds = new Set<number>()
  for (const region of owned) {
    for (const id of region.neighbors) {
      const neighbor = world.regions.find((item) => item.id === id)
      if (neighbor && neighbor.ownerId !== nationId) borderIds.add(id)
    }
  }
  const visibleConflicts = world.conflicts.filter((conflict) => {
    if (owned.some((region) => region.id === conflict.regionId) || borderIds.has(conflict.regionId)) return true
    return conflict.attackerId === nationId || conflict.defenderId === nationId
  })
  return {
    tick: world.tick,
    status,
    ownRegions: owned.map((region) => sheet(world, region)),
    borderRegions: [...borderIds].sort((a, b) => a - b).map((id) => sheet(world, world.regions.find((region) => region.id === id)!)),
    conflicts: visibleConflicts.map((conflict) => ({
      kind: conflict.kind,
      regionId: conflict.regionId,
      regionName: world.regions.find((region) => region.id === conflict.regionId)?.name ?? "unknown",
      intensity: conflict.intensity,
    })),
  }
}

export function formatInfo(info: InfoReport): string {
  const s = info.status
  const lines = [
    `Tick ${info.tick}. ${s.name}. Wealth ${s.wealth}. Skill ${s.skill}. Slots ${s.slotsUsed}/${s.maxActions}. Regions ${s.regions}. Population ${s.population}.`,
    s.alliances.length
      ? `Alliances: ${s.alliances.map((item) => `${item.name} strength ${item.strength}`).join("; ")}.`
      : "Alliances: none.",
    ...(s.allianceRequests.length
      ? [`Alliance proposals awaiting your answer: ${s.allianceRequests.map((item) => `${item.fromName} (id ${item.id}, until tick ${item.expiresTick})`).join("; ")}.`]
      : []),
    s.orders.length
      ? `In progress: ${s.orders.map((order) => `${order.text} until tick ${order.resolvesAtTick}`).join(" | ")}.`
      : "In progress: none.",
    "Your regions:",
    ...info.ownRegions.map(formatSheet),
    "Border regions:",
    ...(info.borderRegions.length ? info.borderRegions.map(formatSheet) : ["none"]),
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
    training: region.training,
    health: region.health,
    morale: region.morale,
    defense: region.defense ?? 0,
    popMax: region.popMax ?? region.workers + region.soldiers,
  }
}

function formatSheet(region: RegionSheet): string {
  return `${region.name} (region ${region.id}) ${region.terrain}, owner ${region.owner}, farmability ${region.farmabilityPct}, temperature ${region.temperature}, ${region.condition}, food ${region.food}, timber ${region.timber}, ore ${region.ore}, stone ${region.stone}, workers ${region.workers}, soldiers ${region.soldiers}, training ${region.training}, health ${region.health}, morale ${region.morale}, defense ${region.defense}, population ${region.workers + region.soldiers}/${region.popMax}.`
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
): string {
  if (type === "alliance") return `alliance with ${allyNationId ? nationById(world, allyNationId)?.name ?? allyNationId : "unknown"}`
  const target = world.regions.find((region) => region.id === targetRegionId)?.name ?? `region ${targetRegionId}`
  if (type === "develop") return `develop ${focus} at ${target} with ${workers} workers`
  if (type === "enlist") return `enlist ${workers} workers at ${target}`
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
