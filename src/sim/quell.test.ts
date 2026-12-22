import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, advanceTick, claimNation, createWorld, buildInfo, formatInfo, nationSize, reservedHeadcount, slotLimit } from "./index.js"
import { ASSEMBLE_TICKS, QUELL_INTENSITY_MAX, QUELL_INTENSITY_MIN, QUELL_MORALE_MAX, QUELL_MORALE_MIN, quellDurationTicks, quellSuccessChance } from "./formulas.js"
import { pressureBoatConflict } from "./boats.js"
import { applyEnvironment } from "./environment.js"
import { CONFLICT_INTENSITY_MAX } from "./formulas.js"
import { normalizeWorld } from "./map.js"
import { parseCommand } from "../model/parse.js"
import type { Nation, Region, World } from "./index.js"
import type { Boat } from "./types.js"

function quietWorld(): World {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
  for (const region of world.regions) {
    region.popMax = Math.max(1, region.popMax - region.farmers)
    region.farmers = 0
  }
  return world
}

function realm(): { world: World; nation: Nation; home: Region } {
  const world = quietWorld()
  const result = claimNation(world, "Calm Realm")
  assert.ok(result.ok)
  const home = world.regions.find((region) => region.ownerId === result.nation.id)!
  home.terrain = "coast"
  Object.assign(home, { workers: 40, soldiers: 12, morale: 60, health: 60, popMax: 300 })
  home.resources = { food: 400, timber: 40, ore: 20, stone: 20 }
  return { world, nation: result.nation, home }
}

let counter = 1000
function trouble(world: World, kind: "bandits" | "riot", regionId: number, intensity: number, boatId?: number) {
  const conflict = { id: `c${counter++}`, kind, regionId, intensity, ...(boatId !== undefined ? { boatId } : {}) }
  world.conflicts.push(conflict)
  return conflict
}

function runUntil(world: World, order: { resolvesAtTick: number }): void {
  while (world.tick < order.resolvesAtTick) advanceTick(world)
}

function floatBoat(world: World, nation: Nation, home: Region): Boat {
  const made = acceptOrder(world, nation.id, { type: "assemble", targetRegionId: home.id, workers: 6, soldiers: 12, cargo: { food: 60 } })
  assert.ok(made.ok, made.ok ? "" : made.message)
  for (let i = 0; i < ASSEMBLE_TICKS; i++) advanceTick(world)
  return world.boats[world.boats.length - 1]!
}

test("quell sends soldiers away, then cuts every bandit and riot intensity in the region by the same 8 to 28 and costs 1 to 4 morale", () => {
  const { world, nation, home } = realm()
  const bandits = trouble(world, "bandits", home.id, 60)
  const riot = trouble(world, "riot", home.id, 50)
  const elsewhere = trouble(world, "bandits", home.id + 1, 60)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 10 })
  assert.ok(order.ok, order.ok ? "" : order.message)
  assert.equal(home.soldiers, 2, "the soldiers leave the garrison")
  assert.equal(order.order.lockedSoldiers, 10)
  assert.equal(order.order.duration, quellDurationTicks(10))
  assert.equal(order.order.duration, 2)
  assert.equal(nationSize(world, nation.id).population, 40 + 12, "the soldiers still count towards the nation")
  assert.equal(reservedHeadcount(world).get(home.id), 10, "their room stays reserved")

  const info = buildInfo(world, nation.id)!
  assert.match(info.status.orders[0]!.text, /quell unrest at .* with 10 soldiers/)
  assert.equal(info.ownRegions[0]!.population, 40 + 12, "the region card still counts them")
  assert.match(formatInfo(info), /including 10 soldiers on orders/)

  const morale = home.morale
  runUntil(world, order.order)
  assert.equal(order.order.status, "resolved")
  assert.equal(home.soldiers, 12, "every soldier comes home")
  const cutBandits = 60 - bandits.intensity
  const cutRiot = 50 - riot.intensity
  assert.equal(cutBandits, cutRiot, "one roll applies to each conflict")
  assert.ok(cutBandits >= QUELL_INTENSITY_MIN && cutBandits <= QUELL_INTENSITY_MAX, `cut ${cutBandits}`)
  const lost = morale - home.morale
  assert.ok(lost >= QUELL_MORALE_MIN && lost <= QUELL_MORALE_MAX, `morale ${lost}`)
  assert.equal(elsewhere.intensity, 60, "another region's trouble is not touched")
  assert.ok(world.log.some((entry) => entry.audience === nation.id && entry.text.startsWith("Quelled unrest at")))
  assert.ok(!world.log.some((entry) => entry.audience === "public" && entry.text.startsWith("Quelled")), "it is private to the nation")
})

test("the cut spans the whole 8 to 28 range, and so does the morale cost", () => {
  const cuts = new Set<number>()
  const costs = new Set<number>()
  for (let seed = 1; seed <= 200; seed++) {
    const { world, nation, home } = realm()
    world.seed = seed * 31
    const conflict = trouble(world, "bandits", home.id, 90)
    const before = home.morale
    const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 10 })
    assert.ok(order.ok)
    runUntil(world, order.order)
    cuts.add(90 - conflict.intensity)
    costs.add(before - home.morale)
  }
  assert.equal(Math.min(...cuts), QUELL_INTENSITY_MIN)
  assert.equal(Math.max(...cuts), QUELL_INTENSITY_MAX)
  assert.deepEqual([...costs].sort((a, b) => a - b), [1, 2, 3, 4])
})

test("a conflict cut to nothing is gone at once, and cannot steal again", () => {
  const { world, nation, home } = realm()
  home.resources.food = 100
  const conflict = trouble(world, "bandits", home.id, 8)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 10 })
  assert.ok(order.ok)
  runUntil(world, order.order)
  assert.ok(!world.conflicts.includes(conflict), "intensity 8 is always wiped out by a cut of at least 8")
  assert.match(world.log.filter((entry) => entry.audience === nation.id).at(-1)!.text, /The unrest is over/)
})

test("quell takes one tick per 5 soldiers, never under 2, and the number does not change the result", () => {
  assert.deepEqual([1, 5, 6, 10, 11, 30].map(quellDurationTicks), [2, 2, 2, 2, 3, 6])
  const { world, nation, home } = realm()
  home.soldiers = 30
  trouble(world, "riot", home.id, 40)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 30 })
  assert.ok(order.ok)
  assert.equal(order.order.duration, 6)
  assert.equal(order.order.resolvesAtTick - order.order.startedTick, 6)
})

test("quell is refused without soldiers, without unrest, in land that is not yours, or with no free slot", () => {
  const { world, nation, home } = realm()
  const refused = (draft: Parameters<typeof acceptOrder>[2], pattern: RegExp) => {
    const result = acceptOrder(world, nation.id, draft)
    assert.equal(result.ok, false)
    assert.match(result.ok ? "" : result.message, pattern)
  }
  refused({ type: "quell", targetRegionId: home.id, soldiers: 3 }, /no bandits or riot/)
  trouble(world, "bandits", home.id, 30)
  refused({ type: "quell", targetRegionId: home.id, soldiers: 0 }, /at least 1 soldier/)
  refused({ type: "quell", targetRegionId: home.id, soldiers: 1.5 }, /at least 1 soldier/)
  refused({ type: "quell", targetRegionId: home.id }, /at least 1 soldier/)
  refused({ type: "quell", targetRegionId: home.id, soldiers: 13 }, /has 12 idle soldiers, not 13/)
  const stranger = world.regions.find((region) => region.ownerId === null)!
  trouble(world, "riot", stranger.id, 30)
  refused({ type: "quell", targetRegionId: stranger.id, soldiers: 1 }, /not yours/)
  refused({ type: "quell", targetRegionId: 9999, soldiers: 1 }, /Unknown region/)
  assert.equal(home.soldiers, 12, "refused orders take nobody")

  const limit = slotLimit(nation.skill)
  for (let i = 0; i < limit; i++) assert.ok(acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 1 }).ok)
  refused({ type: "quell", targetRegionId: home.id, soldiers: 1 }, /No free action slot/)
})

test("if the trouble ends before the soldiers arrive, they come back at no cost", () => {
  const { world, nation, home } = realm()
  const conflict = trouble(world, "riot", home.id, 40)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 3 })
  assert.ok(order.ok)
  world.conflicts = world.conflicts.filter((item) => item !== conflict)
  const morale = home.morale
  runUntil(world, order.order)
  assert.equal(order.order.status, "resolved")
  assert.equal(home.soldiers, 12)
  assert.equal(home.morale, morale, "nothing was quelled, so nothing is paid")
  assert.match(world.log.filter((entry) => entry.audience === nation.id).at(-1)!.text, /no bandits or riot were left. 3 soldiers came back/)
})

test("soldiers quelling are lost if their region falls, and the order ends at once", () => {
  const { world, nation, home } = realm()
  trouble(world, "bandits", home.id, 40)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 5 })
  assert.ok(order.ok)
  home.ownerId = null
  advanceTick(world)
  assert.equal(order.order.status, "interrupted")
  assert.equal(order.order.lockedSoldiers, 0)
  assert.ok(world.log.some((entry) => entry.audience === nation.id && /^Quell at .* interrupted\. Soldiers lost 5\./.test(entry.text)))
})

test("soldiers quelling can be hurt where they work, and an order with none left ends", () => {
  const { world, nation, home } = realm()
  trouble(world, "bandits", home.id, 40)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 1 })
  assert.ok(order.ok)
  order.order.lockedSoldiers = 0
  advanceTick(world)
  assert.equal(order.order.status, "interrupted")
  assert.equal(world.orders.filter((item) => item.status === "active").length, 0, "the slot is free again")
})

test("quell works aboard a boat: its soldiers go, only its own trouble is cut, and they eat while away", () => {
  const { world, nation, home } = realm()
  home.soldiers = 12
  const boat = floatBoat(world, nation, home)
  const aboard = trouble(world, "riot", -1, 70, boat.id)
  const ashore = trouble(world, "bandits", home.id, 70)
  const missing = acceptOrder(world, nation.id, { type: "quell", targetRegionId: -1, boatId: boat.id, soldiers: 13 })
  assert.equal(missing.ok, false)
  assert.match(missing.ok ? "" : missing.message, /has 12 idle soldiers, not 13/)

  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: -1, boatId: boat.id, soldiers: 10 })
  assert.ok(order.ok, order.ok ? "" : order.message)
  assert.equal(boat.soldiers, 2)
  assert.equal(order.order.boatId, boat.id)
  const again = acceptOrder(world, nation.id, { type: "quell", targetRegionId: -1, boatId: boat.id, soldiers: 1 })
  assert.equal(again.ok, false, "a boat takes one order at a time")
  assert.match(again.ok ? "" : again.message, /already has an order/)
  const sheet = buildInfo(world, nation.id)!.ownBoats[0]!
  assert.match(sheet.order ?? "", /quell unrest aboard Boat \d+ off .* with 10 soldiers/)
  assert.equal(sheet.busy, true)

  const food = boat.resources.food
  const morale = boat.morale
  runUntil(world, order.order)
  assert.equal(order.order.status, "resolved")
  assert.equal(boat.soldiers, 12, "the soldiers are back aboard")
  const cut = 70 - aboard.intensity
  assert.ok(cut >= QUELL_INTENSITY_MIN && cut <= QUELL_INTENSITY_MAX)
  assert.equal(ashore.intensity, 70, "trouble ashore is not touched")
  assert.ok(boat.morale < morale && morale - boat.morale <= QUELL_MORALE_MAX)
  assert.ok(boat.resources.food <= food, "everyone aboard ate, the quellers too")
  assert.match(world.log.filter((entry) => entry.audience === nation.id).at(-1)!.text, /^Quelled unrest aboard Boat \d+ off .* with 10 soldiers\. Intensity cut by \d+\./)
})

test("quell aboard a boat needs trouble aboard, and the soldiers are lost with the boat", () => {
  const { world, nation, home } = realm()
  const boat = floatBoat(world, nation, home)
  const none = acceptOrder(world, nation.id, { type: "quell", targetRegionId: -1, boatId: boat.id, soldiers: 2 })
  assert.equal(none.ok, false)
  assert.match(none.ok ? "" : none.message, /no bandits or riot aboard Boat/)

  trouble(world, "bandits", -1, 50, boat.id)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: -1, boatId: boat.id, soldiers: 2 })
  assert.ok(order.ok)
  world.boats = world.boats.filter((item) => item !== boat)
  advanceTick(world)
  assert.equal(order.order.status, "interrupted")
  assert.ok(world.log.some((entry) => entry.audience === nation.id && /The quelling aboard Boat \d+ .* ended: the boat was lost\. Lost 2\./.test(entry.text)))
})

test("a boat whose only crew is away quelling does not drift off", () => {
  const { world, nation, home } = realm()
  const boat = floatBoat(world, nation, home)
  boat.workers = 0
  boat.farmers = 0
  trouble(world, "riot", -1, 50, boat.id)
  const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: -1, boatId: boat.id, soldiers: boat.soldiers })
  assert.ok(order.ok)
  advanceTick(world)
  assert.ok(world.boats.includes(boat), "its people are only away")
})

test("quell commands parse, and bad ones say what is missing", () => {
  const { world, nation, home } = realm()
  const ok = parseCommand(`quell 5 soldiers at ${home.name}`, world, nation.id)
  assert.deepEqual(ok.ok && ok.draft, { type: "quell", targetRegionId: home.id, soldiers: 5 })
  const bare = parseCommand(`quell 3 at region ${home.id}`, world, nation.id)
  assert.deepEqual(bare.ok && bare.draft, { type: "quell", targetRegionId: home.id, soldiers: 3 })
  const boat = parseCommand("quell boat 2 with 4 soldiers", world, nation.id)
  assert.deepEqual(boat.ok && boat.draft, { type: "quell", targetRegionId: -1, boatId: 2, soldiers: 4 })
  const vague = parseCommand("quell", world, nation.id)
  assert.equal(vague.ok, false)
  assert.match(vague.ok ? "" : vague.message, /how many soldiers and where/)
  assert.equal(parseCommand("quell 5 soldiers at nowhere-land", world, nation.id).ok, false)
})

test("each soldier gives a quell a 10% chance, so ten or more never fail", () => {
  assert.deepEqual([0, 1, 5, 9, 10, 11, 40].map(quellSuccessChance), [0, 0.1, 0.5, 0.9, 1, 1, 1])
  const rate = (soldiers: number, runs = 600): number => {
    let wins = 0
    for (let seed = 1; seed <= runs; seed++) {
      const { world, nation, home } = realm()
      world.seed = seed * 17
      home.soldiers = 40
      const conflict = trouble(world, "bandits", home.id, 90)
      const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers })
      assert.ok(order.ok)
      runUntil(world, order.order)
      if (conflict.intensity < 90) wins++
    }
    return wins / runs
  }
  assert.equal(rate(10, 300), 1, "ten soldiers always succeed")
  assert.equal(rate(25, 100), 1)
  const one = rate(1)
  const five = rate(5)
  assert.ok(one > 0.05 && one < 0.16, `1 soldier: ${one}`)
  assert.ok(five > 0.43 && five < 0.57, `5 soldiers: ${five}`)
})

test("a failed quell still costs 1 to 4 morale, cuts nothing, sends the soldiers home and names what resisted", () => {
  const text = (kinds: ("bandits" | "riot")[]): { line: string; morale: number; intensities: number[]; soldiers: number; status: string } => {
    for (let seed = 1; seed <= 400; seed++) {
      const { world, nation, home } = realm()
      world.seed = seed * 13
      const conflicts = kinds.map((kind) => trouble(world, kind, home.id, 50))
      const morale = home.morale
      const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: home.id, soldiers: 1 })
      assert.ok(order.ok)
      runUntil(world, order.order)
      if (conflicts.some((conflict) => conflict.intensity < 50)) continue
      const line = world.log.filter((entry) => entry.audience === nation.id).at(-1)!.text
      assert.ok(morale - home.morale >= 1 && morale - home.morale <= 4, `morale cost ${morale - home.morale}`)
      return { line, morale: morale - home.morale, intensities: conflicts.map((conflict) => conflict.intensity), soldiers: home.soldiers, status: order.order.status }
    }
    throw new Error("no failure in 400 seeds")
  }
  const bandits = text(["bandits"])
  assert.equal(bandits.line, "The bandits resisted, and efforts to quell them failed.")
  assert.deepEqual(bandits.intensities, [50])
  assert.equal(bandits.soldiers, 12, "the soldiers come home")
  assert.equal(bandits.status, "resolved")
  assert.equal(text(["riot"]).line, "The riot resisted, and efforts to quell them failed.")
  assert.equal(text(["riot", "bandits"]).line, "The riot and bandits resisted, and efforts to quell them failed.")
})

test("a failed quell aboard a boat reads the same and costs the boat the morale", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const { world, nation, home } = realm()
    world.seed = seed * 7
    const boat = floatBoat(world, nation, home)
    const riot = trouble(world, "riot", -1, 60, boat.id)
    const morale = boat.morale
    const order = acceptOrder(world, nation.id, { type: "quell", targetRegionId: -1, boatId: boat.id, soldiers: 1 })
    assert.ok(order.ok)
    runUntil(world, order.order)
    if (riot.intensity < 60) continue
    assert.equal(world.log.filter((entry) => entry.audience === nation.id).at(-1)!.text, "The riot resisted, and efforts to quell them failed.")
    assert.ok(morale - boat.morale >= 1 && morale - boat.morale <= 4)
    assert.equal(boat.soldiers, 12, "the soldier is back aboard")
    return
  }
  throw new Error("no failure in 400 seeds")
})

test("bandits and riots never grow past 100 intensity, ashore or aboard", () => {
  assert.equal(CONFLICT_INTENSITY_MAX, 100)
  const { world, nation, home } = realm()
  const boat = floatBoat(world, nation, home)
  // No soldiers and low morale, so both kinds grow wherever they are.
  Object.assign(home, { soldiers: 0, morale: 20 })
  Object.assign(boat, { soldiers: 0, morale: 20 })
  const ashore = [trouble(world, "bandits", home.id, 99), trouble(world, "riot", home.id, 99)]
  const aboard = [trouble(world, "bandits", -1, 99, boat.id), trouble(world, "riot", -1, 99, boat.id)]
  for (let i = 0; i < 3; i++) {
    applyEnvironment(world)
    for (const conflict of ashore) assert.equal(conflict.intensity, 100)
    for (const conflict of aboard) assert.equal(conflict.intensity, 100)
    for (const conflict of aboard) pressureBoatConflict(world, conflict)
  }
})

test("a saved world with unrest above 100 loads at 100", () => {
  const { world, home } = realm()
  trouble(world, "bandits", home.id, 640)
  trouble(world, "riot", home.id, 36)
  const loaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.deepEqual(loaded.conflicts.map((conflict) => conflict.intensity), [100, 36])
})
