import assert from "node:assert/strict"
import { test } from "node:test"
import type { Outcome } from "../sim/types.js"
import { isFaithful, narrateOutcome, numbersIn } from "./narrate.js"

const outcome: Outcome = {
  orderId: "o1",
  nationId: "test",
  type: "attack",
  success: true,
  interrupted: false,
  numbers: { regionId: 10, attackerLosses: 6, defenderLosses: 8, survivors: 22, loot: 14 },
  summary: "Attack from region 15 on Oakfen (region 10) won. Attacker losses 6. Defender losses 8. Survivors 22. Loot 14.",
}

const input = {
  type: outcome.type,
  success: outcome.success,
  interrupted: outcome.interrupted,
  summary: outcome.summary,
  numbers: outcome.numbers,
}

test("numbersIn finds integers and decimals", () => {
  assert.deepEqual(numbersIn("Lost 6 of 28, then 1.5"), [6, 28, 1.5])
  assert.deepEqual(numbersIn("no figures"), [])
})

test("narration may reuse the recorded figures but not invent new ones", () => {
  assert.equal(isFaithful("Our banners crossed the ford and 22 returned, 6 fallen.", input), true)
  assert.equal(isFaithful("A thousand 500 horsemen charged.", input), false)
  assert.equal(isFaithful("", input), false)
  assert.equal(isFaithful("x".repeat(401), input), false)
})

test("narrateOutcome returns null without a narrator, on failure, on timeout and on embellishment", async () => {
  assert.equal(await narrateOutcome(outcome), null)
  assert.equal(await narrateOutcome(outcome, async () => "Oakfen fell at dawn."), "Oakfen fell at dawn.")
  assert.equal(await narrateOutcome(outcome, async () => "  Oakfen\n fell\tat dawn. "), "Oakfen fell at dawn.")
  assert.equal(await narrateOutcome(outcome, async () => "Oakfen fell with 999 dead."), null)
  assert.equal(await narrateOutcome(outcome, async () => { throw new Error("boom") }), null)
  assert.equal(await narrateOutcome(outcome, () => new Promise(() => undefined), 20), null)
})
