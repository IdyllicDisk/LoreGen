import assert from "node:assert/strict"
import { test } from "node:test"
import {
  AXES,
  BROKE_DISBAND_CHANCE,
  BROKE_MORALE_LOSS,
  DEFAULT_TAX,
  acceptOrder,
  advanceTick,
  claimNation,
  createWorld,
  economyOf,
  normalizeWorld,
  setTax,
  statusFor,
  taxIncome,
  taxMoraleLoss,
  upkeepCost,
} from "./index.js"
import { botTaxTarget, preferredTax, setBotTaxes } from "./complex/taxes.js"
import type { Personality } from "./complex/personality.js"
import type { Nation, Region, World } from "./index.js"

function quietWorld(): World {
  return createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false })
}

function claim(world: World, name = "Ardent"): { nation: Nation; home: Region } {
  const result = claimNation(world, name)
  assert.ok(result.ok)
  return { nation: result.nation, home: result.region }
}

const people = (region: Region) => region.workers + region.soldiers + region.farmers

test("upkeep is twice the base: 2 per square root of regions plus 2 per square root of soldiers, rounded up once", () => {
  assert.equal(upkeepCost(1, 0), 2)
  assert.equal(upkeepCost(1, 1), 4)
  assert.equal(upkeepCost(4, 0), 4)
  assert.equal(upkeepCost(4, 9), 10)
  assert.equal(upkeepCost(3, 10), Math.ceil(2 * (Math.sqrt(3) + Math.sqrt(10))))
  assert.equal(upkeepCost(2, 0), 3, "2.83 rounds up once; doubling an already rounded 2 would give 4")
  assert.equal(upkeepCost(0, 0), 0)
})

test("below 50 morale a region pays less tax in proportion to its morale", () => {
  assert.equal(taxIncome(100, 10, 10), 2, "5.5 x 0.2 = 1.1")
  assert.equal(taxIncome(100, 30, 10), 4, "6.5 x 0.6 = 3.9")
  assert.equal(taxIncome(100, 25, 100), 32, "62.5 x 0.5 = 31.25")
  assert.equal(taxIncome(100, 50, 10), 8, "full from 50")
  assert.equal(taxIncome(100, 70, 10), 9)
  assert.equal(taxIncome(100, 0, 100), 0, "no morale, no tax")
  assert.equal(taxIncome(150, 50, 7), 7, "an exact 7 is not rounded up to 8")
})

test("tax income is (people + morale) x rate x 0.5, rounded up, from 50 morale", () => {
  assert.equal(taxIncome(40, 60, 10), 5)
  assert.equal(taxIncome(41, 60, 10), 6, "5.05 rounds up")
  assert.equal(taxIncome(40, 60, 100), 50)
  assert.equal(taxIncome(40, 60, 0), 0)
  assert.equal(taxIncome(25, 50, 33), Math.ceil(75 * 0.33 * 0.5))
})

test("morale lost to taxes is (rate x 10 - 1) rounded up, which is -1 at 0%, 0 up to 10% and 1 at 11%", () => {
  assert.equal(taxMoraleLoss(0), -1)
  assert.equal(taxMoraleLoss(1), 0)
  assert.equal(taxMoraleLoss(10), 0)
  assert.equal(taxMoraleLoss(11), 1)
  assert.equal(taxMoraleLoss(20), 1)
  assert.equal(taxMoraleLoss(21), 2)
  assert.equal(taxMoraleLoss(100), 9)
})

test("each tick the nation collects tax from every region, pays upkeep, and each region loses the morale the tax costs", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  nation.tax = 30
  home.morale = 50
  const wealth = nation.wealth
  const income = taxIncome(people(home), 50, 30)
  const upkeep = upkeepCost(1, home.soldiers)
  advanceTick(world)
  assert.equal(nation.wealth, wealth + income - upkeep)
  assert.equal(home.morale, 50 - taxMoraleLoss(30))
})

test("people away on orders still count towards the region's population for taxes", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  nation.tax = 100
  home.morale = 40
  const idle = economyOf(world, nation).income
  const result = acceptOrder(world, nation.id, { type: "develop", focus: "farm", targetRegionId: home.id, workers: 5 })
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(economyOf(world, nation).income, idle, "5 workers on a job change nothing")
  assert.equal(idle, taxIncome(people(home) + 5, 40, 100), "the 5 away are counted with the people at home")
})

test("soldiers on commands count towards upkeep", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  home.soldiers = 16
  const standing = economyOf(world, nation).upkeep
  assert.equal(standing, upkeepCost(1, 16))
  const neighbour = world.regions.find((region) => home.neighbors.includes(region.id) && region.ownerId === null)!
  neighbour.ownerId = nation.id
  neighbour.soldiers = 0
  const both = economyOf(world, nation).upkeep
  assert.equal(both, upkeepCost(2, 16))
  const result = acceptOrder(world, nation.id, { type: "move", fromRegionId: home.id, targetRegionId: neighbour.id, unit: "soldiers", soldiers: 9 })
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(home.soldiers, 7, "9 soldiers left the region on the command")
  assert.equal(economyOf(world, nation).upkeep, both, "the 9 on the command are still counted")
})

test("wealth never drops below zero", () => {
  const world = quietWorld()
  const { nation } = claim(world)
  nation.tax = 0
  nation.wealth = 1
  advanceTick(world)
  assert.equal(nation.wealth, 0)
})

test("a nation that starts a tick with no wealth loses 2 morale in every region, on top of the tax effect", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  const second = world.regions.find((region) => region.ownerId === null)!
  second.ownerId = nation.id
  nation.tax = 10
  nation.wealth = 0
  for (const region of [home, second]) region.morale = 50
  advanceTick(world)
  for (const region of [home, second]) assert.equal(region.morale, 50 - BROKE_MORALE_LOSS)
  assert.ok(world.log.some((entry) => entry.audience === nation.id && /treasury/i.test(entry.text)))
})

test("an empty treasury takes morale no lower than 20, and never raises a region already below that", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  nation.tax = 10
  for (const [start, after] of [[22, 20], [21, 20], [20, 20], [7, 7], [0, 0]] as const) {
    nation.wealth = 0
    home.morale = start
    home.soldiers = 0
    advanceTick(world)
    assert.equal(home.morale, after, `from ${start}`)
  }
})

test("with an empty treasury each region has a 1% chance a tick that one soldier disbands", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  nation.tax = 0
  home.soldiers = 100000
  const ticks = 20000
  for (let i = 0; i < ticks; i++) {
    nation.wealth = 0
    const before = home.soldiers
    advanceTick(world)
    assert.ok(before - home.soldiers === 0 || before - home.soldiers === 1)
  }
  const gone = 100000 - home.soldiers
  assert.ok(Math.abs(gone / ticks - BROKE_DISBAND_CHANCE) < 0.003, `${gone} of ${ticks} ticks`)
  assert.ok(world.log.some((entry) => entry.audience === nation.id && entry.text === `A soldier has disbanded in ${home.name} (region ${home.id}) due to a lack of pay.`))

  nation.wealth = 1_000_000_000
  const paid = home.soldiers
  for (let i = 0; i < 2000; i++) advanceTick(world)
  assert.equal(home.soldiers, paid, "nobody disbands while there is money")
})

test("a nation that has wealth does not lose that morale", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  nation.tax = 10
  home.morale = 50
  advanceTick(world)
  assert.equal(home.morale, 50)
})

test("spending the last wealth on a trade this tick is not counted as being broke", () => {
  const world = quietWorld()
  const { nation, home } = claim(world)
  nation.tax = 10
  home.morale = 50
  nation.wealth = 30
  home.popMax = people(home) + 10
  const result = acceptOrder(world, nation.id, { type: "trade", targetRegionId: home.id, unit: "workers", wealth: 30 })
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(nation.wealth, 0)
  advanceTick(world)
  assert.equal(home.morale, 50, "the treasury was not empty before the trade was bought")
  advanceTick(world)
  assert.equal(nation.spent, 0)
})

test("setTax takes whole numbers from 0 to 100 and refuses everything else", () => {
  const world = quietWorld()
  const { nation } = claim(world)
  assert.ok(setTax(world, nation.id, 0).ok)
  assert.equal(nation.tax, 0)
  assert.ok(setTax(world, nation.id, 100).ok)
  assert.equal(nation.tax, 100)
  for (const bad of [-1, 101, 12.5, Number.NaN, "20", null, undefined, Infinity]) {
    const result = setTax(world, nation.id, bad)
    assert.equal(result.ok, false, String(bad))
  }
  assert.equal(nation.tax, 100, "refused values change nothing")
  assert.equal(setTax(world, "nobody", 5).ok, false)
})

test("new nations start at the default rate, and older saves without one count as the default", () => {
  const world = quietWorld()
  const { nation } = claim(world)
  assert.equal(economyOf(world, nation).tax, DEFAULT_TAX)
  const old = JSON.parse(JSON.stringify(world)) as World
  delete old.economy
  for (const item of old.nations) delete item.tax
  const loaded = normalizeWorld(old)
  assert.equal(economyOf(loaded, loaded.nations.find((item) => item.id === nation.id)!).tax, DEFAULT_TAX)
})

test("the status view reports the rate, income, upkeep and morale effect", () => {
  const world = quietWorld()
  const { nation } = claim(world)
  nation.tax = 40
  const status = statusFor(world, nation.id)!
  assert.deepEqual(status.economy, economyOf(world, nation))
  assert.equal(status.economy.tax, 40)
})

test("economy: false switches taxes and upkeep off", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: false, populationGrowth: false, economy: false })
  const { nation } = claim(world)
  const wealth = nation.wealth
  advanceTick(world)
  assert.equal(nation.wealth, wealth)
})

// ---- bots ----

function profile(values: Partial<Personality>): Personality {
  return { ...Object.fromEntries(AXES.map((axis) => [axis, 0.5])), ...values } as Personality
}

test("more aggressive governments favour higher taxes", () => {
  const meek = preferredTax(profile({ aggression: 0 }))
  const middling = preferredTax(profile({ aggression: 0.5 }))
  const fierce = preferredTax(profile({ aggression: 1 }))
  assert.ok(meek < middling && middling < fierce, `${meek} < ${middling} < ${fierce}`)
  assert.ok(meek >= 0 && fierce <= 100)
})

test("a bot lowers taxes as morale falls and raises them when its treasury is poor", () => {
  const p = profile({})
  const happy = botTaxTarget(p, { average: 80, lowest: 70 }, 500, 5)
  const unhappy = botTaxTarget(p, { average: 20, lowest: 10 }, 500, 5)
  assert.ok(unhappy < happy, `${unhappy} < ${happy}`)
  assert.ok(unhappy <= 10, "near revolt a bot taxes no more than 10%, which costs no morale")
  const rich = botTaxTarget(p, { average: 60, lowest: 50 }, 5000, 5)
  const poor = botTaxTarget(p, { average: 60, lowest: 50 }, 0, 5)
  assert.ok(poor > rich, `${poor} > ${rich}`)
})

test("bots change their rate by at most 5 a tick unless their people are close to revolt", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: true, populationGrowth: false })
  const bot = world.nations.find((nation) => nation.isBot)!
  const regions = world.regions.filter((region) => region.ownerId === bot.id)
  for (const region of regions) region.morale = 70
  bot.tax = 10
  bot.wealth = 0
  setBotTaxes(world)
  assert.ok(Math.abs(bot.tax - 10) <= 5)
  bot.tax = 60
  for (const region of regions) region.morale = 5
  setBotTaxes(world)
  assert.ok(bot.tax <= 10, `in a crisis the rate drops at once: ${bot.tax}`)
})

test("bots never touch a player's rate", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: true, populationGrowth: false })
  const { nation } = claim(world)
  nation.tax = 77
  for (let i = 0; i < 10; i += 1) advanceTick(world)
  assert.equal(nation.tax, 77)
})

test("over a long run bots keep their regions out of revolt more often than a flat 100% tax would", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: true, populationGrowth: false })
  for (let i = 0; i < 60; i += 1) advanceTick(world)
  for (const bot of world.nations.filter((nation) => nation.isBot)) {
    const owned = world.regions.filter((region) => region.ownerId === bot.id)
    if (owned.length === 0) continue
    assert.ok(bot.tax !== undefined && bot.tax >= 0 && bot.tax <= 100)
    assert.ok(Number.isInteger(bot.tax))
    const average = owned.reduce((sum, region) => sum + region.morale, 0) / owned.length
    assert.ok(average > 10, `${bot.name} average morale ${average} at tax ${bot.tax}`)
  }
})
