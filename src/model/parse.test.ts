import assert from "node:assert/strict"
import { test } from "node:test"
import { claimNation, createWorld } from "../sim/index.js"
import { parseCommand } from "./parse.js"

function setup() {
  const world = createWorld({ seed: 42, randomEvents: false, botsEnabled: false })
  const claimed = claimNation(world, "Test Realm")
  assert.ok(claimed.ok)
  const spare = world.regions.filter((region) => region.id !== claimed.region.id && region.ownerId === null)
  return { world, nationId: claimed.nation.id, home: claimed.region, a: spare[0]!, b: spare[1]! }
}

test("develop commands resolve regions by name or number", () => {
  const { world, nationId, home, a } = setup()
  const byName = parseCommand(`Develop farm at ${home.name.toUpperCase()} with 10 workers`, world, nationId)
  assert.deepEqual(byName, { ok: true, draft: { type: "develop", targetRegionId: home.id, workers: 10, focus: "farm" } })
  const byNumber = parseCommand(`develop ore at region ${a.id} with 4`, world, nationId)
  assert.deepEqual(byNumber, { ok: true, draft: { type: "develop", targetRegionId: a.id, workers: 4, focus: "ore" } })
})

test("move commands set the right unit field", () => {
  const { world, nationId, home, a } = setup()
  const workers = parseCommand(`move 5 workers from ${home.name} to ${a.name}`, world, nationId)
  assert.deepEqual(workers, { ok: true, draft: { type: "move", targetRegionId: a.id, fromRegionId: home.id, unit: "workers", workers: 5 } })
  const soldiers = parseCommand(`move 3 soldier from ${home.id} to ${a.id}`, world, nationId)
  assert.deepEqual(soldiers, { ok: true, draft: { type: "move", targetRegionId: a.id, fromRegionId: home.id, unit: "soldiers", soldiers: 3 } })
})

test("attack commands accept an optional origin", () => {
  const { world, nationId, home, a } = setup()
  assert.deepEqual(parseCommand(`attack ${a.name} with 12 soldiers`, world, nationId), {
    ok: true,
    draft: { type: "attack", targetRegionId: a.id, soldiers: 12 },
  })
  assert.deepEqual(parseCommand(`attack ${a.name} from ${home.name} with 12`, world, nationId), {
    ok: true,
    draft: { type: "attack", targetRegionId: a.id, soldiers: 12, fromRegionId: home.id },
  })
})

test("declare commands resolve nations by name and refuse declaring on yourself", () => {
  const { world, nationId } = setup()
  assert.deepEqual(parseCommand("declare alliance with River League for 50 ticks", world, nationId), {
    ok: true,
    draft: { type: "declare", stance: "alliance", targetRegionId: -1, allyNationId: "river-league", ticks: 50 },
  })
  assert.deepEqual(parseCommand("declare war on ashen compact", world, nationId), {
    ok: true,
    draft: { type: "declare", stance: "war", targetRegionId: -1, allyNationId: "ashen-compact" },
  })
  assert.deepEqual(parseCommand("Declare Peace with River League", world, nationId), {
    ok: true,
    draft: { type: "declare", stance: "peace", targetRegionId: -1, allyNationId: "river-league" },
  })
  assert.equal(parseCommand("declare war on Test Realm", world, nationId).ok, false)
  assert.equal(parseCommand("declare war on River League for 10 ticks", world, nationId).ok, false, "only an alliance has a length")
  const vague = parseCommand("declare friendship with River League", world, nationId)
  assert.match(vague.ok ? "" : vague.message, /Declare war, peace, alliance or surrender/)
  const old = parseCommand("ally River League for 50 ticks", world, nationId)
  assert.match(old.ok ? "" : old.message, /declare alliance with/, "the old ally command points to the new one")
})

test("an alliance declaration must say how long it lasts", () => {
  const { world, nationId } = setup()
  const missing = parseCommand("declare alliance with River League", world, nationId)
  assert.equal(missing.ok, false)
  assert.match(missing.ok ? "" : missing.message, /how long/)
  // The number itself is judged by the simulation, so odd values reach it unchanged.
  const odd = parseCommand("declare alliance with River League for 2.5 ticks", world, nationId)
  assert.deepEqual(odd.ok && odd.draft.ticks, 2.5)
  assert.equal(parseCommand("declare alliance with Nobody At All for 5 ticks", world, nationId).ok, false)
})

test("move carries resources as well as people", () => {
  const { world, nationId, home } = setup()
  const a = world.regions.find((region) => region.id !== home.id)!
  for (const kind of ["food", "timber", "ore", "stone"] as const) {
    assert.deepEqual(parseCommand(`move 12 ${kind} from ${home.name} to ${a.name}`, world, nationId), {
      ok: true,
      draft: { type: "move", targetRegionId: a.id, fromRegionId: home.id, unit: kind, amount: 12 },
    })
  }
  assert.deepEqual(parseCommand(`MOVE 3 Stone from ${home.id} to ${a.id}`, world, nationId), {
    ok: true,
    draft: { type: "move", targetRegionId: a.id, fromRegionId: home.id, unit: "stone", amount: 3 },
  })
  assert.equal(parseCommand(`move 5 gold from ${home.name} to ${a.name}`, world, nationId).ok, false)
})

test("enlist, mine, train, expand and bolster parse, with materials checked", () => {
  const { world, nationId, home } = setup()
  assert.deepEqual(parseCommand(`enlist 5 workers at ${home.name}`, world, nationId), {
    ok: true,
    draft: { type: "enlist", targetRegionId: home.id, workers: 5 },
  })
  assert.deepEqual(parseCommand(`Enlist 7 in region ${home.id}`, world, nationId), {
    ok: true,
    draft: { type: "enlist", targetRegionId: home.id, workers: 7 },
  })
  assert.deepEqual(parseCommand(`settle 5 workers at ${home.name}`, world, nationId), {
    ok: true,
    draft: { type: "settle", targetRegionId: home.id, workers: 5 },
  })
  assert.deepEqual(parseCommand(`Settle 9 in region ${home.id}`, world, nationId), {
    ok: true,
    draft: { type: "settle", targetRegionId: home.id, workers: 9 },
  })
  assert.deepEqual(parseCommand(`settle 3 workers as farmers at ${home.name}`, world, nationId), {
    ok: true,
    draft: { type: "settle", targetRegionId: home.id, workers: 3 },
  })
  assert.deepEqual(parseCommand(`mine stone at ${home.name} with 6 workers`, world, nationId), {
    ok: true,
    draft: { type: "mine", targetRegionId: home.id, workers: 6, focus: "stone" },
  })
  assert.deepEqual(parseCommand(`train ${home.name} with 20 ore and 5 workers`, world, nationId), {
    ok: true,
    draft: { type: "train", targetRegionId: home.id, amount: 20, workers: 5 },
  })
  assert.deepEqual(parseCommand(`Expand at ${home.name} with 15 timber and 8 workers`, world, nationId), {
    ok: true,
    draft: { type: "expand", targetRegionId: home.id, amount: 15, workers: 8 },
  })
  assert.deepEqual(parseCommand(`bolster ${home.name} with 4 workers and 12 stone`, world, nationId), {
    ok: true,
    draft: { type: "bolster", targetRegionId: home.id, amount: 12, workers: 4 },
  })
  const wrongMaterial = parseCommand(`train ${home.name} with 20 stone and 5 workers`, world, nationId)
  assert.equal(wrongMaterial.ok, false)
  if (!wrongMaterial.ok) assert.match(wrongMaterial.message, /uses ore/)
  const missingWorkers = parseCommand(`bolster ${home.name} with 12 stone`, world, nationId)
  assert.equal(missingWorkers.ok, false)
  if (!missingWorkers.ok) assert.match(missingWorkers.message, /how many workers/)
  assert.equal(parseCommand(`mine farm at ${home.name} with 3 workers`, world, nationId).ok, false)
})

test("bad input gets a helpful refusal, not an exception", () => {
  const { world, nationId } = setup()
  for (const text of ["", "   ", "dance", "develop farm at Nowhere with 3", "attack 9999 with 5", "move x workers from 1 to 2", "a".repeat(500)]) {
    const result = parseCommand(text, world, nationId)
    assert.equal(result.ok, false, `"${text.slice(0, 20)}" should fail`)
    if (!result.ok) assert.ok(result.message.length > 0)
  }
  assert.equal(parseCommand(42 as unknown as string, world, nationId).ok, false)
})

test("trade commands name the wealth, the goods and, optionally, the region", () => {
  const { world, nationId, home, a } = setup()
  assert.deepEqual(parseCommand(`trade 100 wealth for ore at ${a.name}`, world, nationId), {
    ok: true,
    draft: { type: "trade", targetRegionId: a.id, wealth: 100, unit: "ore" },
  })
  assert.deepEqual(parseCommand(`Trade 50 for FOOD`, world, nationId), {
    ok: true,
    draft: { type: "trade", targetRegionId: -1, wealth: 50, unit: "food" },
  })
  for (const unit of ["soldier", "soldiers", "farmer", "farmers"]) {
    const refused = parseCommand(`trade 70 wealth for ${unit} in region ${home.id}`, world, nationId)
    assert.equal(refused.ok, false, unit)
    if (!refused.ok) assert.match(refused.message, /not soldiers or farmers/)
  }
  assert.deepEqual(parseCommand(`trade 20 wealth for workers to ${home.name}`, world, nationId), {
    ok: true,
    draft: { type: "trade", targetRegionId: home.id, wealth: 20, unit: "workers" },
  })
})

test("trade amounts that are not multiples of 10 reach the simulation unchanged, so it can refuse them", () => {
  const { world, nationId } = setup()
  for (const text of ["15", "12.5", "-10", "0", "1"]) {
    const parsed = parseCommand(`trade ${text} wealth for ore`, world, nationId)
    assert.ok(parsed.ok, text)
    if (parsed.ok) assert.equal(parsed.draft.wealth, Number(text))
  }
})

test("a trade command that makes no sense says what it needs", () => {
  const { world, nationId } = setup()
  assert.match((parseCommand("trade ore", world, nationId) as { message: string }).message, /how much wealth and what to buy/)
  assert.match((parseCommand("trade 100 wealth for gold", world, nationId) as { message: string }).message, /how much wealth and what to buy/)
  assert.match((parseCommand("trade", world, nationId) as { message: string }).message, /how much wealth and what to buy/)
  assert.match((parseCommand("trade 100 wealth for ore at Nowhereville", world, nationId) as { message: string }).message, /do not know a region/)
  assert.match((parseCommand("trade 100 wealth for ore at region 9999", world, nationId) as { message: string }).message, /no region 9999/)
})

test("the hero can be named in move and attack commands, alone or with soldiers", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: false })
  const [from, to] = [world.regions[3]!, world.regions[5]!]
  const parse = (text: string) => parseCommand(text, world, "nobody")
  const lone = { type: "move", targetRegionId: to.id, hero: true }
  const group = { ...lone, unit: "soldiers", soldiers: 10 }
  for (const [text, draft] of [
    [`move hero to ${to.name}`, lone],
    [`Move my hero to region ${to.id}`, lone],
    [`move hero from ${from.name} to ${to.name}`, { ...lone, fromRegionId: from.id }],
    [`move 10 soldiers and hero to ${to.name}`, group],
    [`move hero and 10 soldiers from ${from.name} to ${to.name}`, { ...group, fromRegionId: from.id }],
    [`attack ${to.name} with hero`, { type: "attack", targetRegionId: to.id, hero: true }],
    [`attack ${to.name} from ${from.name} with 10 soldiers and hero`, { type: "attack", targetRegionId: to.id, hero: true, fromRegionId: from.id, soldiers: 10 }],
    [`attack ${to.id} with hero and 10`, { type: "attack", targetRegionId: to.id, hero: true, soldiers: 10 }],
    [`move 10 soldiers from ${from.name} to ${to.name}`, { type: "move", targetRegionId: to.id, fromRegionId: from.id, unit: "soldiers", soldiers: 10 }],
    [`attack ${to.name} with 10 soldiers`, { type: "attack", targetRegionId: to.id, soldiers: 10 }],
  ] as [string, object][]) {
    assert.deepEqual(parse(text), { ok: true, draft }, text)
  }
  for (const [text, message] of [
    [`attack ${to.name} with 5 workers and hero`, /alone or with soldiers/],
    [`move 10 food and hero to ${to.name}`, /alone or with soldiers/],
    ["move hero to Nowhere", /do not know a region/],
    [`move hero ${to.name}`, /Say where your hero goes/],
  ] as [string, RegExp][]) {
    const result = parse(text)
    assert.ok(!result.ok && message.test(result.message), text)
  }
})

test("the hero can go aboard a boat, named among its cargo", () => {
  const world = createWorld({ randomEvents: false, botsEnabled: false })
  const at = world.regions[3]!
  const parse = (text: string) => parseCommand(text, world, "nobody")
  assert.deepEqual(parse(`assemble boat at ${at.name} with hero`), { ok: true, draft: { type: "assemble", targetRegionId: at.id, hero: true, cargo: {} } })
  assert.deepEqual(parse(`assemble boat at ${at.name} with 5 workers, 10 food and my hero`), { ok: true, draft: { type: "assemble", targetRegionId: at.id, workers: 5, hero: true, cargo: { food: 10 } } })
})
