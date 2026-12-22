// How bot governments decide, from the world-map version of the game. Each tick, every bot with a free action slot lists
// what it could do (farm, mine, sell goods, enlist, train, fortify, expand, settle farmers, quell unrest, ship food,
// materials and soldiers, attack, seek allies), scores each by its personality and its situation, and places the best
// order the rules accept. Bots play by the same rules as players: everything goes through acceptOrder.

import { BOT_ALLIANCE_TICKS, HERO_START_POWER, POP_MAX_CAP, WAR_MORALE_PENALTY, QUELL_SURE_SOLDIERS, battleOutcome, farmQuality, foodUpkeep, mineYieldRaw, movementCost, populationOf, slotLimit } from "../formulas.js"
import { heroStandingIn } from "../abilities.js"
import { acceptOrder, allianceBlockReason, atWar, peaceBlockReason, reservedHeadcount, slotsUsed, warCooldownReason } from "../orders.js"
import { hashRandom } from "../rng.js"
import type { Material, Nation, OrderDraft, Region, World } from "../types.js"
import { interventionThreshold, mixProfiles, type Personality } from "./personality.js"
import { ensureBotMemory, governmentOf, observeInvasions, regionalOf } from "./state.js"
import { setBotTaxes } from "./taxes.js"

export interface Candidate {
  draft: OrderDraft
  score: number
  reason: string
}

const MATERIALS: readonly Material[] = ["timber", "ore", "stone"]

/** Food a region wants in store: more for governments that value food security. */
const foodNeed = (region: Region, p: Personality): number => Math.max(3, Math.ceil(foodUpkeep(populationOf(region)) * (5 + 10 * p.foodSecurity)))

/** Distinct victims matter more than repeated attacks on one country. Self-defence is independent of the intervention threshold. */
export function threatAssessment(world: World, nation: Nation, enemy: string, p: Personality) {
  const incidents = world.botMemory?.incidents.filter((incident) => incident.attacker === enemy) ?? []
  // A declaration of war on us is an aggression too, even before any soldier marches.
  const declared = world.wars.some((war) => war.declaredBy === enemy && (war.a === nation.id || war.b === nation.id))
  const own = declared || incidents.some((incident) => incident.victim === nation.id && !incident.response)
  const allied = incidents.some((incident) => !incident.response && nation.alliances.some((alliance) => alliance.nationId === incident.victim))
  const victims = new Set(
    incidents.filter((incident) => !incident.response && incident.victim !== nation.id && (incident.vulnerable || p.protection > 0.55)).map((incident) => incident.victim),
  ).size
  // Justified responses do not count against the aggressor's reputation.
  return { own, allied, victims, intervene: victims >= interventionThreshold(p), threshold: interventionThreshold(p) }
}

/** Everything a bot might do this tick, best first. Pure: nothing is changed. */
export function candidatesFor(world: World, nation: Nation): Candidate[] {
  const memory = ensureBotMemory(world)
  const gov = governmentOf(world, nation.id)
  const byId = new Map(world.regions.map((region) => [region.id, region]))
  const owned = world.regions.filter((region) => region.ownerId === nation.id)
  const active = world.orders.filter((order) => order.status === "active")
  const ownOrders = active.filter((order) => order.nationId === nation.id)
  const head = reservedHeadcount(world)
  const out: Candidate[] = []
  const add = (draft: OrderDraft, score: number, reason: string): void => {
    if (!Number.isFinite(score) || score <= 0) return
    const key = `${nation.id}:${draft.type}:${draft.stance ?? ""}:${draft.targetRegionId}:${draft.fromRegionId ?? ""}:${draft.focus ?? draft.unit ?? draft.allyNationId ?? ""}`
    const noise = (hashRandom(world.seed, world.tick, `complex:choice:${key}`) - 0.5) * (4 + 12 * gov.adaptability)
    out.push({ draft, score: score + noise, reason })
  }
  const local = (region: Region): Personality => mixProfiles(gov, regionalOf(world, region))
  const busy = (region: Region, type: string, focus?: string): boolean =>
    ownOrders.some((order) => order.targetRegionId === region.id && order.type === type && (focus === undefined || order.focus === focus))
  const declaring = (otherId: string, stance: string): boolean =>
    ownOrders.some((order) => order.type === "declare" && order.allyNationId === otherId && order.stance === stance)
  /** The best reason found this tick to go to war with each neighbour: its land is only open to attack once war is declared. */
  const warAims = new Map<string, { score: number; reason: string }>()
  const inbound = (region: Region, unit: string): boolean => ownOrders.some((order) => order.type === "move" && order.targetRegionId === region.id && order.unit === unit)
  const front = new Set(
    owned.flatMap((region) => region.neighbors.map((id) => byId.get(id)?.ownerId).filter((owner): owner is string => !!owner && owner !== nation.id)),
  )
  const threat = new Map([...front].map((id) => [id, threatAssessment(world, nation, id, gov)]))
  const danger = (region: Region): number => {
    const attacking = active
      .filter((order) => order.type === "attack" && order.targetRegionId === region.id && order.nationId !== nation.id)
      .reduce((sum, order) => sum + order.lockedSoldiers, 0)
    const threatening = region.neighbors
      .map((id) => byId.get(id))
      .filter((other): other is Region => !!other && !!other.ownerId && other.ownerId !== nation.id)
      .filter((other) => threat.get(other.ownerId!)?.own || threat.get(other.ownerId!)?.intervene || atWar(world, nation.id, other.ownerId!))
      .reduce((sum, other) => sum + other.soldiers, 0)
    return attacking * 2 + threatening * 0.5
  }

  for (const r of owned) {
    const p = local(r)
    const risk = danger(r)
    const food = foodNeed(r, p)
    const short = Math.max(0, food - r.resources.food)
    const workers = Math.min(r.workers, Math.max(1, Math.ceil(r.workers * (0.25 + 0.45 * p.mobilization))))
    const hunger = r.resources.food <= foodUpkeep(populationOf(r)) * 2 && world.populationGrowth !== false
    const total = populationOf(r) + (head.get(r.id) ?? 0)
    const reserve = Math.max(0, Math.floor(total * (0.08 + 0.25 * p.reserves + 0.12 * p.caution)))
    const farmWorkers = Math.min(r.workers, Math.max(workers, Math.ceil(r.workers * 0.65)))

    // Unrest: send soldiers against bandits and riots. Ten or more cannot fail.
    const unrest = world.conflicts
      .filter((conflict) => conflict.boatId === undefined && conflict.regionId === r.id && (conflict.kind === "bandits" || conflict.kind === "riot"))
      .reduce((most, conflict) => Math.max(most, conflict.intensity), 0)
    if (unrest > 0 && r.soldiers > 0 && !busy(r, "quell")) {
      const soldiers = Math.min(QUELL_SURE_SOLDIERS, Math.max(1, r.soldiers - Math.ceil(risk)))
      add({ type: "quell", targetRegionId: r.id, soldiers }, 20 + unrest * 1.2 + 15 * p.discipline + soldiers * 2, "restore order")
    }

    if (r.workers > 0) {
      if (!busy(r, "develop", "farm")) {
        add(
          { type: "develop", targetRegionId: r.id, focus: "farm", workers: farmWorkers },
          (hunger ? 145 : 0) + short * 5 + 15 * p.agriculture + farmQuality(r.farmability, r.temperature) * 0.18 + (nation.wealth < 45 ? 20 * p.commerce : 0) - Math.max(0, r.resources.food - food) * 1.8,
          "food and harvest",
        )
      }
      if (!hunger || r.resources.food > 0) {
        for (const m of MATERIALS) {
          const special = m === "timber" ? p.forestry : m === "ore" ? p.metallurgy : p.masonry
          const desired = 12 + Math.round(22 * special + 12 * p.mining)
          if (!busy(r, "mine", m) && r.resources[m] < desired && mineYieldRaw(workers, r.terrain, m, 0) > 0) {
            add({ type: "mine", targetRegionId: r.id, focus: m, workers }, 12 + 25 * p.mining + 20 * special + (desired - r.resources[m]) * 0.9 - 15 * p.commerce, "build material reserves")
          }
          if (!busy(r, "develop", m) && r.resources[m] > 8 && nation.wealth < 60 + 70 * p.commerce) {
            add({ type: "develop", targetRegionId: r.id, focus: m, workers }, 8 + 38 * p.commerce + 14 * special + Math.max(0, 60 - nation.wealth) * 0.5, "earn treasury income")
          }
        }
        const goal = Math.max(0, Math.ceil(total * (0.12 + 0.33 * p.militarism + 0.12 * p.deterrence + 0.1 * p.aggression)))
        const recruits = Math.min(Math.max(0, r.workers - Math.max(1, reserve)), Math.max(0, goal - r.soldiers + Math.min(4, Math.ceil(risk))), Math.max(1, Math.ceil(workers * 0.6)))
        if (recruits > 0 && !busy(r, "enlist")) {
          add({ type: "enlist", targetRegionId: r.id, workers: recruits }, 12 + 32 * p.militarism + 20 * p.deterrence + Math.min(80, risk * 8) + 12 * p.aggression, "mobilize forces")
        }
        // Farmers give a steady harvest whatever the weather: agricultural governments settle more of their people.
        const farmerGoal = Math.ceil(total * (0.08 + 0.22 * p.agriculture))
        const settlers = Math.min(Math.max(0, r.workers - Math.max(1, reserve)), Math.max(0, farmerGoal - r.farmers), Math.max(1, Math.ceil(workers * 0.5)))
        if (settlers > 0 && !busy(r, "settle")) {
          add({ type: "settle", targetRegionId: r.id, workers: settlers }, 10 + 30 * p.agriculture + 20 * p.foodSecurity + short * 3, "settle farmers")
        }
        const improve = (type: "train" | "expand" | "bolster", m: Material, cap: number, current: number, score: number): void => {
          const amount = Math.min(r.resources[m], Math.max(0, cap - current), Math.max(2, Math.ceil(workers * (2 + 2 * p.patience))))
          if (amount > 0 && !busy(r, type)) add({ type, targetRegionId: r.id, workers, amount }, score, type)
        }
        if (r.soldiers > 0) improve("train", "ore", Math.round(30 + 70 * p.discipline), r.training, 15 + 38 * p.discipline + Math.min(45, risk * 5) + r.soldiers * 1.5 - r.training * 0.25)
        improve("bolster", "stone", Math.round(15 + 85 * p.fortification), r.defense, 8 + 45 * p.fortification + Math.min(75, risk * 8) + p.caution * 12 - r.defense * 0.25)
        if (r.resources.food >= food && total >= r.popMax * 0.75) {
          improve("expand", "timber", Math.min(POP_MAX_CAP, r.popMax + Math.max(1, Math.ceil(total * 0.3))), r.popMax, 12 + 45 * p.growth + 15 * p.patience - r.popMax * 0.2)
        }
      }
    }

    // Supply and reinforcements use owned routes only. Never duplicate an incoming shipment.
    for (const d of owned) {
      if (d.id === r.id || movementCost(world.regions, d.id, r.id, nation.id, false) == null) continue
      if (short > 0 && !inbound(r, "food")) {
        const amount = Math.min(short, Math.max(0, d.resources.food - foodNeed(d, local(d))))
        if (amount > 0) add({ type: "move", fromRegionId: d.id, targetRegionId: r.id, unit: "food", amount }, (hunger ? 135 : 0) + short * 5 + 30 * p.logistics, "supply hungry region")
      }
      if (risk > 0 && !inbound(r, "soldiers")) {
        const amount = Math.min(Math.max(0, d.soldiers - Math.ceil(danger(d) + 1)), Math.max(0, r.popMax - total), Math.ceil(risk))
        if (amount > 0) add({ type: "move", fromRegionId: d.id, targetRegionId: r.id, unit: "soldiers", soldiers: amount }, 40 + Math.min(80, risk * 9) + 30 * p.logistics, "reinforce threatened frontier")
      }
      if (p.logistics > 0.35) {
        for (const m of MATERIALS) {
          if (r.resources[m] < 8 && d.resources[m] > 20 && !inbound(r, m)) {
            add({ type: "move", fromRegionId: d.id, targetRegionId: r.id, unit: m, amount: Math.min(12, d.resources[m] - 20) }, 12 + 32 * p.logistics + 15 * p.growth, "redistribute materials")
          }
        }
      }
    }

    // Consider every reachable border, with one attack per target and an actual battle estimate.
    for (const targetId of r.neighbors) {
      const t = byId.get(targetId)
      if (!t || t.ownerId === nation.id || (!t.ownerId && memory.reserved.includes(t.id)) || ownOrders.some((order) => order.type === "attack" && order.targetRegionId === t.id)) continue
      const enemy = t.ownerId
      const relation = enemy ? threat.get(enemy) : undefined
      const ally = enemy ? nation.alliances.some((alliance) => alliance.nationId === enemy) : false
      const defending = !!relation?.own
      const helping = !!relation?.allied && p.loyalty > 0.4
      const intervention = !!relation?.intervene && gov.protection > 0.15
      if (ally && !defending && (p.honor > 0.3 || p.loyalty > 0.3)) continue
      if (!defending && !helping && !intervention && enemy && gov.aggression < 0.42) continue
      const sea = (r.seaNeighbors ?? []).includes(t.id)
      const left = Math.max(0, Math.floor(r.soldiers * (0.15 + 0.45 * p.reserves + 0.15 * p.caution)) + (risk > 0 ? 1 : 0))
      // Leave room for the conquered region's people to keep growing.
      const occupied = populationOf(t) + (head.get(t.id) ?? 0)
      const possibleBirths = world.populationGrowth !== false && t.ownerId && t.resources.food > 0 ? Math.max(0, t.popMax - occupied) : 0
      const room = Math.max(0, t.popMax - t.workers - t.farmers - (head.get(t.id) ?? 0) - possibleBirths)
      // Whether a war is worth declaring is judged on the whole force at hand; the room left for the conquered people
      // only limits an actual attack.
      const warNeeded = !!enemy && !atWar(world, nation.id, enemy)
      const send = Math.min(Math.max(0, r.soldiers - left), warNeeded ? Infinity : Math.max(0, room))
      if (send <= 0 || hunger) continue
      const b = battleOutcome({
        attackers: send,
        attackerTraining: r.training,
        attackerHealth: r.health,
        attackerMorale: r.morale,
        defenders: t.soldiers,
        defenderTraining: t.training,
        defenderHealth: t.health,
        defenderMorale: t.morale,
        terrain: t.terrain,
        weather: t.condition,
        defense: t.defense,
        // Anyone beside the region can see that a hero is there, but not how strong it is.
        defenderHero: heroStandingIn(world, t.id) ? HERO_START_POWER : 0,
      })
      const ratio = b.attackerPower / Math.max(1, b.defenderPower)
      if (!b.success || ratio < 1.05 + p.caution * 0.7 - p.courage * 0.12) continue
      const conquest = 35 * p.aggression + 25 * p.expansion + 20 * p.opportunism + Math.min(18, (ratio - 1) * 8) - 18 * p.honor - 15 * p.isolation
      const defence = (defending ? 65 + 35 * p.vengeance : 0) + (helping ? 40 + 35 * p.loyalty : 0) + (intervention ? 50 + 45 * p.protection + 10 * p.intervention : 0)
      const score = conquest + defence + 10 * p.initiative + (sea ? 18 * p.seaPower - 10 : 0) - b.attackerLosses * 5 - Math.min(35, risk * 4) - 15 * p.caution
      const reason = defending ? "retaliation" : helping ? "defend ally" : intervention ? "intervene against aggressor" : "expansion"
      if (enemy && warNeeded) {
        // Another nation's land needs a war first. Going to war costs morale everywhere, and honour weighs against it.
        if (declaring(enemy, "war") || warCooldownReason(world, nation.id, enemy)) continue
        // A war opens all of the enemy's land, not one region, so ambitious governments value it above a single attack.
        const betrayal = nation.alliances.some((alliance) => alliance.nationId === enemy) ? WAR_MORALE_PENALTY * (1 + owned.length * 0.15) : 0
        const cost = betrayal + 20 * p.honor + 15 * p.caution - 15 * p.vengeance - (defending ? 25 : 0)
        const aim = score + 30 * gov.aggression + 15 * gov.expansion - cost
        if (aim > (warAims.get(enemy)?.score ?? -Infinity)) warAims.set(enemy, { score: aim, reason })
        continue
      }
      add({ type: "attack", fromRegionId: r.id, targetRegionId: t.id, soldiers: send }, score, reason)
    }
  }

  for (const [enemy, aim] of warAims) add({ type: "declare", stance: "war", targetRegionId: -1, allyNationId: enemy }, aim.score, `war: ${aim.reason}`)

  // Peace: a war that is going badly, has dragged on, or was never wanted is ended if the other side will have it.
  for (const war of world.wars) {
    if (war.a !== nation.id && war.b !== nation.id) continue
    const enemy = war.a === nation.id ? war.b : war.a
    if (declaring(enemy, "peace") || peaceBlockReason(world, nation.id, enemy)) continue
    const theirs = world.regions.filter((region) => region.ownerId === enemy && region.neighbors.some((id) => byId.get(id)?.ownerId === nation.id)).reduce((sum, region) => sum + region.soldiers, 0)
    const ours = owned.reduce((sum, region) => sum + region.soldiers, 0)
    const marching = ownOrders.some((order) => order.type === "attack" && byId.get(order.targetRegionId)?.ownerId === enemy)
    const wronged = war.declaredBy === enemy ? 25 * gov.vengeance : 0
    const losing = theirs > ours * 1.5 ? 40 : 0
    const weary = Math.min(30, (world.tick - war.startedTick) / 8)
    const score = 8 + 30 * gov.trust + 20 * gov.caution + 12 * gov.patience - 30 * gov.aggression - wronged + losing + weary - (marching ? 30 : 0)
    add({ type: "declare", stance: "peace", targetRegionId: -1, allyNationId: enemy }, score, "peace")
  }

  // Diplomatic containment: ally with independent neighbours that are not currently attacking us. During a war too,
  // since an alliance ends it.
  for (const id of front) {
    const other = world.nations.find((item) => item.id === id)
    if (!other || declaring(id, "alliance") || threat.get(id)?.own) continue
    if (allianceBlockReason(world, nation.id, id)) continue
    const theirLands = world.regions.filter((region) => region.ownerId === id)
    const commonEnemy = [...threat.entries()].some(
      ([enemy, t]) => enemy !== id && (t.intervene || t.own) && theirLands.some((region) => region.neighbors.some((n) => byId.get(n)?.ownerId === enemy)),
    )
    if (threat.get(id)?.intervene && gov.protection > 0.5) continue
    add(
      { type: "declare", stance: "alliance", targetRegionId: -1, allyNationId: id, ticks: BOT_ALLIANCE_TICKS },
      10 + 25 * gov.coalition + 20 * gov.trust + 12 * gov.loyalty - 30 * gov.isolation - 15 * gov.aggression + (commonEnemy ? 45 * gov.intervention : 0),
      "diplomacy",
    )
  }
  return out.sort((a, b) => b.score - a.score)
}

/** The order a bot would place now, if any: its best-scoring candidate above its patience threshold. */
export function botIntent(world: World, nationId: string): OrderDraft | null {
  const nation = world.nations.find((item) => item.id === nationId)
  if (!nation) return null
  const p = governmentOf(world, nation.id)
  const best = candidatesFor(world, nation)[0]
  return best && best.score >= threshold(p) ? best.draft : null
}

function threshold(p: Personality): number {
  return 12 + 12 * p.patience - 8 * p.initiative
}

/** One order per bot per tick, at most, placed through the same rules as a player's. */
export function issueBotOrders(world: World): void {
  ensureBotMemory(world)
  observeInvasions(world)
  setBotTaxes(world)
  // A seeded rotating initiative, so low region ids never always move first.
  const bots = world.nations
    .filter((nation) => nation.isBot)
    .sort((a, b) => hashRandom(world.seed, world.tick, `complex:initiative:${a.id}`) - hashRandom(world.seed, world.tick, `complex:initiative:${b.id}`) || a.id.localeCompare(b.id))
  for (const nation of bots) {
    if (slotsUsed(world, nation.id) >= slotLimit(nation.skill)) continue
    if (!world.regions.some((region) => region.ownerId === nation.id)) continue
    const p = governmentOf(world, nation.id)
    // Try lower-ranked alternatives if a proposed order is refused. A single accepted order per tick.
    for (const candidate of candidatesFor(world, nation)) {
      if (candidate.score < threshold(p)) break
      const accepted = acceptOrder(world, nation.id, candidate.draft)
      if (accepted.ok) {
        if (candidate.draft.type === "attack") observeInvasions(world, candidate.reason !== "expansion" ? accepted.order.id : undefined)
        break
      }
    }
  }
  observeInvasions(world)
}
