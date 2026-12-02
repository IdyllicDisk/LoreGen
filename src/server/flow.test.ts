import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_MODE, GAME_MODES, LOBBY_MS, REMATCH_MS, castVote, lobbyFlow, playingFlow, restoreFlow, voteCounts, winningMode } from "./flow.js"
import type { Flow, ModeId } from "./flow.js"

/** A lobby in which the given nations vote in order. */
function lobbyWith(...votes: [string, ModeId][]): Flow {
  const flow = lobbyFlow(60_000)
  for (const [nation, mode] of votes) assert.ok(castVote(flow, nation, mode).ok)
  return flow
}

test("the three modes run at one tick every 45 minutes, every 45 seconds and every 25 seconds, and classic is the default", () => {
  assert.deepEqual(
    GAME_MODES.map((mode) => [mode.id, mode.label, mode.tickSeconds]),
    [
      ["campaign", "Campaign", 2700],
      ["classic", "Classic", 45],
      ["frenzy", "Frenzy", 25],
    ],
  )
  assert.equal(DEFAULT_MODE, "classic")
  assert.equal(LOBBY_MS, 10 * 60_000)
  assert.equal(REMATCH_MS, 10 * 60_000)
})

test("with no votes the game is classic, and otherwise the most votes win", () => {
  assert.equal(winningMode(lobbyFlow(1000)), "classic")
  assert.equal(winningMode(lobbyWith(["a", "frenzy"])), "frenzy")
  assert.equal(winningMode(lobbyWith(["a", "campaign"], ["b", "frenzy"], ["c", "frenzy"])), "frenzy", "two beat one, however early the one was")
  assert.deepEqual(voteCounts(lobbyWith(["a", "campaign"], ["b", "frenzy"], ["c", "frenzy"])), { campaign: 1, classic: 0, frenzy: 2 })
})

test("a tie goes to the mode that reached the tied score first", () => {
  // One vote each: the earliest vote wins.
  assert.equal(winningMode(lobbyWith(["a", "frenzy"], ["b", "campaign"])), "frenzy")
  assert.equal(winningMode(lobbyWith(["a", "campaign"], ["b", "classic"], ["c", "frenzy"])), "campaign")

  // Two each. Campaign has the first vote, but classic reaches 2 before campaign does.
  assert.equal(winningMode(lobbyWith(["a", "campaign"], ["b", "classic"], ["c", "classic"], ["d", "campaign"])), "classic")
  // The same votes the other way round.
  assert.equal(winningMode(lobbyWith(["a", "classic"], ["b", "campaign"], ["c", "campaign"], ["d", "classic"])), "campaign")

  // Three-way tie on two votes: whoever got its second vote in first.
  const three = lobbyWith(["a", "campaign"], ["b", "classic"], ["c", "frenzy"], ["d", "frenzy"], ["e", "classic"], ["f", "campaign"])
  assert.deepEqual(voteCounts(three), { campaign: 2, classic: 2, frenzy: 2 })
  assert.equal(winningMode(three), "frenzy")

  // Only the leaders count: a mode that is behind cannot win by having reached a lower score earlier.
  assert.equal(winningMode(lobbyWith(["a", "campaign"], ["b", "classic"], ["c", "classic"], ["d", "frenzy"])), "classic")
})

test("a changed or removed vote moves a mode's place in the race", () => {
  const flow = lobbyWith(["a", "campaign"], ["b", "classic"])
  assert.equal(winningMode(flow), "campaign", "tied at one, campaign got there first")
  assert.ok(castVote(flow, "a", null).ok)
  assert.equal(winningMode(flow), "classic", "with a's vote gone, classic leads")
  assert.ok(castVote(flow, "a", "campaign").ok)
  assert.equal(winningMode(flow), "classic", "a's new vote came after b's, so classic reached one first")

  const switched = lobbyWith(["a", "campaign"], ["b", "classic"])
  assert.ok(castVote(switched, "a", "classic").ok)
  assert.deepEqual(voteCounts(switched), { campaign: 0, classic: 2, frenzy: 0 }, "changing a vote moves it, it does not add one")
  assert.equal(winningMode(switched), "classic")
})

test("each nation holds at most one vote, can change it, and can take it back", () => {
  const flow = lobbyFlow(1000)
  assert.deepEqual(castVote(flow, "a", "frenzy"), { ok: true, message: "You voted for Frenzy." })
  assert.deepEqual(castVote(flow, "a", "frenzy"), { ok: false, message: "You have already voted for Frenzy." })
  assert.equal(flow.voteSeq, 1, "repeating a vote does not take a new place")
  assert.deepEqual(castVote(flow, "a", "campaign"), { ok: true, message: "You changed your vote to Campaign." })
  assert.equal(Object.keys(flow.votes).length, 1)
  assert.deepEqual(castVote(flow, "a", null), { ok: true, message: "Your vote has been removed." })
  assert.deepEqual(castVote(flow, "a", null), { ok: false, message: "You have no vote to remove." })
  assert.equal(castVote(flow, "a", "bogus" as ModeId).ok, false)
  assert.deepEqual(voteCounts(flow), { campaign: 0, classic: 0, frenzy: 0 })
})

test("a saved flow is rebuilt exactly, and a damaged one is refused", () => {
  const flow = lobbyWith(["a", "frenzy"], ["b", "campaign"])
  flow.lobbyEndsAt = 123_456
  assert.deepEqual(restoreFlow(JSON.parse(JSON.stringify(flow))), flow)
  const playing = playingFlow(45_000)
  playing.mode = "classic"
  playing.endedAt = 99
  assert.deepEqual(restoreFlow(JSON.parse(JSON.stringify(playing))), playing)

  for (const bad of [
    null,
    "lobby",
    [],
    { ...flow, phase: "paused" },
    { ...flow, tickMs: 0 },
    { ...flow, tickMs: "fast" },
    { ...flow, lobbyEndsAt: "soon" },
    { ...flow, mode: "turbo" },
    { ...flow, votes: [] },
    { ...flow, votes: { a: { mode: "turbo", seq: 1 } } },
    { ...flow, votes: { a: { mode: "frenzy", seq: "1" } } },
    { ...flow, voteSeq: Number.NaN },
  ]) {
    assert.equal(restoreFlow(JSON.parse(JSON.stringify(bad ?? null))), null, JSON.stringify(bad))
  }
})
