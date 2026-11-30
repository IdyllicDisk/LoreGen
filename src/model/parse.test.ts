import assert from "node:assert/strict"
import { test } from "node:test"
import { claimNation, createWorld } from "../sim/index.js"
import { parseCommand } from "./parse.js"

function setup() {
  const world = createWorld({ randomEvents: false, botsEnabled: false })
  const claimed = claimNation(world, "Test Realm")
  assert.ok(claimed.ok)
  return { world, nationId: claimed.nation.id }
}

test("develop commands resolve regions by name or number", () => {
  const { world, nationId } = setup()
  const byName = parseCommand("Develop farm at Tidehome with 10 workers", world, nationId)
  assert.deepEqual(byName, { ok: true, draft: { type: "develop", targetRegionId: 15, workers: 10, focus: "farm" } })
  const byNumber = parseCommand("develop ore at region 18 with 4", world, nationId)
  assert.deepEqual(byNumber, { ok: true, draft: { type: "develop", targetRegionId: 18, workers: 4, focus: "ore" } })
})

test("move commands set the right unit field", () => {
  const { world, nationId } = setup()
  const workers = parseCommand("move 5 workers from Tidehome to Oakfen", world, nationId)
  assert.deepEqual(workers, { ok: true, draft: { type: "move", targetRegionId: 10, fromRegionId: 15, unit: "workers", workers: 5 } })
  const soldiers = parseCommand("move 3 soldier from 15 to 10", world, nationId)
  assert.deepEqual(soldiers, { ok: true, draft: { type: "move", targetRegionId: 10, fromRegionId: 15, unit: "soldiers", soldiers: 3 } })
})

test("attack commands accept an optional origin", () => {
  const { world, nationId } = setup()
  assert.deepEqual(parseCommand("attack Oakfen with 12 soldiers", world, nationId), {
    ok: true,
    draft: { type: "attack", targetRegionId: 10, soldiers: 12 },
  })
  assert.deepEqual(parseCommand("attack Oakfen from Tidehome with 12", world, nationId), {
    ok: true,
    draft: { type: "attack", targetRegionId: 10, soldiers: 12, fromRegionId: 15 },
  })
})

test("alliance commands resolve nations by name and refuse self-alliance", () => {
  const { world, nationId } = setup()
  assert.deepEqual(parseCommand("ally River League", world, nationId), {
    ok: true,
    draft: { type: "alliance", targetRegionId: -1, allyNationId: "river-league" },
  })
  assert.deepEqual(parseCommand("alliance with ashen compact", world, nationId), {
    ok: true,
    draft: { type: "alliance", targetRegionId: -1, allyNationId: "ashen-compact" },
  })
  const self = parseCommand("ally Test Realm", world, nationId)
  assert.equal(self.ok, false)
})

test("bad input gets a helpful refusal, not an exception", () => {
  const { world, nationId } = setup()
  for (const text of ["", "   ", "dance", "develop farm at Nowhere with 3", "attack 99 with 5", "move x workers from 1 to 2", "a".repeat(500)]) {
    const result = parseCommand(text, world, nationId)
    assert.equal(result.ok, false, `"${text.slice(0, 20)}" should fail`)
    if (!result.ok) assert.ok(result.message.length > 0)
  }
  assert.equal(parseCommand(42 as unknown as string, world, nationId).ok, false)
})
