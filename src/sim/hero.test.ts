import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ABILITIES,
  HERO_SOLDIERS_PER_POWER,
  HERO_WOUND_CHANCE,
  acceptOrder,
  advanceTick,
  battleOutcome,
  buildInfo,
  claimNation,
  createWorld,
  formatInfo,
  hashRandom,
  heroPower,
  heroStandingIn,
  makeVassal,
  nearestOwnedRegion,
  normalizeWorld,
  publicMap,
  requestCancel,
  statusFor,
  travelDuration,
  visibleLog,
} from "./index.js"
import { command, finish, hero, overrun, refusal, row } from "./hero-testkit.js"
import type { Hero, Nation, OrderDraft, Region, World } from "./index.js"

const battle = (attackers: number, defenders: number, attackerHero = 0, defenderHero = 0) =>
  battleOutcome({
    attackers, attackerTraining: 50, attackerHealth: 80, attackerMorale: 60,
    defenders, defenderTraining: 50, defenderHealth: 80, defenderMorale: 60,
    terrain: "plains", weather: "clear", attackerHero, defenderHero,
  })

// ---- power and battle -----------------------------------------------------------------------------------------------

test("a player's nation is founded with a hero of power 1 in its homeland, and bots have none", () => {
  const world = createWorld({ randomEvents: false })
  const founded = claimNation(world, "Alpha Realm")
  assert.ok(founded.ok)
  assert.deepEqual(founded.nation.hero, { regionId: founded.region.id, wounds: 0, abilities: [], offers: [], visited: [founded.region.id] })
  assert.equal(heroPower(hero(founded.nation)), 1)
  for (const nation of world.nations.filter((item) => item.isBot)) assert.equal(nation.hero, undefined)
})

test("power is 1, plus what the abilities add, minus the wounds, and never below 0", () => {
  assert.equal(heroPower({ wounds: 0, abilities: ["powerful"] }), 3)
  assert.equal(heroPower({ wounds: 1, abilities: ["powerful", "knight"] }), 3)
  assert.equal(heroPower({ wounds: 9, abilities: [] }), 0)
  const all = Object.keys(ABILITIES) as (keyof typeof ABILITIES)[]
  assert.equal(all.length, 20)
  assert.equal(heroPower({ wounds: 0, abilities: all }), 8, "with every power ability a hero reaches 8")
})

test("each point of power fights like 5 soldiers of its side, in attack and in defense", () => {
  assert.equal(HERO_SOLDIERS_PER_POWER, 5)
  assert.equal(battle(10, 10, 3).attackerPower, battle(25, 10).attackerPower)
  assert.equal(battle(10, 10, 0, 2).defenderPower, battle(10, 20).defenderPower)
  assert.equal(battle(10, 12).success, false)
  assert.equal(battle(10, 12, 1).success, true, "15 against 12")
  assert.equal(battle(15, 12, 0, 1).success, false, "15 against 17")
})

test("only real soldiers die: a hero is never counted among the losses", () => {
  const alone = battle(0, 4, 1)
  assert.deepEqual([alone.success, alone.attackerLosses, alone.survivors, alone.defenderLosses], [true, 0, 0, 4])
  const beaten = battle(0, 28, 3)
  assert.deepEqual([beaten.success, beaten.attackerLosses, beaten.survivors], [false, 0, 0])
  assert.equal(beaten.defenderLosses, 4, "28 x 15/43 / 2, rounded down")
  const guarded = battle(40, 0, 0, 1)
  assert.deepEqual([guarded.success, guarded.defenderLosses], [true, 0])
  assert.equal(battle(0, 0).success, false, "nobody at all cannot win")
})

test("a hero with no soldiers beside it fights at training 10 at least, whatever the empty region last had", () => {
  const strength = (count: number, training: number, power: number) =>
    battleOutcome({ attackers: count, attackerTraining: training, attackerHealth: 80, attackerMorale: 60, defenders: 1, defenderTraining: 50, defenderHealth: 80, defenderMorale: 60, terrain: "plains", weather: "clear", attackerHero: power }).attackerPower
  assert.equal(strength(0, 0, 1), strength(5, 10, 0))
  assert.equal(strength(0, 70, 1), strength(5, 70, 0))
})

// ---- moving ---------------------------------------------------------------------------------------------------------

test("a hero moves alone, and is away from its region until it arrives", () => {
  const { world, a, r } = row()
  const order = command(world, a, `move hero to ${r[0]!.name}`)
  assert.deepEqual([order.type, order.hero, order.unit, order.lockedSoldiers, order.fromRegionId, order.targetRegionId], ["move", true, null, 0, 2, 0])
  assert.equal(order.line, `move hero to ${r[0]!.name}`)
  assert.equal(heroStandingIn(world, 2), undefined)
  assert.equal(hero(a).regionId, 2, "it still belongs to where it set out from")
  finish(world, order)
  assert.equal(heroStandingIn(world, 0)?.nation.id, a.id)
  assert.equal(hero(a).orderId, undefined)
  assert.equal(r[2]!.soldiers, 10, "no soldiers went with it")
  assert.equal(a.pastCommands?.at(-1)?.text, `move hero to ${r[0]!.name}`)
  assert.ok(visibleLog(world, a.id).some((entry) => entry.text.startsWith("Moved your hero from")))
})

test("a hero moves with soldiers, and the group goes at the pace of the slower", () => {
  const { world, a, r } = row()
  // Long steps, so that a tick's rounding does not hide the difference.
  for (const region of world.regions) region.x = region.id * 900
  const time = (training: number, text: string): number => {
    const copy = structuredClone(world)
    copy.regions[2]!.training = training
    return command(copy, copy.nations[0]!, text).duration
  }
  const to = r[0]!.name
  const hero50 = time(50, `move hero to ${to}`)
  assert.equal(time(90, `move hero to ${to}`), hero50, "the hero's own pace does not follow the region's training")
  assert.ok(time(90, `move 5 soldiers from 2 to ${to}`) < hero50)
  assert.equal(time(90, `move 5 soldiers and hero to ${to}`), hero50, "trained soldiers wait for the hero")
  assert.ok(time(10, `move 5 soldiers and hero to ${to}`) > hero50)
  assert.equal(time(10, `move 5 soldiers and hero to ${to}`), time(10, `move 5 soldiers from 2 to ${to}`), "recruits hold the hero back")

  const order = command(world, a, `move 5 soldiers and hero from ${r[2]!.name} to ${r[1]!.name}`)
  assert.equal(order.line, `move 5 soldiers and hero to ${r[1]!.name}`)
  finish(world, order)
  assert.deepEqual([r[1]!.soldiers, r[2]!.soldiers, hero(a).regionId], [15, 5, 1])
})

test("a hero moves over 8 ticks of recruit march in 6, as the travel rule says", () => {
  assert.equal(travelDuration(6, 15, "clear", "soldiers"), 8)
  assert.equal(travelDuration(6, 50, "clear", "soldiers"), 6)
})

test("moves a hero cannot make are refused, and leave everything as it was", () => {
  const { world, a, b, r } = row()
  assert.match(refusal(world, a, `move hero to ${r[2]!.name}`), /already in/)
  assert.match(refusal(world, a, `move hero from ${r[1]!.name} to ${r[0]!.name}`), new RegExp(`Your hero is in ${r[2]!.name}, not ${r[1]!.name}`))
  assert.match(refusal(world, a, `move 5 soldiers and hero from ${r[1]!.name} to ${r[0]!.name}`), /Your hero is in/)
  assert.match(refusal(world, a, `move hero to ${r[4]!.name}`), /only moves between regions of yours/)
  assert.match(refusal(world, a, `move 5 workers and hero to ${r[1]!.name}`), /alone or with soldiers/)
  assert.match(refusal(world, a, "move hero"), /Say where your hero goes/)
  assert.match(refusal(world, a, `move 11 soldiers and hero to ${r[1]!.name}`), /10 idle soldiers, not 11/)
  // An ally takes soldiers as a gift, but a hero is not given away.
  world.wars = []
  a.alliances = [{ nationId: b.id, endsTick: 999 }]
  b.alliances = [{ nationId: a.id, endsTick: 999 }]
  assert.match(refusal(world, a, `move 5 soldiers and hero to ${r[4]!.name}`), /cannot be sent/)
  assert.match(refusal(world, a, `move hero to ${r[4]!.name}`), /only moves between regions of yours/)
  assert.deepEqual([hero(a).regionId, hero(a).orderId, r[2]!.soldiers, world.orders.length], [2, undefined, 10, 0])
})

test("a hero takes one order at a time, and only moves and attacks", () => {
  const { world, a, r } = row()
  a.max_regions = 15
  command(world, a, `move hero to ${r[0]!.name}`)
  assert.match(refusal(world, a, `move hero to ${r[1]!.name}`), /already on its way: move hero to/)
  assert.match(refusal(world, a, `attack ${r[4]!.name} with hero`), /already on its way/)
  const fish = acceptOrder(world, a.id, { type: "enlist", targetRegionId: 0, workers: 1, hero: true } as OrderDraft)
  assert.deepEqual([fish.ok, fish.message], [false, "A hero can only move, attack and board a boat."])
})

test("cancelling an order sends the hero back with the soldiers", () => {
  const { world, a, r } = row()
  for (const region of world.regions) region.x = region.id * 900
  for (const text of [`move 5 soldiers and hero to ${r[0]!.name}`, `attack ${r[4]!.name} with 5 soldiers and hero`, `move hero to ${r[0]!.name}`]) {
    const order = command(world, a, text)
    assert.ok(requestCancel(world, a.id, order.id).ok)
    while (order.status === "active") advanceTick(world)
    assert.equal(order.cancelled, true)
    assert.deepEqual([hero(a).regionId, hero(a).orderId, r[2]!.soldiers], [2, undefined, 10], text)
    assert.match(visibleLog(world, a.id).filter((entry) => /was cancelled/.test(entry.text)).at(-1)!.text, new RegExp(`your hero (went|marched) back to ${r[2]!.name}`))
  }
})

test("a hero whose destination is captured while it travels goes back", () => {
  const { world, a, b, r } = row()
  for (const region of world.regions) region.x = region.id * 900
  const order = command(world, a, `move 5 soldiers and hero to ${r[0]!.name}`)
  r[0]!.ownerId = b.id
  advanceTick(world)
  assert.equal(order.status, "interrupted")
  assert.deepEqual([hero(a).regionId, hero(a).orderId, r[2]!.soldiers, heroPower(hero(a))], [2, undefined, 10, 1])
})

test("a hero is not handed over when an ally takes its destination on the way, though its soldiers then turn back too", () => {
  const { world, a, b, r } = row()
  for (const region of world.regions) region.x = region.id * 900
  const order = command(world, a, `move 5 soldiers and hero to ${r[0]!.name}`)
  world.wars = []
  a.alliances = [{ nationId: b.id, endsTick: 999 }]
  b.alliances = [{ nationId: a.id, endsTick: 999 }]
  // A third realm keeps the game going: with only allies left it would be won.
  assert.ok(claimNation(world, "Gamma Realm", 9).ok)
  r[0]!.ownerId = b.id
  advanceTick(world)
  assert.deepEqual([order.status, hero(a).regionId, hero(a).orderId, r[2]!.soldiers, r[0]!.soldiers], ["interrupted", 2, undefined, 10, 10])
})

// ---- attacking ------------------------------------------------------------------------------------------------------

test("a hero alone can take a region, enters it, and leaves it without a garrison", () => {
  const { world, a, r } = row()
  command(world, a, `move hero to ${r[3]!.name}`)
  advanceTick(world)
  advanceTick(world)
  assert.equal(hero(a).regionId, 3)
  hero(world.nations[1]!).regionId = 7
  r[4]!.soldiers = 4
  const order = command(world, a, `attack ${r[4]!.name} with hero`)
  assert.equal(order.line, `attack ${r[4]!.name} from region 3 with hero`)
  finish(world, order)
  assert.equal(r[4]!.ownerId, a.id)
  assert.equal(r[4]!.soldiers, 0)
  assert.deepEqual([hero(a).regionId, hero(a).orderId], [4, undefined])
  assert.ok(visibleLog(world, a.id).some((entry) => entry.text === `Your hero took ${r[4]!.name} and now stands there.`))
})

test("an attack with a hero sets out from where the hero is, and without one from the closest region as before", () => {
  const { world, a, r } = row()
  const led = command(world, a, `attack ${r[4]!.name} with 5 soldiers and hero`)
  assert.equal(led.fromRegionId, 2)
  assert.deepEqual([led.lockedSoldiers, r[2]!.soldiers], [5, 5])
  assert.equal(command(world, a, `attack ${r[4]!.name} with 5 soldiers`).fromRegionId, 3)
  assert.match(refusal(row().world, a, `attack ${r[4]!.name} from ${r[3]!.name} with hero`), /Your hero is in/)
})

test("an attack still needs a soldier or a hero", () => {
  const { world, a } = row()
  for (const draft of [{ soldiers: 0 }, {}, { soldiers: -1, hero: true }, { soldiers: 1.5, hero: true }]) {
    const result = acceptOrder(world, a.id, { type: "attack", targetRegionId: 4, ...draft })
    assert.deepEqual([result.ok, result.message], [false, "Attack requires at least 1 soldier."])
  }
})

/** Alpha's hero, with power `power`, fails an attack on region 4 alone from region 3, in a world with this seed. */
function failedAttack(seed: number, abilities: Hero["abilities"]) {
  const { world, a, r } = row()
  world.seed = seed
  Object.assign(hero(a), { regionId: 3, abilities })
  r[4]!.soldiers = 100
  const order = command(world, a, `attack ${r[4]!.name} with hero`)
  finish(world, order)
  assert.equal(r[4]!.ownerId, world.nations[1]!.id)
  assert.deepEqual([hero(a).regionId, hero(a).orderId], [3, undefined], "it is back where it set out from")
  return { world, a, r, order }
}

test("a failed attack wounds the hero half of the time, by one power", () => {
  let wounded = 0
  for (let seed = 1; seed <= 200; seed++) {
    const { world, a, order } = failedAttack(seed, ["powerful"])
    const expected = hashRandom(seed, world.tick, `hero-wound:${order.id}`) < HERO_WOUND_CHANCE
    assert.equal(heroPower(hero(a)), expected ? 2 : 3)
    if (expected) wounded += 1
    const told = visibleLog(world, a.id).at(-1)!.text
    assert.match(told, expected ? /was wounded in the failed attack on .* \(power 3 to 2\) and is back in/ : /came through the failed attack on .* unhurt/)
  }
  assert.ok(wounded > 75 && wounded < 125, `${wounded} of 200`)
})

test("a failed attack never takes a hero below 1 power", () => {
  for (let seed = 1; seed <= 40; seed++) assert.equal(heroPower(hero(failedAttack(seed, []).a)), 1)
})

test("soldiers and hero come home together from a failed attack, and a hero fights on if its soldiers die on the way", () => {
  const { world, a, r } = row()
  r[4]!.soldiers = 100
  const order = command(world, a, `attack ${r[4]!.name} with 10 soldiers and hero`)
  finish(world, order)
  assert.deepEqual([r[2]!.soldiers, hero(a).regionId], [5, 2])

  r[4]!.soldiers = 1
  world.nations[1]!.hero = null
  const second = command(world, a, `attack ${r[4]!.name} with 2 soldiers and hero`)
  second.lockedSoldiers = 0
  finish(world, second)
  assert.deepEqual([r[4]!.ownerId, hero(a).regionId], [a.id, 4])
})

test("an attack called off by peace brings the hero home", () => {
  const { world, a, r } = row()
  for (const region of world.regions) region.x = region.id * 900
  for (const text of [`attack ${r[4]!.name} with 5 soldiers and hero`, `attack ${r[4]!.name} with hero`]) {
    const order = command(world, a, text)
    const wars = world.wars
    world.wars = []
    finish(world, order)
    world.wars = wars
    assert.equal(order.status, "interrupted")
    assert.deepEqual([hero(a).regionId, hero(a).orderId, r[2]!.soldiers], [2, undefined, 10])
    assert.match(visibleLog(world, a.id).at(-1)!.text, /your hero returned to|Your hero returned to/)
  }
})

// ---- losing the region ----------------------------------------------------------------------------------------------

test("a hero defends the region it stands in, but not while it is away", () => {
  const attack = (away: boolean): boolean => {
    const { world, a, b, r } = row()
    hero(a).regionId = 3
    r[4]!.soldiers = 100
    if (away) command(world, a, `move hero to ${r[0]!.name}`)
    const order = acceptOrder(world, b.id, { type: "attack", targetRegionId: 3, fromRegionId: 4, soldiers: 12 })
    assert.ok(order.ok)
    order.order.resolvesAtTick = world.tick + 1
    advanceTick(world)
    return r[3]!.ownerId === b.id
  }
  assert.equal(attack(false), false, "12 against 10 and a hero worth 5")
  assert.equal(attack(true), true, "12 against 10")
})

test("a base hero is destroyed for good when its region is captured", () => {
  const { world, a, r } = row()
  hero(a).regionId = 3
  overrun(world, r[3]!)
  assert.equal(a.hero, null)
  assert.match(visibleLog(world, a.id).find((entry) => /your hero/.test(entry.text))!.text, /its power spent, fell with it\. A lost hero never returns/)
  assert.match(refusal(world, a, `move hero to ${r[1]!.name}`), /has lost its hero/)
  assert.equal(normalizeWorld(structuredClone(world)).nations[0]!.hero, null, "loading a save does not bring it back")
})

test("a stronger hero loses 1 power and falls back to the nearest region its nation owns", () => {
  const { world, a, r } = row()
  Object.assign(hero(a), { regionId: 3, abilities: ["powerful"] })
  overrun(world, r[3]!)
  assert.deepEqual([hero(a).regionId, heroPower(hero(a))], [2, 2])
  assert.match(visibleLog(world, a.id).find((entry) => /has fallen/.test(entry.text))!.text, /wounded \(power 3 to 2\) and fell back to .* \(region 2\)/)
  assert.ok(!visibleLog(world, world.nations[1]!.id).some((entry) => /power/.test(entry.text)), "the captor is not told the hero's power")
})

test("the nearest region counts by path or by sea, across land that is not the nation's own", () => {
  const { world, a, b, r } = row()
  for (const region of r) if (region.ownerId === a.id) region.ownerId = b.id
  r[8]!.ownerId = a.id
  assert.equal(nearestOwnedRegion(world, a.id, 3)?.id, 8, "through Beta's land")
  // An island no path reaches, one short crossing away.
  r[10]!.ownerId = a.id
  r[10]!.neighbors = []
  r[9]!.neighbors = [8]
  r[11]!.neighbors = [12]
  Object.assign(r[10]!, { x: 350, y: 0, seaNeighbors: [3] })
  r[3]!.seaNeighbors = [10]
  assert.equal(nearestOwnedRegion(world, a.id, 3)?.id, 10, "over the water")
  r[8]!.ownerId = null
  r[10]!.ownerId = null
  assert.equal(nearestOwnedRegion(world, a.id, 3), undefined)
})

test("a hero away on an order is not hurt when the region it set out from falls, and carries on", () => {
  for (const text of ["move 6 soldiers and hero from 3 to 0", "move hero to 0"]) {
    const { world, a, r } = row()
    hero(a).regionId = 3
    for (const region of r) region.x *= 9
    const order = command(world, a, text)
    overrun(world, r[3]!)
    assert.deepEqual([order.status, order.hero, hero(a).orderId, heroPower(hero(a))], ["active", true, order.id, 1], text)
    finish(world, order)
    assert.deepEqual([order.status, hero(a).regionId, r[0]!.soldiers], ["resolved", 0, text.startsWith("move hero") ? 10 : 16])
  }
})

test("a hero with nowhere to return to goes, with its soldiers, to the nation's nearest region", () => {
  // The region they set out from falls while they march; then the attack fails, or the order is cancelled.
  for (const cancelled of [false, true]) {
    const { world, a, r } = row()
    Object.assign(hero(a), { regionId: 3 })
    for (const region of r) region.x *= 9
    r[3]!.neighbors.push(8)
    r[8]!.neighbors.push(3)
    r[8]!.soldiers = 100
    const order = command(world, a, "attack 8 from 3 with 6 soldiers and hero")
    overrun(world, r[3]!)
    assert.equal(order.status, "active")
    if (cancelled) assert.ok(requestCancel(world, a.id, order.id).ok)
    while (order.status === "active") advanceTick(world)
    assert.deepEqual([hero(a).regionId, hero(a).orderId, r[2]!.soldiers], [2, undefined, cancelled ? 16 : 13])
  }
})

test("a hero away on an order outlives its nation's last region: it is lost only if it wins no land", () => {
  for (const wins of [true, false]) {
    const { world, a, b, r } = row()
    // With only one nation holding land the game would be over, so there is a third.
    assert.ok(claimNation(world, "Gamma Realm", 12).ok)
    for (const id of [0, 1, 2]) r[id]!.ownerId = b.id
    Object.assign(hero(a), { regionId: 3, abilities: ["powerful"] })
    for (const region of r) region.x *= 9
    r[3]!.neighbors.push(8)
    r[8]!.neighbors.push(3)
    r[8]!.soldiers = wins ? 2 : 100
    const order = command(world, a, "attack 8 with hero")
    overrun(world, r[3]!)
    assert.equal(a.destroyed, true, "the nation has no land")
    assert.deepEqual([order.status, heroPower(hero(a))], ["active", 3])
    finish(world, order)
    if (wins) assert.deepEqual([r[8]!.ownerId, hero(a).regionId, a.destroyed], [a.id, 8, false])
    else assert.equal(a.hero, null)
  }
})

test("a hero in a vassal's region falls when its own nation loses its last region", () => {
  const { world, a, b, r } = row()
  const third = claimNation(world, "Gamma Realm", 9)
  assert.ok(third.ok)
  makeVassal(world, a, b)
  hero(a).regionId = 5
  for (const id of [0, 1, 2, 3]) r[id]!.ownerId = third.nation.id
  advanceTick(world)
  assert.equal(a.hero, null)
})

test("two heroes: the one that wins the region moves in as the other is driven out", () => {
  const { world, a, b, r } = row()
  Object.assign(hero(a), { regionId: 3, abilities: ["powerful", "knight"] })
  Object.assign(hero(b), { abilities: ["powerful"] })
  r[4]!.soldiers = 0
  finish(world, command(world, a, "attack 4 with hero"))
  assert.deepEqual([hero(a).regionId, heroPower(hero(a))], [4, 4])
  assert.deepEqual([hero(b).regionId, heroPower(hero(b))], [5, 2])
})

// ---- surrender, vassals and saves -----------------------------------------------------------------------------------

test("a nation that surrenders loses its hero, and an attack it was on goes no further alone", () => {
  const { world, a, b } = row()
  const order = command(world, b, "attack 3 with hero")
  makeVassal(world, a, b)
  assert.equal(b.hero, null)
  assert.equal(order.status, "interrupted")
  assert.ok(a.hero, "the victor keeps its own, and gains no second")
  assert.match(refusal(world, b, "move hero to 5"), /has lost its hero/)
})

test("a hero may stand in a vassal's region, and falls back to its own nation's land when that is taken", () => {
  const { world, a, b, r } = row()
  world.wars = []
  // A third realm, so that the victor and its vassal have not already won.
  const third = claimNation(world, "Gamma Realm", 9)
  assert.ok(third.ok)
  makeVassal(world, a, b)
  Object.assign(hero(a), { regionId: 3, abilities: ["powerful"] })
  finish(world, command(world, a, "move hero to 4"))
  assert.equal(heroStandingIn(world, 4)?.nation.id, a.id)
  r[8]!.ownerId = third.nation.id
  world.wars.push({ a: third.nation.id, b: a.id, declaredBy: third.nation.id, startedTick: 0 })
  r[8]!.soldiers = 100
  r[8]!.neighbors.push(4)
  const strike = acceptOrder(world, third.nation.id, { type: "attack", targetRegionId: 4, fromRegionId: 8, soldiers: 100 })
  assert.ok(strike.ok, strike.message)
  finish(world, strike.order)
  assert.deepEqual([hero(a).regionId, heroPower(hero(a))], [3, 2], "region 5, the vassal's, is no refuge")
})

test("a save from before heroes gives each player one, where it has the most soldiers; bots, vassals and the landless get none", () => {
  const { world, a, b, r } = row()
  r[1]!.soldiers = 50
  delete a.hero
  delete b.hero
  b.vassalOf = a.id
  const gone = claimNation(world, "Gamma Realm", 9)
  assert.ok(gone.ok)
  r[9]!.ownerId = null
  delete gone.nation.hero
  const loaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.deepEqual(loaded.nations.map((nation) => nation.hero), [{ regionId: 1, wounds: 0, abilities: [], offers: [], visited: [1] }, null, null])
  const fresh = normalizeWorld(JSON.parse(JSON.stringify(createWorld({}))) as World)
  for (const nation of fresh.nations) assert.equal(nation.hero, undefined)
})

test("a save keeps a hero as it was, on its order or off it", () => {
  const { world, a, r } = row()
  Object.assign(hero(a), { abilities: ["powerful", "medic"], wounds: 1 })
  const order = command(world, a, `move hero to ${r[0]!.name}`)
  const loaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.deepEqual(loaded.nations[0]!.hero, hero(a))
  finish(loaded, order)
  assert.equal(loaded.nations[0]!.hero!.regionId, 0)
})

// ---- what is shown --------------------------------------------------------------------------------------------------

test("a nation sees its hero's power, place, order and abilities; others see only that a hero is there", () => {
  const { world, a, b, r } = row()
  Object.assign(hero(a), { regionId: 3, abilities: ["powerful"] })
  assert.deepEqual(statusFor(world, a.id)!.hero, { power: 3, regionId: 3, regionName: r[3]!.name, order: null, boat: null, abilities: [{ id: "powerful", name: "Powerful", text: "+2 power." }], offers: [] })
  const seen = buildInfo(world, b.id)!
  assert.equal(seen.borderRegions.find((sheet) => sheet.id === 3)!.hero, a.name)
  assert.ok(!JSON.stringify(seen).includes("Powerful"))
  assert.ok(!JSON.stringify(publicMap(world)).includes("hero"), "a stranger's map does not show it")
  assert.match(formatInfo(buildInfo(world, a.id)!), /Hero: power 3, in .* Abilities: Powerful\./)

  command(world, a, `move hero to ${r[0]!.name}`)
  assert.equal(statusFor(world, a.id)!.hero!.order, `move hero to ${r[0]!.name}`)
  assert.equal(buildInfo(world, b.id)!.borderRegions.find((sheet) => sheet.id === 3)!.hero, null)
  a.hero = null
  assert.equal(statusFor(world, a.id)!.hero, null)
})
