import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ABILITIES,
  ABILITY_IDS,
  ALLIANCE_COOLDOWN_TICKS,
  DECLARE_TICKS,
  HERO_MAX_ABILITIES,
  MERCHANT_MAX,
  MERCHANT_MIN,
  acceptOrder,
  advanceTick,
  applyHeroEffects,
  battlePowers,
  buildInfo,
  chooseAbility,
  claimNation,
  createWorld,
  developDurationTicks,
  farmQuality,
  heroAboard,
  heroPower,
  makeVassal,
  normalizeWorld,
  offerAbility,
  populationOf,
  regionsWithinReach,
  reservedHeadcount,
  respondToAllianceRequest,
  statusFor,
  visibleLog,
  workDurationTicks,
} from "./index.js"
import { command, finish, hero, overrun, refusal, row } from "./hero-testkit.js"
import type { AbilityId, Hero, Nation, OrderDraft, Region, World } from "./index.js"

const told = (world: World, nation: Nation): string => visibleLog(world, nation.id).map((entry) => entry.text).join("\n")

/** Alpha's hero, in region `regionId`, with these abilities. */
function learned(regionId: number, ...abilities: AbilityId[]): ReturnType<typeof row> {
  const it = row()
  Object.assign(hero(it.a), { regionId, abilities })
  return it
}

// ---- offers ---------------------------------------------------------------------------------------------------------

/** Players and nothing else, each with one region, none at war. */
function players(count: number, seed = 7): { world: World; all: Nation[] } {
  const world = createWorld({ seed, regionCount: 80, randomEvents: false, botsEnabled: false, populationGrowth: false })
  world.economy = false
  const all = Array.from({ length: count }, (_, i) => {
    const made = claimNation(world, `Realm ${String.fromCharCode(65 + i)}`)
    assert.ok(made.ok, made.ok ? "" : made.message)
    return made.nation
  })
  return { world, all }
}

const declare = (world: World, from: Nation, to: Nation, stance: string, ticks?: number): void => {
  const order = acceptOrder(world, from.id, { type: "declare", stance, targetRegionId: -1, allyNationId: to.id, ...(ticks ? { ticks } : {}) } as OrderDraft)
  assert.ok(order.ok, order.message)
  for (let i = 0; i < DECLARE_TICKS; i++) advanceTick(world)
}
const answer = (world: World, by: Nation, accept: boolean): void => {
  const request = world.allianceRequests.find((item) => item.toNationId === by.id && item.status === "pending")
  assert.ok(request)
  const result = respondToAllianceRequest(world, by.id, request.id, accept)
  assert.ok(result.ok, result.message)
}
const picks = (nation: Nation): number => hero(nation).offers.reduce((sum, offer) => sum + offer.picks, 0)

test("declaring war on a player offers two abilities, once the declaration takes effect; the other side gets nothing", () => {
  const { world, all: [a, b] } = players(3)
  const order = acceptOrder(world, a!.id, { type: "declare", stance: "war", targetRegionId: -1, allyNationId: b!.id })
  assert.ok(order.ok)
  assert.equal(picks(a!), 0, "not before it is declared")
  for (let i = 0; i < DECLARE_TICKS; i++) advanceTick(world)
  const [offer] = statusFor(world, a!.id)!.hero!.offers
  assert.deepEqual([offer!.nationId, offer!.nationName, offer!.options.length, offer!.picks], [b!.id, b!.name, 2, 1])
  assert.equal(picks(b!), 0)
  assert.match(told(world, a!), /Choose an ability/)
})

test("sending a proposal offers an ability, and so does accepting one, but not declining it", () => {
  const { world, all: [a, b] } = players(3)
  declare(world, a!, b!, "alliance", 50)
  assert.deepEqual([picks(a!), picks(b!)], [1, 0], "sent")
  answer(world, b!, false)
  assert.deepEqual([picks(a!), picks(b!)], [1, 0], "declined")
  for (let i = 0; i < ALLIANCE_COOLDOWN_TICKS; i++) advanceTick(world)
  declare(world, a!, b!, "alliance", 50)
  answer(world, b!, true)
  assert.deepEqual([picks(a!), picks(b!)], [2, 1], "sent again, and accepted")
})

test("peace and surrender proposals offer abilities too, and a victor keeps what it earned", () => {
  const { world, all: [a, b] } = players(3)
  world.wars.push({ a: a!.id, b: b!.id, declaredBy: a!.id, startedTick: 0 })
  declare(world, a!, b!, "peace")
  answer(world, b!, true)
  assert.deepEqual([picks(a!), picks(b!)], [1, 1])
  world.wars.push({ a: a!.id, b: b!.id, declaredBy: a!.id, startedTick: 0 })
  declare(world, b!, a!, "surrender")
  assert.equal(picks(b!), 2)
  answer(world, a!, true)
  assert.deepEqual([picks(a!), b!.hero], [2, null], "and the one that surrendered has no hero to teach")
})

test("a reciprocal proposal teaches both sides", () => {
  const { world, all: [a, b] } = players(3)
  declare(world, a!, b!, "alliance", 50)
  const order = acceptOrder(world, b!.id, { type: "declare", stance: "alliance", targetRegionId: -1, allyNationId: a!.id, ticks: 50 })
  // The rules may ask B to answer the open proposal instead: then the accept teaches it.
  if (order.ok) for (let i = 0; i < DECLARE_TICKS; i++) advanceTick(world)
  else answer(world, b!, true)
  assert.deepEqual([picks(a!), picks(b!)], [1, 1])
})

test("bots neither teach nor learn", () => {
  const { world, all: [a] } = players(2)
  const bot = world.nations.find((nation) => nation.isBot)!
  declare(world, a!, bot, "war")
  declare(world, a!, bot, "peace")
  declare(world, a!, bot, "alliance", 20)
  offerAbility(world, bot, a!)
  assert.deepEqual([picks(a!), hero(a!).offers.length, bot.hero], [0, 0, undefined])
})

test("a nation's pair never changes, and gives two abilities at most however many times it is dealt with", () => {
  const { world, all: [a, b] } = players(3)
  offerAbility(world, a!, b!)
  const pair = [...hero(a!).offers[0]!.options]
  assert.deepEqual(chooseAbility(world, a!.id, b!.id, pair[1]!).ok, true)
  assert.deepEqual([hero(a!).abilities, picks(a!)], [[pair[1]], 0])
  assert.deepEqual(statusFor(world, a!.id)!.hero!.offers, [])
  offerAbility(world, a!, b!)
  assert.deepEqual(statusFor(world, a!.id)!.hero!.offers[0]!.options.map((item) => item.id), [pair[0]], "the one not taken")
  assert.ok(chooseAbility(world, a!.id, b!.id, pair[0]!).ok)
  for (let i = 0; i < 5; i++) offerAbility(world, a!, b!)
  assert.deepEqual([hero(a!).offers.length, picks(a!), hero(a!).abilities.length], [1, 0, 2])
})

test("two choices can wait at once, and only what is on offer can be taken", () => {
  const { world, all: [a, b, c] } = players(3)
  offerAbility(world, a!, b!)
  offerAbility(world, a!, b!)
  offerAbility(world, a!, b!)
  assert.equal(picks(a!), 2)
  const [first, second] = hero(a!).offers[0]!.options
  const other = ABILITY_IDS.find((id) => id !== first && id !== second)!
  for (const [from, id] of [[b!.id, other], [c!.id, first!], ["nobody", first!], [b!.id, "nonsense"], [b!.id, "toString"]]) assert.equal(chooseAbility(world, a!.id, from!, id!).ok, false)
  assert.ok(chooseAbility(world, a!.id, b!.id, first!).ok)
  assert.equal(chooseAbility(world, a!.id, b!.id, first!).ok, false, "not twice")
  assert.ok(chooseAbility(world, a!.id, b!.id, second!).ok)
  assert.equal(chooseAbility(world, a!.id, b!.id, second!).ok, false)
  assert.deepEqual(hero(a!).abilities, [first, second])
})

test("the pairs of different nations never overlap, every hero has its own pool, and 10 abilities is the most", () => {
  const orders = new Set<string>()
  let shared = 0
  for (let seed = 1; seed <= 25; seed++) {
    const { world, all } = players(6, seed)
    const sets: string[][] = []
    for (const self of all) {
      for (const other of all) for (let i = 0; i < 2; i++) offerAbility(world, self, other)
      const options = hero(self).offers.flatMap((offer) => offer.options)
      assert.deepEqual([options.length, new Set(options).size], [10, 10])
      assert.equal(picks(self), HERO_MAX_ABILITIES)
      sets.push(options)
      for (const offer of [...hero(self).offers]) for (const id of offer.options) assert.ok(chooseAbility(world, self.id, offer.nationId, id).ok)
      assert.equal(hero(self).abilities.length, HERO_MAX_ABILITIES)
      orders.add(options.join())
    }
    shared += sets[1]!.filter((id) => sets[0]!.includes(id)).length
  }
  assert.ok(orders.size > 140, "the draws differ from hero to hero")
  assert.ok(shared > 0, "two heroes may learn the same ability")
})

test("a tenth ability is the last: no offer goes past it", () => {
  const { world, all: [a, b, c] } = players(3)
  hero(a!).abilities = ABILITY_IDS.slice(0, 9)
  offerAbility(world, a!, b!)
  offerAbility(world, a!, c!)
  assert.equal(picks(a!), 1)
  assert.ok(hero(a!).offers.every((offer) => offer.options.every((id) => !ABILITY_IDS.slice(0, 9).includes(id))), "nothing it knows already is offered")
})

test("offers and the regions visited survive a save", () => {
  const { world, all: [a, b] } = players(3)
  offerAbility(world, a!, b!)
  hero(a!).visited.push(9)
  const loaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.deepEqual(loaded.nations.find((nation) => nation.id === a!.id)!.hero, a!.hero)
})

test("all 20 abilities have a name and a description", () => {
  assert.equal(ABILITY_IDS.length, 20)
  assert.equal(new Set(ABILITY_IDS.map((id) => ABILITIES[id].name)).size, 20)
  for (const id of ABILITY_IDS) {
    assert.ok(ABILITIES[id].text.length > 5 && !/skill/i.test(ABILITIES[id].text) && !ABILITIES[id].text.includes("|"), id)
    assert.equal(ABILITIES[id].text.includes("+1 power"), ABILITIES[id].power === 1, `${id} says what power it adds`)
  }
})

// ---- abilities in battle --------------------------------------------------------------------------------------------

/** Whether Alpha's hero, with these abilities and alone, beats this many of Beta's soldiers in region 4 with this much defense. */
function strikes(defenders: number, defense: number, ...abilities: AbilityId[]) {
  const it = learned(3, ...abilities)
  it.b.hero = null
  Object.assign(it.r[4]!, { soldiers: defenders, defense })
  finish(it.world, command(it.world, it.a, "attack 4 with hero"))
  return { ...it, won: it.r[4]!.ownerId === it.a.id }
}

test("siege weapons knock 20 defense off for good, win or lose, before the battle and never below 0", () => {
  assert.equal(strikes(4, 50, "wizard").won, false, "5 against 4 at +50%")
  const taken = strikes(4, 40, "siege-weapons")
  assert.deepEqual([taken.won, taken.r[4]!.defense], [true, 20], "5 against 4 at +20%")
  assert.equal(strikes(4, 40).won, false)
  assert.deepEqual([strikes(50, 40, "siege-weapons").r[4]!.defense, strikes(50, 12, "siege-weapons").r[4]!.defense], [20, 0])
})

test("an armored hero lends its region 20 defense, up to 100, and siege weapons cancel it", () => {
  const holds = (soldiers: number, defense: number, mine: AbilityId[], theirs: AbilityId[]): boolean => {
    const { world, a, b, r } = learned(3, ...mine)
    Object.assign(r[3]!, { soldiers: 10, defense })
    Object.assign(hero(b), { regionId: 4, abilities: theirs })
    r[4]!.soldiers = soldiers
    finish(world, command(world, b, `attack 3 with ${soldiers} soldiers and hero`))
    return r[3]!.ownerId === a.id
  }
  // Alpha: 10 + 5 x 2 = 20 with armored (power 2), 24 with its defense. Beta: soldiers + 5.
  assert.equal(holds(18, 0, ["armored"], []), true, "23 against 24")
  assert.equal(holds(18, 0, ["knight"], []), false, "23 against 20: the same power without the defense")
  assert.equal(holds(18, 0, ["armored"], ["siege-weapons"]), false, "cancelled")
  assert.equal(holds(36, 100, ["armored"], []), false, "41 against 20 at the 100 cap, 40")
  const { world, a } = learned(3, "armored")
  const sheet = buildInfo(world, a.id)!.ownRegions.find((item) => item.id === 3)!
  assert.deepEqual([sheet.defense, sheet.heroDefense], [0, 20])
  assert.equal(JSON.stringify(buildInfo(world, world.nations[1]!.id)).includes("heroDefense"), false, "the enemy is not told")
})

test("a knight's captured region keeps the troops' morale, where others lose 15", () => {
  assert.equal(strikes(4, 0).r[4]!.morale, 45)
  assert.equal(strikes(4, 0, "knight").r[4]!.morale, 60)
})

test("a duelist costs the other hero 2 power, attacking or defending, and never below 0", () => {
  const of = (...abilities: AbilityId[]): Hero => ({ regionId: 0, wounds: 0, offers: [], visited: [], abilities })
  assert.deepEqual(battlePowers(of("duelist"), of("powerful", "knight")), { attacker: 2, defender: 2 })
  assert.deepEqual(battlePowers(of("powerful"), of("duelist")), { attacker: 1, defender: 2 })
  assert.deepEqual(battlePowers(of("duelist"), of("duelist")), { attacker: 0, defender: 0 })
  assert.deepEqual(battlePowers(of("duelist"), of()), { attacker: 2, defender: 0 })
  assert.deepEqual(battlePowers(of("duelist"), undefined), { attacker: 2, defender: 0 })
  const { world, a, b, r } = learned(3, "duelist")
  Object.assign(hero(b), { abilities: ["knight"] })
  r[4]!.soldiers = 9
  finish(world, command(world, a, "attack 4 with hero"))
  assert.equal(r[4]!.ownerId, a.id, "10 against 9 and nothing: without duelist it would be 9 + 10")
  assert.equal(heroPower(hero(b)), 1, "its power is lowered for the battle only: the capture alone wounds it")
})

test("cavalry halve the defenders' morale in battle, and leave it as it was", () => {
  // 5 against 6: (40 + 60) to (40 + 30) makes 6 worth 4.2.
  assert.equal(strikes(6, 0).won, false)
  assert.equal(strikes(6, 0, "cavalry").won, true)
  const beaten = strikes(50, 0, "cavalry")
  assert.equal(beaten.r[4]!.morale, 64, "only the usual lift for the defenders of a failed attack")
})

test("an archer takes a region from afar and goes back to where it set out from", () => {
  const { world, a, r, won } = strikes(4, 0, "archer")
  assert.deepEqual([won, hero(a).regionId, hero(a).orderId, r[4]!.soldiers], [true, 3, undefined, 0])
  assert.match(told(world, a), /from afar and is back in/)
  assert.ok(!hero(a).visited.includes(4), "it has not been there")
})

test("guerrilla tactics halve the health of the hero's region when it falls, even if the hero falls with it", () => {
  for (const spent of [false, true]) {
    const { world, a, r } = learned(3, "guerrilla-tactics")
    if (spent) hero(a).wounds = 1
    r[4]!.health = 71
    overrun(world, r[3]!)
    assert.equal(r[3]!.health, 36)
    assert.equal(a.hero === null, spent)
  }
  const away = learned(3, "guerrilla-tactics")
  for (const region of away.r) region.x *= 9
  command(away.world, away.a, "move hero to 0")
  away.r[4]!.health = 71
  overrun(away.world, away.r[3]!)
  assert.equal(away.r[3]!.health, 71, "not when the hero is away")
})

test("an infiltrator alone reaches two land paths deep, whoever owns the land between", () => {
  const go = (setup: (it: ReturnType<typeof row>) => void, text = "attack 5 with hero") => {
    const it = learned(3, "infiltrator")
    setup(it)
    const order = command(it.world, it.a, text)
    finish(it.world, order)
    return it
  }
  const deep = go(({ r }) => Object.assign(r[5]!, { soldiers: 2 }))
  assert.deepEqual([deep.r[5]!.ownerId, deep.r[4]!.ownerId, hero(deep.a).regionId], [deep.a.id, deep.b.id, 5])
  go(({ r }) => { r[4]!.ownerId = null; r[5]!.soldiers = 2 })

  const { world, a, b, r } = learned(3, "infiltrator")
  assert.match(refusal(world, a, "attack 5 with 5 soldiers and hero"), /soldiers cannot follow/)
  assert.match(refusal(world, a, "attack 6 with hero"), /No route/, "three paths away")
  const third = claimNation(world, "Gamma Realm", 12)
  assert.ok(third.ok)
  r[4]!.ownerId = third.nation.id
  // A nation it has neither a war nor a pact with: it passes through, takes the region beyond and leaves theirs alone.
  r[5]!.soldiers = 2
  const past = structuredClone(world)
  finish(past, command(past, past.nations[0]!, "attack 5 with hero"))
  assert.deepEqual([past.regions[5]!.ownerId, past.regions[4]!.ownerId, past.wars.length], [a.id, third.nation.id, 1])
  assert.match(refusal(world, a, "attack 4 with hero"), /war/, "it may cross their land, not attack it")
  a.alliances = [{ nationId: third.nation.id, endsTick: 99 }]
  third.nation.alliances = [{ nationId: a.id, endsTick: 99 }]
  assert.ok(command(world, a, "attack 5 with hero"))
  const plain = learned(3)
  assert.match(refusal(plain.world, plain.a, "attack 5 with hero"), /No route/, "without the ability")
  assert.ok(b)
  // War is still needed, and the sea is no path.
  const peace = learned(3, "infiltrator")
  peace.world.wars = []
  assert.match(refusal(peace.world, peace.a, "attack 5 with hero"), /war/)
  const sea = learned(3, "infiltrator")
  sea.r[3]!.neighbors = [2]
  sea.r[3]!.seaNeighbors = [4]
  assert.match(refusal(sea.world, sea.a, "attack 5 with hero"), /No route/)
})

// ---- first visits ---------------------------------------------------------------------------------------------------

const stock = (region: Region): number => region.resources.food + region.resources.timber + region.resources.ore + region.resources.stone

test("a merchant finds 3 to 8 of one resource in each region it enters, the first time only", () => {
  const found = new Set<number>()
  const kinds = new Set<string>()
  for (let seed = 1; seed <= 150; seed++) {
    const { world, a, r } = learned(2, "merchant")
    world.seed = seed
    const before = { ...r[1]!.resources }
    finish(world, command(world, a, "move hero to 1"))
    const gains = Object.entries(r[1]!.resources).filter(([kind, count]) => count !== before[kind as keyof typeof before])
    assert.equal(gains.length, 1)
    found.add(gains[0]![1] - before[gains[0]![0] as keyof typeof before])
    kinds.add(gains[0]![0])
    const [there, home] = [stock(r[1]!), stock(r[2]!)]
    finish(world, command(world, a, "move hero to 2"))
    finish(world, command(world, a, "move hero to 1"))
    assert.deepEqual([stock(r[1]!), stock(r[2]!)], [there, home], "neither its home nor a second visit pays")
  }
  assert.deepEqual([...found].sort((x, y) => x - y), [3, 4, 5, 6, 7, 8])
  assert.deepEqual([MERCHANT_MIN, MERCHANT_MAX, kinds.size], [3, 8, 4])
})

test("a captured region counts as entered, a vassal's does not", () => {
  const taken = strikes(4, 0, "merchant")
  assert.match(told(taken.world, taken.a), new RegExp(`found \\d \\w+ in ${taken.r[4]!.name}`))
  const { world, a, b, r } = learned(3, "merchant")
  world.wars = []
  assert.ok(claimNation(world, "Gamma Realm", 12).ok)
  makeVassal(world, a, b)
  const before = stock(r[4]!)
  finish(world, command(world, a, "move hero to 4"))
  assert.deepEqual([hero(a).regionId, stock(r[4]!)], [4, before])
})

test("a wizard rolls one figure anew within its limits, and never puts a region over its population max", () => {
  const changed = new Map<string, number[]>()
  for (let seed = 1; seed <= 600; seed++) {
    const { world, a, r } = learned(2, "wizard")
    world.seed = seed
    const target = r[1]!
    Object.assign(target, { workers: 20, soldiers: 10, farmers: 5, popMax: 60, defense: 10 })
    // 12 more are away on a job there: their room must stay free.
    const job = acceptOrder(world, a.id, { type: "mine", focus: "ore", targetRegionId: 1, workers: 12 })
    assert.ok(job.ok)
    job.order.resolvesAtTick = 999
    const order = command(world, a, "move hero to 1")
    const before = structuredClone(target)
    finish(world, order)
    const line = /wizardry changes .*: (.+) (\d+) to (\d+)\.$/m.exec(told(world, a))!
    changed.set(line[1]!, [...(changed.get(line[1]!) ?? []), Number(line[3])])
    const people = populationOf(target) + (reservedHeadcount(world).get(1) ?? 0)
    assert.ok(people <= target.popMax && target.popMax <= 100, `${line[0]}: ${people} of ${target.popMax}`)
    // Exactly the named figure moved.
    const figures = (region: Region) => [region.workers, region.soldiers, region.farmers, region.popMax, region.training, region.health, region.morale, region.defense, region.farmability, ...Object.values(region.resources)]
    const moved = figures(target).filter((value, i) => value !== figures(before)[i]).length
    assert.ok(moved <= 1, line[0])
    for (const value of [target.training, target.health, target.morale, target.defense, target.farmability * 100, ...Object.values(target.resources)]) assert.ok(value >= 0 && value <= 100)
  }
  assert.equal(changed.size, 13, "every figure comes up")
  assert.ok(Math.max(...changed.get("soldiers")!) > 25 && Math.max(...changed.get("soldiers")!) <= 35 && Math.min(...changed.get("population max")!) >= 35)
})

test("a wizard in a region already over its population max does not make it worse", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const { world, a, r } = learned(2, "wizard")
    world.seed = seed
    Object.assign(r[1]!, { workers: 30, soldiers: 30, farmers: 5, popMax: 20 })
    finish(world, command(world, a, "move hero to 1"))
    assert.ok(populationOf(r[1]!) <= 65 && r[1]!.workers >= 0 && r[1]!.soldiers >= 0)
    assert.ok(r[1]!.popMax === 20 || r[1]!.popMax >= 65)
  }
})

// ---- speed ----------------------------------------------------------------------------------------------------------

/** How long a command takes for a hero with these abilities, over long steps, from region 2 with this training. */
function lasts(text: string, training: number, ...abilities: AbilityId[]): number {
  const { world, a, r } = learned(2, ...abilities)
  // One step costs 6: 8 ticks at a recruit's pace of 75, 6 at the hero's 110.
  for (const region of r) region.x = region.id * 1200
  r[2]!.training = training
  a.max_regions = 15
  return command(world, a, text).duration
}

test("a scout halves the hero's move and brings its soldiers at that pace, but quickens no attack", () => {
  assert.equal(lasts("move hero to 1", 15), 6)
  assert.equal(lasts("move hero to 1", 15, "scout"), 3)
  assert.equal(lasts("move 5 soldiers and hero to 1", 15), 8)
  assert.equal(lasts("move 5 soldiers and hero to 1", 15, "scout"), 3)
  assert.equal(lasts("move 5 soldiers and hero to 1", 15, "cavalry", "archer"), 8, "nor do cavalry and archers quicken a move")
  assert.equal(lasts("move 5 soldiers from 2 to 1", 15, "scout"), 8, "soldiers it does not lead")
  const attack = (...abilities: AbilityId[]) => {
    const { world, a, r } = learned(3, ...abilities)
    for (const region of r) region.x = region.id * 1200
    r[3]!.training = 15
    return [command(structuredClone(world), a, "attack 4 with 5 soldiers and hero").duration, command(structuredClone(world), a, "attack 4 with hero").duration]
  }
  assert.deepEqual(attack(), [8, 6])
  assert.deepEqual(attack("scout"), [8, 6])
  assert.deepEqual(attack("cavalry"), [6, 5], "8 x 3/4; 5.45 x 3/4 is 4.1")
  assert.deepEqual(attack("archer"), [6, 5])
  assert.deepEqual(attack("cavalry", "archer"), [5, 4], "8 x 9/16 is 4.5; 5.45 x 9/16 is 3.1")
})

test("no ability makes a march shorter than 1 tick", () => {
  const { world, a } = learned(3, "scout", "cavalry", "archer")
  assert.equal(command(structuredClone(world), a, "attack 4 with hero").duration, 1)
  assert.equal(command(structuredClone(world), a, "move hero to 2").duration, 1)
})

test("a builder and a drill sergeant quarter their work, and industry halves a develop, in the hero's region alone", () => {
  const cases: [AbilityId, string, number, number][] = [
    ["builder", "expand 3 with 20 timber and 2 workers", workDurationTicks(20, 2), 4],
    ["drill-sergeant", "train 3 with 20 ore and 2 workers", workDurationTicks(20, 2), 4],
    ["industrial-technology", "develop farm at 3 with 1 workers", developDurationTicks(1, farmQuality(0.9, 20)), 2],
  ]
  for (const [ability, text, usual, share] of cases) {
    const time = (place: number, ...abilities: AbilityId[]): number => {
      const { world, a, r } = learned(place, ...abilities)
      Object.assign(r[3]!, { popMax: 50, farmability: 0.9, temperature: 20 })
      Object.assign(r[3]!.resources, { timber: 50, ore: 50 })
      return command(world, a, text).duration
    }
    assert.equal(time(3), usual, `${ability}: the usual time`)
    assert.equal(time(3, ability), Math.ceil(usual / share), ability)
    assert.equal(time(2, ability), usual, `${ability}: not from next door`)
    assert.ok(usual > share, "the case tells the two apart")
  }
  const short = learned(3, "builder", "drill-sergeant")
  Object.assign(short.r[3]!, { popMax: 50, resources: { food: 9, timber: 9, ore: 9, stone: 9 } })
  assert.equal(command(short.world, short.a, "expand 3 with 1 timber and 1 workers").duration, 1, "never under 1")
})

// ---- each tick ------------------------------------------------------------------------------------------------------

test("a folk hero, a medic and industry better the hero's region a little each tick, up to the top", () => {
  const { world, r } = learned(3, "folk-hero", "medic", "industrial-technology")
  Object.assign(r[3]!, { morale: 98, health: 97, farmability: 0.95 })
  const beside = { morale: r[2]!.morale, health: r[2]!.health, farmability: r[2]!.farmability }
  applyHeroEffects(world)
  assert.deepEqual([r[3]!.morale, r[3]!.health, r[3]!.farmability], [99, 99, 0.97])
  for (let i = 0; i < 5; i++) applyHeroEffects(world)
  assert.deepEqual([r[3]!.morale, r[3]!.health, r[3]!.farmability], [100, 100, 1])
  assert.deepEqual({ morale: r[2]!.morale, health: r[2]!.health, farmability: r[2]!.farmability }, beside)
  const { world: ticking, r: rows } = learned(3, "folk-hero")
  advanceTick(ticking)
  assert.equal(rows[3]!.morale, 61, "it works as the game ticks")
})

test("siege tactics wear down the enemy regions beside the hero, and nobody else's", () => {
  const { world, a, r } = learned(3, "siege-tactics")
  applyHeroEffects(world)
  assert.deepEqual([r[2]!.health, r[4]!.health, r[5]!.health], [80, 78, 80])
  r[4]!.health = 1
  applyHeroEffects(world)
  assert.equal(r[4]!.health, 0)
  const wars = world.wars
  world.wars = []
  r[4]!.health = 50
  applyHeroEffects(world)
  assert.equal(r[4]!.health, 50, "no war")
  world.wars = wars
  r[4]!.ownerId = null
  applyHeroEffects(world)
  assert.equal(r[4]!.health, 50, "unclaimed")
  assert.ok(a)
})

test("abilities that better a region do nothing while the hero is away, or in a vassal's land", () => {
  const { world, a, r } = learned(3, "folk-hero", "medic", "siege-tactics")
  for (const region of r) region.x *= 9
  command(world, a, "move hero to 0")
  applyHeroEffects(world)
  assert.deepEqual([r[3]!.morale, r[3]!.health, r[4]!.health], [60, 80, 80])
  const vassal = learned(4, "folk-hero", "armored")
  makeVassal(vassal.world, vassal.a, vassal.b)
  applyHeroEffects(vassal.world)
  assert.equal(vassal.r[4]!.morale, 60)
})

// ---- boats ----------------------------------------------------------------------------------------------------------

/** Every region a coast, so that boats can be built and landed anywhere. */
function coast(regionId: number, ...abilities: AbilityId[]): ReturnType<typeof row> {
  const it = learned(regionId, ...abilities)
  for (const region of it.r) region.terrain = "coast"
  it.a.max_regions = it.b.max_regions = 15
  return it
}

test("a hero goes aboard a boat it helps crew, alone if need be, and a boat with only a hero does not drift away", () => {
  const { world, a, r } = coast(3)
  const order = command(world, a, "assemble boat at 3 with hero")
  assert.match(told(world, a), /Assemble Boat 1 at .* with your hero\. Duration/)
  const boat = world.boats[0]!
  assert.deepEqual([hero(a).boatId, heroAboard(world, boat.id)?.nation.id, r[3]!.workers], [boat.id, a.id, 10])
  assert.match(refusal(world, a, "move hero to 2"), /aboard Boat 1/)
  finish(world, order)
  for (let i = 0; i < 5; i++) advanceTick(world)
  assert.equal(world.boats.length, 1)
  assert.deepEqual([statusFor(world, a.id)!.hero!.boat, buildInfo(world, a.id)!.ownBoats[0]!.hero], ["Boat 1", true])
  assert.equal(buildInfo(world, a.id)!.ownRegions.find((sheet) => sheet.id === 3)!.hero, null, "it no longer stands ashore")

  finish(world, command(world, a, "sail boat 1 to 1"))
  assert.equal(statusFor(world, a.id)!.hero!.regionId, 1)
  finish(world, command(world, a, "land boat 1"))
  assert.deepEqual([hero(a).regionId, hero(a).boatId, world.boats.length], [1, undefined, 0])
  assert.ok(hero(a).visited.includes(1))
})

test("a hero can be loaded onto a boat that lies there, eats as one aboard, and counts for no room ashore", () => {
  const { world, a, r } = coast(3)
  r[3]!.resources.food = 60
  finish(world, command(world, a, "assemble boat at 3 with 9 workers, 10 soldiers and 50 food"))
  finish(world, command(world, a, "assemble boat at 3 with hero"))
  const boat = world.boats[0]!
  assert.equal(hero(a).boatId, boat.id)
  world.populationGrowth = true
  boat.resources.food = 50
  advanceTick(world)
  assert.equal(boat.resources.food, 49, "19 people and a hero are 20, who eat 1")
  world.populationGrowth = false
  r[3]!.popMax = populationOf(r[3]!) + 19
  finish(world, command(world, a, "land boat 1"))
  assert.equal(hero(a).regionId, 3)
  assert.match(refusal(world, a, "assemble boat at 2 with hero"), /Your hero is in/)
  const none = coast(3)
  assert.match(refusal(none.world, none.a, "assemble boat at 3 with 5 food"), /or your hero, aboard/)
})

test("a hero aboard is untouched when the region it set out from falls, even its nation's last", () => {
  const { world, a, b, r } = coast(3)
  assert.ok(claimNation(world, "Gamma Realm", 12).ok)
  for (const id of [0, 1, 2]) r[id]!.ownerId = b.id
  const order = command(world, a, "assemble boat at 3 with hero")
  overrun(world, r[3]!)
  finish(world, order)
  assert.deepEqual([heroPower(hero(a)), hero(a).boatId, a.destroyed], [1, 1, true])
})

test("a hero leads a landing, alone if need be: ashore after a win, aboard after a defeat", () => {
  const land = (defenders: number, crew: string, ...abilities: AbilityId[]) => {
    const it = coast(3, ...abilities)
    it.b.hero = null
    it.r[4]!.soldiers = defenders
    finish(it.world, command(it.world, it.a, `assemble boat at 3 with ${crew}`))
    finish(it.world, command(it.world, it.a, "sail boat 1 to 4"))
    finish(it.world, command(it.world, it.a, "land boat 1"))
    return it
  }
  const won = land(4, "3 workers and hero")
  assert.deepEqual([won.r[4]!.ownerId, hero(won.a).regionId, hero(won.a).boatId, won.r[4]!.soldiers, won.world.boats.length], [won.a.id, 4, undefined, 0, 0])
  const archer = land(4, "hero", "archer")
  assert.equal(hero(archer.a).regionId, 4, "its boat is gone, so it stays")
  const beaten = land(60, "4 soldiers and hero", "powerful")
  assert.deepEqual([beaten.r[4]!.ownerId, hero(beaten.a).boatId, beaten.world.boats[0]!.soldiers], [beaten.b.id, 1, 2])
  assert.match(told(beaten.world, beaten.a), /failed landing at .* still aboard Boat 1/)
  const plain = coast(3)
  finish(plain.world, command(plain.world, plain.a, "assemble boat at 3 with 3 workers"))
  finish(plain.world, command(plain.world, plain.a, "sail boat 1 to 4"))
  assert.match(refusal(plain.world, plain.a, "land boat 1"), /has no soldiers/)
})

/** Beta's boat, strong, sails against Alpha's boat with its hero aboard, off region `at`. */
function seaBattle(at: number, setup: (it: ReturnType<typeof row>) => void = () => undefined) {
  const it = coast(3, "powerful")
  const { world, a, b, r } = it
  finish(world, command(world, a, "assemble boat at 3 with 6 workers, 3 soldiers, 20 food and hero"))
  const boat = world.boats[0]!
  boat.regionId = at
  setup(it)
  finish(world, command(world, b, "assemble boat at 6 with 10 soldiers"))
  finish(world, command(world, b, `sail boat 2 to ${at}`))
  return { ...it, boat, r }
}

test("a beaten boat with a hero aboard escapes to the nearest free shore beside it, cargo and all", () => {
  const { world, a, b, boat } = seaBattle(8, ({ r }) => {
    r[8]!.x = 890
  })
  // Beside 8 lie 7, which is Beta's, and 9, which is nobody's.
  assert.ok(world.boats.includes(boat))
  assert.deepEqual([boat.regionId, boat.workers, boat.soldiers, boat.resources.food, hero(a).boatId, heroPower(hero(a))], [9, 6, 0, 20, 1, 3])
  assert.equal(world.boats.find((item) => item.nationId === b.id)!.regionId, 8, "the victor has the shore")
  assert.match(told(world, a), /beaten off .* with your hero aboard it got away to the shores of/)
  assert.match(told(world, b), /drove away the boat/)
})

test("the escape is over a sea link too, and passes by shores that another boat holds", () => {
  const { boat, r } = seaBattle(8, ({ world, a, r }) => {
    r[8]!.seaNeighbors = [20]
    r[20]!.seaNeighbors = [8]
    world.boats.push({ ...structuredClone(world.boats[0]!), id: 99, nationId: a.id, regionId: 9 })
  })
  assert.equal(boat.regionId, 20)
  assert.ok(r)
})

test("orders of a boat that is driven off end, and the crew away on them come back aboard", () => {
  for (const job of ["fish", "sail"]) {
    const { world, a, boat } = seaBattle(8, ({ world, a }) => {
      const order = command(world, a, job === "fish" ? "fish boat 1 with 4 workers" : "sail boat 1 to 1")
      order.resolvesAtTick = 999
    })
    const order = world.orders.find((item) => item.type === job && item.nationId === a.id)!
    assert.deepEqual([order.status, order.lockedWorkers, boat.workers, boat.resources.food], ["interrupted", 0, 6, 20], job)
    assert.ok(statusFor(world, a.id)!.orders.length === 0)
    assert.match(told(world, a), /is called off/)
  }
})

test("with no shore to flee to, a beaten boat goes down and the hero with it", () => {
  const { world, a, boat } = seaBattle(8, ({ b, r }) => {
    r[9]!.ownerId = b.id
  })
  assert.ok(!world.boats.includes(boat))
  assert.equal(a.hero, null)
  assert.match(told(world, a), /your hero went down with it\. A lost hero never returns/)
})

test("a hero adds nothing to a fight between boats, and a boat without one sinks as before", () => {
  const { world, a, r } = coast(3, "powerful")
  finish(world, command(world, a, "assemble boat at 3 with 2 soldiers and hero"))
  world.boats.push({ ...structuredClone(world.boats[0]!), id: 50, nationId: world.nations[1]!.id, regionId: 1, soldiers: 5 })
  finish(world, command(world, a, "sail boat 1 to 1"))
  assert.deepEqual([world.boats[0]!.regionId, world.boats.length], [3, 2], "2 against 5 loses, though 2 + 15 would win")
  world.boats[0]!.soldiers = 10
  finish(world, command(world, a, "sail boat 1 to 1"))
  assert.deepEqual([world.boats[0]!.regionId, world.boats.length], [1, 1])
  assert.ok(r)
})

test("a boat sunk while it is being built is reported as lost, and one with a hero aboard puts to sea unfinished", () => {
  for (const crew of ["2 workers", "hero"]) {
    const { world, a, b, r } = coast(3)
    finish(world, command(world, b, "assemble boat at 4 with 10 soldiers"))
    const build = command(world, a, `assemble boat at 3 with ${crew}`)
    build.resolvesAtTick = world.tick + 9
    finish(world, command(world, b, "sail boat 1 to 3"))
    advanceTick(world)
    assert.equal(build.status, "interrupted")
    assert.ok(!told(world, a).includes("undefined"))
    if (crew === "hero") assert.deepEqual([world.boats.length, world.boats.find((boat) => boat.nationId === a.id)!.readyTick], [2, undefined])
    else assert.match(told(world, a), /Work on Boat 2 off .* ended: the boat was lost/)
    assert.ok(r)
  }
})

test("a captain halves the work on boats in its region, and the voyages of the boat it is aboard", () => {
  const plain = coast(3)
  const captain = coast(3, "captain")
  for (const it of [plain, captain]) for (const region of it.r) region.x *= 9
  const times = ({ world, a }: ReturnType<typeof row>) => {
    const build = command(world, a, "assemble boat at 3 with 5 workers and hero")
    finish(world, build)
    return [build.duration, command(world, a, "sail boat 1 to 1").duration]
  }
  assert.deepEqual(times(plain), [2, 9])
  assert.deepEqual(times(captain), [1, 5])
  const stays = coast(3, "captain")
  for (const region of stays.r) region.x *= 9
  const order = command(stays.world, stays.a, "assemble boat at 3 with 5 workers")
  assert.equal(order.duration, 1, "the hero need not go aboard")
  finish(stays.world, order)
  assert.equal(command(stays.world, stays.a, "sail boat 1 to 1").duration, 9, "but then the boat sails as usual")
  assert.equal(command(stays.world, stays.a, "assemble boat at 2 with 5 workers").duration, 2)
})

test("a surrender loses a hero at sea, and a save keeps one there", () => {
  const { world, a, b } = coast(3)
  finish(world, command(world, a, "assemble boat at 3 with 5 workers and hero"))
  assert.equal(normalizeWorld(JSON.parse(JSON.stringify(world)) as World).nations[0]!.hero!.boatId, 1)
  makeVassal(world, b, a)
  assert.equal(a.hero, null)
  assert.equal(world.boats.length, 1, "its crew sail on")
})

// ---- military intelligence ------------------------------------------------------------------------------------------

test("military intelligence shows regions two paths away and the abilities of heroes there, while the hero stands", () => {
  const { world, a, b, r } = learned(3, "military-intelligence")
  Object.assign(hero(b), { regionId: 5, abilities: ["knight", "medic"] })
  assert.deepEqual([...regionsWithinReach(world, 3)].sort((x, y) => x - y), [1, 2, 3, 4, 5])
  const seen = () => buildInfo(world, a.id)!.borderRegions
  assert.deepEqual(seen().map((sheet) => sheet.id), [4, 5])
  const sheet = seen().find((item) => item.id === 5)!
  assert.deepEqual([sheet.hero, sheet.heroAbilities!.map((item) => item.name)], [b.name, ["Knight", "Medic"]])
  assert.match(refusal(world, a, "attack 5 with 5 soldiers"), /No owned region/, "it sees farther, but its armies reach no farther")

  hero(b).regionId = 6
  assert.ok(!JSON.stringify(buildInfo(world, a.id)).includes("Knight"), "three paths away")
  hero(b).regionId = 4
  assert.ok(seen()[0]!.heroAbilities)
  assert.equal(JSON.stringify(buildInfo(world, b.id)).includes("Military intelligence"), false, "the other side sees no abilities")
  for (const region of r) region.x *= 9
  command(world, a, "move hero to 2")
  assert.deepEqual([seen().map((item) => item.id), seen()[0]!.heroAbilities], [[4], undefined], "gone once it sets out")
})
