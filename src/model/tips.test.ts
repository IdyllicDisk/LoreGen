import assert from "node:assert/strict"
import { test } from "node:test"
import { MODE_TIPS, NATION_TIPS, ORDER_TIPS, REGION_TIPS, TABLE_COLUMNS, boatHover, orderTipKey, regionHover } from "../client/tips.js"
import {
  BROKE_MORALE_LOSS,
  taxMoraleLoss,
  ALLIANCE_COOLDOWN_TICKS,
  ALLIANCE_MAX_TICKS,
  ALLIANCE_REQUEST_TTL_TICKS,
  WAR_MORALE_PENALTY,
  DECLARE_TICKS,
  BANDIT_MAX_SOLDIERS,
  BANDIT_STEAL_MAX,
  DEFENSE_CAP,
  DEVELOP_FARMABILITY_WEAR,
  EXTRACT_PRICE,
  FARMABILITY_REGROWTH,
  FARMABILITY_REGROW_TICKS,
  FARMER_HARVEST_FARMABILITY,
  FARMER_HARVEST_FOOD,
  FOOD_UPKEEP_DIVISOR,
  FORTIFIED_MIN_DEFENSE,
  FASTEST_HARVEST_FARMERS,
  MINE_TICKS,
  POP_MAX_CAP,
  RAIN_FARMABILITY_GAIN,
  SNOW_FARMABILITY_LOSS,
  STORM_FARMABILITY_LOSS,
  RECRUIT_TRAINING,
  RIOT_HEALTH_LOSS_MAX,
  RIOT_MORALE_BELOW,
  SOLDIER_DEATH_MORALE_LOSS,
  UNREST_MIN_PEOPLE,
  banditChance,
  BASE_SKILL,
  SKILL_REGIONS,
  STARVATION_MORALE_LOSS,
  HARSH_WEATHER_HEALTH_LOSS,
  HEALTH_PER_BIRTH,
  HERO_SOLDIERS_PER_POWER,
  HERO_START_POWER,
  HERO_TRAVEL_TRAINING,
  HERO_WOUND_CHANCE,
  HUNGER_HEALTH_LOSS_MAX,
  HUNGER_HEALTH_LOSS_MIN,
  ASSEMBLE_TICKS,
  LAND_TICKS,
  SAIL_LENGTH_PER_TICK,
  SAIL_MIN_TICKS,
  TRADE_TICKS,
  TRADE_WEALTH_PER_UNIT,
  TRAINING_CAP,
  harvestInterval,
  slotLimit,
} from "../sim/formulas.js"
import {
  ABILITIES,
  ARMORED_DEFENSE,
  DUELIST_POWER,
  FOLK_HERO_MORALE,
  HERO_MAX_ABILITIES,
  HERO_REACH,
  INDUSTRIAL_FARMABILITY,
  MEDIC_HEALTH,
  MERCHANT_MAX,
  MERCHANT_MIN,
  SIEGE_TACTICS_HEALTH,
  SIEGE_WEAPONS_DEFENSE,
} from "../sim/abilities.js"
import { COMMAND_HELP } from "./parse.js"

const everyTip = (): string => [...Object.values(ORDER_TIPS), ...Object.values(REGION_TIPS), ...Object.values(NATION_TIPS)].map((tip) => tip.text).join("\n")

test("every command has hover text with what it does, a pro and a con", () => {
  const verbs = COMMAND_HELP.map((line) => orderTipKey(line))
  assert.ok(verbs.every((verb) => verb !== null), "every help line starts with an order that has a tip")
  assert.deepEqual([...new Set(verbs)].sort(), Object.keys(ORDER_TIPS).sort(), "no tip without a command, no command without a tip")
  for (const [key, tip] of Object.entries(ORDER_TIPS)) {
    assert.ok(tip.title.length > 0 && tip.text.length > 20, `${key} says what it does`)
    assert.ok(tip.pros && tip.pros.length > 10, `${key} gives an upside`)
    assert.ok(tip.cons && tip.cons.length > 10, `${key} gives a downside`)
  }
})

test("the boat tips quote the simulation's own numbers", () => {
  assert.ok(ORDER_TIPS.assemble!.text.includes(`after ${ASSEMBLE_TICKS} ticks`))
  assert.ok(ORDER_TIPS.land!.text.includes(`after ${LAND_TICKS} ticks`))
  assert.ok(ORDER_TIPS.sail!.text.includes(`1 tick for every ${SAIL_LENGTH_PER_TICK} of path length`))
  assert.ok(ORDER_TIPS.sail!.text.includes(`at least ${SAIL_MIN_TICKS}`))
  assert.equal(orderTipKey("assemble boat at Redridge with 5 workers"), "assemble")
  assert.equal(orderTipKey("sail boat 2 to Redridge"), "sail")
  assert.equal(orderTipKey("fish with Boat 2 off Redridge with 4 workers"), "fish")
  assert.equal(orderTipKey("land Boat 2 at Redridge"), "land")
  const hover = boatHover({ id: 2, name: "Boat 2", regionName: "Redridge", ownerName: "Rivals" })
  assert.equal(hover.title, "Boat 2")
  assert.ok(hover.lines.join(" ").includes("only for your own boats and boats beside them"))
  const own = boatHover(
    { id: 2, name: "Boat 2", regionName: "Redridge", ownerName: "Mine" },
    { workers: 5, soldiers: 2, farmers: 1, fishing: 3, food: 40, timber: 0, ore: 0, stone: 0, training: 10, health: 50, morale: 60, order: "sail Boat 2 to Fenmoor", assembling: false, unrest: null },
  )
  assert.ok(own.lines.join("\n").includes("(+3 fishing)"))
  assert.ok(own.lines.join("\n").includes("Busy: sail Boat 2 to Fenmoor"))
  const beside = boatHover(
    { id: 3, name: "Boat 3", regionName: "Fenmoor", ownerName: "Rivals" },
    { workers: 5, soldiers: 2, farmers: 1, fishing: 0, food: 40, timber: 0, ore: 0, stone: 0, training: 10, health: 50, morale: 60, order: null, assembling: false, unrest: null },
    false,
  )
  assert.ok(beside.lines.join("\n").includes("Workers 5"), "a boat beside yours shows what is aboard")
  assert.ok(!beside.lines.join("\n").includes("Idle"), "but not what it is doing")
  assert.ok(ORDER_TIPS.fish!.text.includes("never wears") || ORDER_TIPS.fish!.pros!.includes("never wears"))
})

test("an order is found from a command, from the order list's wording, and never from a stray word", () => {
  assert.equal(orderTipKey("develop farm at Redridge with 10 workers"), "develop")
  assert.equal(orderTipKey("  Settle 5 workers at Redridge"), "settle")
  assert.equal(orderTipKey("declare alliance with Rivals for 100 ticks"), "declare-alliance")
  assert.equal(orderTipKey("declare war on Rivals"), "declare-war")
  assert.equal(orderTipKey("declare peace with Rivals"), "declare-peace")
  assert.equal(orderTipKey("declare nonsense"), null)
  assert.equal(orderTipKey("hello there"), null)
  assert.equal(orderTipKey("constructor at x"), null, "object prototype names are not orders")
  assert.equal(orderTipKey(""), null)
})

test("every abbreviation in the region tables and every figure on the nation panel has hover text", () => {
  const labels = TABLE_COLUMNS.map((column) => column.label)
  assert.equal(new Set(labels).size, labels.length)
  const order = labels.filter((label) => ["Wkr", "Sol", "Frm", "Pop"].includes(label))
  assert.deepEqual(order, ["Wkr", "Sol", "Frm", "Pop"], "farmers sit between soldiers and population")
  assert.equal(TABLE_COLUMNS.find((column) => column.label === "Frm")!.tip, "farmers")
  for (const column of TABLE_COLUMNS) {
    const tip = REGION_TIPS[column.tip]
    assert.ok(tip, `${column.label} points at a tip`)
    assert.ok(tip.title.length > 0 && tip.text.length > 20)
  }
  for (const key of ["farmability", "weather", "workers", "soldiers", "farmers", "population", "training", "defense", "health", "morale", "food", "timber", "ore", "stone", "terrain", "owner", "hero"]) {
    assert.ok(REGION_TIPS[key], `the region card explains ${key}`)
  }
  for (const label of ["Wealth", "Taxation", "Skill", "Actions in progress", "Regions", "Population", "Hero", "Abilities", "Alliances", "Wars", "Proposals sent", "Conflicts"]) {
    assert.ok(NATION_TIPS[label], `the nation panel explains ${label}`)
  }
})

test("the numbers in the hover text are the simulation's numbers", () => {
  const text = (tip: { text: string; pros?: string; cons?: string }): string => [tip.text, tip.pros, tip.cons].join(" ")

  const settle = text(ORDER_TIPS.settle!)
  assert.ok(!settle.includes("up to 45"), "no farmer limit is advertised")
  assert.ok(settle.includes(`harvests ${FARMER_HARVEST_FOOD} food`))
  const cycle = `(1 farmer takes ${harvestInterval(1)} ticks while ${FASTEST_HARVEST_FARMERS} farmers take ${harvestInterval(FASTEST_HARVEST_FARMERS)}, the fastest it gets)`
  assert.ok(settle.includes(`The more farmers in a region, the fewer ticks for it to produce food ${cycle}`))
  assert.ok(settle.includes(`wears ${Math.round(FARMER_HARVEST_FARMABILITY * 100)} points`))
  const farmers = REGION_TIPS.farmers!.text
  assert.ok(farmers.includes(`harvest ${FARMER_HARVEST_FOOD} food`) && farmers.includes("no limit on farmers"))
  assert.ok(farmers.includes(`The more farmers in a region, the fewer ticks for it to produce food ${cycle}`))
  assert.ok(farmers.includes(`wears ${Math.round(FARMER_HARVEST_FARMABILITY * 100)} farmability`))

  const develop = text(ORDER_TIPS.develop!)
  assert.ok(develop.includes(`${EXTRACT_PRICE.timber}, ${EXTRACT_PRICE.ore} and ${EXTRACT_PRICE.stone} wealth`))
  assert.ok(develop.includes(`${Math.round(DEVELOP_FARMABILITY_WEAR * 100)}% of the yield`))
  assert.ok(REGION_TIPS.timber!.text.includes(`${EXTRACT_PRICE.timber} wealth`))
  assert.ok(REGION_TIPS.ore!.text.includes(`${EXTRACT_PRICE.ore} wealth`))
  assert.ok(REGION_TIPS.stone!.text.includes(`${EXTRACT_PRICE.stone} wealth`))

  assert.ok(text(ORDER_TIPS.mine!).includes(`${MINE_TICKS} ticks`))
  assert.ok(text(ORDER_TIPS.enlist!).includes(`training ${RECRUIT_TRAINING}`))
  assert.ok(REGION_TIPS.training!.text.includes(`start at ${RECRUIT_TRAINING}`))
  assert.ok(text(ORDER_TIPS.train!).includes(`up to ${TRAINING_CAP}`))
  assert.ok(text(ORDER_TIPS.expand!).includes(`up to ${POP_MAX_CAP}`))
  assert.ok(text(ORDER_TIPS.bolster!).includes(`up to ${DEFENSE_CAP}`))
  assert.ok(text(ORDER_TIPS.bolster!).includes(`at ${FORTIFIED_MIN_DEFENSE} defense`))
  assert.ok(REGION_TIPS.defense!.text.includes(`At ${FORTIFIED_MIN_DEFENSE}`))

  const trade = text(ORDER_TIPS.trade!)
  assert.ok(trade.includes(`${TRADE_WEALTH_PER_UNIT} wealth for each unit`) && trade.includes(`${TRADE_TICKS} ticks later`))
  assert.ok(NATION_TIPS.Wealth!.text.includes(`${TRADE_WEALTH_PER_UNIT} wealth a unit`))
  assert.ok(NATION_TIPS.Taxation!.text.includes(`costs every region ${BROKE_MORALE_LOSS} morale a tick`), "the empty-treasury penalty matches the simulation")
  assert.ok(NATION_TIPS.Taxation!.text.includes(`up to ${taxMoraleLoss(100)} at 100%`) && NATION_TIPS.Taxation!.text.includes(`gains ${-taxMoraleLoss(0)}`), "the morale cost matches the simulation")

  const ally = text(ORDER_TIPS["declare-alliance"]!)
  assert.ok(ally.includes(`1 to ${ALLIANCE_MAX_TICKS} ticks`))
  assert.ok(ally.includes(`It takes ${DECLARE_TICKS} ticks to deliver; then they have ${ALLIANCE_REQUEST_TTL_TICKS} ticks to answer`))
  assert.ok(ally.includes(`repeated for ${ALLIANCE_COOLDOWN_TICKS} ticks`))
  const war = text(ORDER_TIPS["declare-war"]!)
  assert.ok(war.includes(`It takes ${DECLARE_TICKS} ticks`))
  assert.ok(war.includes(`cannot declare war on it again for ${ALLIANCE_COOLDOWN_TICKS} ticks`))
  assert.ok(war.includes(`after two declarations, at least ${ALLIANCE_COOLDOWN_TICKS} ticks apart`))
  assert.ok(war.includes(`If you were allied, the alliance ends and every region of yours loses ${WAR_MORALE_PENALTY} morale; war on anyone else costs no morale`))
  const peace = text(ORDER_TIPS["declare-peace"]!)
  assert.ok(peace.includes(`${ALLIANCE_REQUEST_TTL_TICKS} ticks to accept or decline`) && peace.includes(`repeated for ${ALLIANCE_COOLDOWN_TICKS} ticks`))
  assert.ok(text(ORDER_TIPS.attack!).includes("once you have declared war on it"))
  assert.ok(NATION_TIPS.Wars!.text.includes(`${WAR_MORALE_PENALTY} morale`))
  assert.ok(NATION_TIPS["Proposals sent"]!.text.includes(`after ${ALLIANCE_REQUEST_TTL_TICKS} ticks`))
  assert.ok(NATION_TIPS["Proposals sent"]!.text.includes(`repeated for ${ALLIANCE_COOLDOWN_TICKS}`))

  const land = REGION_TIPS.farmability!.text
  assert.ok(land.includes(`Rain adds ${Math.round(RAIN_FARMABILITY_GAIN * 100)} a tick`))
  assert.ok(land.includes(`a storm takes ${STORM_FARMABILITY_LOSS} a tick`))
  assert.ok(land.includes(`snow takes ${SNOW_FARMABILITY_LOSS} a tick`))
  assert.ok(land.includes(`gains ${Math.round(FARMABILITY_REGROWTH * 100)} every ${FARMABILITY_REGROW_TICKS} ticks`))
  assert.ok(land.includes(`${Math.round(DEVELOP_FARMABILITY_WEAR * 100)}% of the yield`))
  assert.ok(land.includes(`each farmer harvest wears ${Math.round(FARMER_HARVEST_FARMABILITY * 100)}`))

  assert.ok(REGION_TIPS.population!.text.includes(`1 food per ${FOOD_UPKEEP_DIVISOR} people`))
  assert.ok(REGION_TIPS.food!.text.includes(`1 per ${FOOD_UPKEEP_DIVISOR}`))
  assert.ok(REGION_TIPS.morale!.text.includes(`by ${STARVATION_MORALE_LOSS} a tick with no food`))
  assert.ok(REGION_TIPS.morale!.text.includes(`${WAR_MORALE_PENALTY} in every region when your nation declares war on an ally`))

  const conflicts = NATION_TIPS.Conflicts!.text
  assert.ok(conflicts.includes(`${UNREST_MIN_PEOPLE} or more workers and farmers`))
  assert.ok(conflicts.includes(`${BANDIT_MAX_SOLDIERS} or fewer soldiers (${Math.round(banditChance(0) * 100)}% a tick with none, ${Math.round(banditChance(BANDIT_MAX_SOLDIERS) * 100)}% with ${BANDIT_MAX_SOLDIERS})`))
  assert.ok(conflicts.includes(`steal 1 to ${BANDIT_STEAL_MAX} of one resource`))
  assert.ok(conflicts.includes(`${BANDIT_MAX_SOLDIERS + 1} soldiers drive them out`))
  assert.ok(conflicts.includes(`below ${RIOT_MORALE_BELOW} morale`) && conflicts.includes(`cost 1 to ${RIOT_HEALTH_LOSS_MAX} health`))
  const health = REGION_TIPS.health!.text
  assert.ok(health.includes(`falls ${HUNGER_HEALTH_LOSS_MIN} to ${HUNGER_HEALTH_LOSS_MAX} a tick in a region or boat that began the tick with no food`))
  assert.ok(health.includes(`${HARSH_WEATHER_HEALTH_LOSS} a tick under snow, heat or a storm`))
  assert.ok(health.includes(`every worker born adds ${HEALTH_PER_BIRTH}`))
  assert.ok(REGION_TIPS.food!.text.includes(`loses ${HUNGER_HEALTH_LOSS_MIN} to ${HUNGER_HEALTH_LOSS_MAX} health`))
  const morale = REGION_TIPS.morale!.text
  assert.ok(morale.includes(`Below ${RIOT_MORALE_BELOW} a riot can start`))
  assert.ok(morale.includes(`${SOLDIER_DEATH_MORALE_LOSS} when wildlife strikes or a rioter kills a soldier`))

  // The skill ladder: everyone starts at BASE_SKILL, and level BASE_SKILL + n comes with SKILL_REGIONS[n-1] regions and one more action slot.
  const ladder = SKILL_REGIONS.map((regions, index) => `${BASE_SKILL + index + 1} at ${regions}${index === 0 ? " regions" : ""}`).join(", ")
  assert.ok(NATION_TIPS.Skill!.text.includes(ladder), `skill tip lists ${ladder}`)
  assert.ok(NATION_TIPS.Skill!.text.includes(`starts at ${BASE_SKILL}`) && NATION_TIPS.Skill!.text.includes("two actions"))
  assert.ok(slotLimit(1) === slotLimit(0) + 1, "each skill level adds a slot")
  assert.ok(everyTip().length > 0)
})

test("hovering a region on the map shows a short card, with figures only where the player can see them", () => {
  const region = { id: 7, name: "Redridge", terrain: "hills", ownerName: "Rivals", marks: { village: true, castle: false, farmhouse: false, fortified: true } }
  const sheet = {
    farmabilityPct: 62, temperature: 18, condition: "rain", workers: 12, soldiers: 4, farmers: 3, popMax: 40, population: 25,
    training: 10, defense: 55, health: 80, morale: 70, food: 21, timber: 4, ore: 0, stone: 2,
  }
  const seen = regionHover(region, sheet)
  assert.equal(seen.title, "Redridge (region 7)")
  assert.equal(seen.lines[0], "hills · Rivals")
  assert.ok(seen.lines.includes("Shows: village, fortified"))
  assert.ok(seen.lines.includes("Farmability 62 · 18° rain"))
  assert.ok(seen.lines.includes("Workers 12 · soldiers 4 · farmers 3 · pop 25/40"))
  assert.ok(seen.lines.includes("Training 10 · defense 55 · health 80 · morale 70"))
  assert.ok(seen.lines.includes("Food 21 · timber 4 · ore 0 · stone 2"))

  const far = regionHover({ ...region, ownerName: null, marks: { village: false, castle: false, farmhouse: false, fortified: false } })
  assert.equal(far.lines[0], "hills · unclaimed")
  assert.equal(far.lines.length, 2, "no marks line, and no figures")
  assert.ok(!far.lines.some((line) => /\d/.test(line)), "nothing numeric leaks for a region out of sight")
})

test("every game mode and map has hover text, and the one the game falls back on is named", () => {
  const modes = ["campaign", "classic", "frenzy", "map-random", "map-world"]
  assert.deepEqual(Object.keys(MODE_TIPS).sort(), [...modes].sort())
  for (const id of modes) {
    const tip = MODE_TIPS[id]
    assert.ok(tip.text.length > 20 && tip.pros && tip.cons, id)
  }
  assert.match(MODE_TIPS.campaign.text, /every minute/)
  assert.match(MODE_TIPS.campaign.text, /2 hours at skill 3/)
  assert.match(MODE_TIPS.classic.text, /45 seconds/)
  assert.match(MODE_TIPS.frenzy.text, /25 seconds/)
  assert.match(MODE_TIPS.classic.pros ?? "", /if nobody votes/)
  assert.match(MODE_TIPS["map-world"]!.text, /55 regions/)
  assert.match(MODE_TIPS["map-world"]!.text, /India begins with 85/)
  assert.match(MODE_TIPS["map-random"]!.text, /20 to 100 regions/)
})

test("the hero tips quote the simulation's own numbers, and call what a hero learns its abilities", () => {
  assert.ok(NATION_TIPS.Hero!.text.includes(`fights like ${HERO_SOLDIERS_PER_POWER} soldiers`))
  assert.ok(NATION_TIPS.Hero!.text.includes(`starts at power ${HERO_START_POWER}`))
  assert.ok(ORDER_TIPS.move!.text.includes(`soldiers of training ${HERO_TRAVEL_TRAINING}`))
  assert.ok(ORDER_TIPS.attack!.cons!.includes(`a ${HERO_WOUND_CHANCE * 100}% chance of losing 1 power`))
  assert.ok(!/skill/i.test(NATION_TIPS.Hero!.text + NATION_TIPS.Abilities!.text + REGION_TIPS.hero!.text))
})

test("the ability descriptions quote the simulation's own numbers", () => {
  const says = (id: keyof typeof ABILITIES, ...parts: string[]): void => {
    for (const part of parts) assert.ok(ABILITIES[id].text.includes(part), `${id}: ${part}`)
  }
  says("siege-weapons", `loses ${SIEGE_WEAPONS_DEFENSE} defense`)
  says("armored", `${ARMORED_DEFENSE} more defense, up to ${DEFENSE_CAP}`)
  says("duelist", `${DUELIST_POWER} less power`)
  says("merchant", `${MERCHANT_MIN} to ${MERCHANT_MAX} food`)
  says("folk-hero", `gains ${FOLK_HERO_MORALE} morale`)
  says("medic", `gains ${MEDIC_HEALTH} health`)
  says("siege-tactics", `lose ${SIEGE_TACTICS_HEALTH} health`)
  says("industrial-technology", `gains ${INDUSTRIAL_FARMABILITY * 100} each tick`)
  says("infiltrator", `up to ${HERO_REACH} land paths`)
  says("military-intelligence", `up to ${HERO_REACH} land paths`)
  says("powerful", `+${ABILITIES.powerful.power} power`)
  assert.ok(NATION_TIPS.Abilities!.text.includes(`up to ${HERO_MAX_ABILITIES}`))
})
