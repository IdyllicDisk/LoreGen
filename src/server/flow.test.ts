import assert from "node:assert/strict"
import { test } from "node:test"
import { CAMPAIGN_STAGES, DEFAULT_MODE, GAME_MODES, MAP_CHOICES, REMATCH_MS, STAGE_MS, campaignTickSeconds, castMapVote, castVote, closeMapVote, lobbyFlow, mapVoteCounts, mapVoteOpen, playingFlow, restoreFlow, startMapVote, voteCounts, winningMap, winningMode } from "./flow.js"
import type { Flow, ModeId } from "./flow.js"

/** A lobby in which the given nations vote in order. */
function lobbyWith(...votes: [string, ModeId][]): Flow {
  const flow = lobbyFlow(60_000)
  for (const [nation, mode] of votes) assert.ok(castVote(flow, nation, mode).ok)
  return flow
}

test("the three modes run at one tick every 5 minutes (campaign, to start with), every 45 seconds and every 25 seconds, and classic is the default", () => {
  assert.deepEqual(
    GAME_MODES.map((mode) => [mode.id, mode.label, mode.tickSeconds]),
    [
      ["campaign", "Campaign", 300],
      ["classic", "Classic", 45],
      ["frenzy", "Frenzy", 25],
    ],
  )
  assert.equal(DEFAULT_MODE, "classic")
  assert.equal(STAGE_MS, 5 * 60_000, "each of the two votes lasts five minutes")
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

// ---- the map vote ----------------------------------------------------------------------------------------------------

test("a lobby opens on the map vote: random land or the world map, a toss-up when nobody votes", () => {
  assert.deepEqual(MAP_CHOICES.map((map) => [map.id, map.label]), [["random", "Random land"], ["world", "World map"]])
  const flow = lobbyFlow(1000)
  assert.equal(flow.stage, "map")
  assert.equal(winningMap(flow, 0), "random", "no votes: a low coin gives the random land")
  assert.equal(winningMap(flow, 0.49), "random")
  assert.equal(winningMap(flow, 0.5), "world", "no votes: a high coin gives the world map")
  assert.equal(winningMap(flow, 0.99), "world")
  assert.deepEqual(castMapVote(flow, "v1", "world"), { ok: true, message: "You voted for the world map." })
  assert.deepEqual(castMapVote(flow, "v1", "world"), { ok: false, message: "You have already voted for the world map." })
  assert.equal(winningMap(flow), "world")
  assert.equal(winningMap(flow, 0), "world", "the coin matters only when nobody voted")
  assert.ok(castMapVote(flow, "v2", "random").ok)
  assert.equal(winningMap(flow), "world", "a tie goes to the map that got there first")
  assert.ok(castMapVote(flow, "v3", "random").ok)
  assert.deepEqual(mapVoteCounts(flow), { random: 2, world: 1 })
  assert.equal(winningMap(flow), "random")
  assert.deepEqual(castMapVote(flow, "v3", null), { ok: true, message: "Your map vote has been removed." })
  assert.equal(castMapVote(flow, "v3", "moon" as "world").ok, false)
})

test("the map vote waits for Start: its clock does not run, and then lasts one stage", () => {
  const flow = lobbyFlow(1000)
  assert.equal(flow.lobbyEndsAt, null)
  assert.equal(mapVoteOpen(flow), false)
  assert.deepEqual(startMapVote(flow, 10_000, STAGE_MS), { ok: true, message: "The voting has started." })
  assert.equal(flow.lobbyEndsAt, 10_000 + STAGE_MS)
  assert.equal(mapVoteOpen(flow), true)
  assert.deepEqual(startMapVote(flow, 20_000, STAGE_MS), { ok: false, message: "The voting has already started." })
  assert.equal(flow.lobbyEndsAt, 10_000 + STAGE_MS, "pressing Start again changes nothing")
  assert.equal(startMapVote(playingFlow(1000), 0, STAGE_MS).ok, false)
  const speed = lobbyFlow(1000)
  speed.stage = "speed"
  assert.equal(startMapVote(speed, 0, STAGE_MS).ok, false)
})

test("a map vote nobody cast is settled by the coin when the vote closes", () => {
  const low = lobbyFlow(1000)
  low.lobbyEndsAt = 5000
  assert.equal(closeMapVote(low, 5000, STAGE_MS, 0.1), "random")
  const high = lobbyFlow(1000)
  high.lobbyEndsAt = 5000
  assert.equal(closeMapVote(high, 5000, STAGE_MS, 0.9), "world")
})

test("campaign starts at 5 minutes a tick and slows once half the players reach skill 2, 3, 4 and 5", () => {
  assert.deepEqual(CAMPAIGN_STAGES.map((stage) => [stage.skill, stage.tickSeconds]), [[1, 300], [2, 600], [3, 3600], [4, 7200], [5, 10_800]])
  assert.equal(campaignTickSeconds([]), 300, "nobody yet")
  assert.equal(campaignTickSeconds([1, 1, 1, 1]), 300)
  assert.equal(campaignTickSeconds([2, 1, 1, 1]), 300, "one of four is under half")
  assert.equal(campaignTickSeconds([2, 2, 1, 1]), 600, "exactly half counts")
  assert.equal(campaignTickSeconds([3, 2, 1]), 600, "two of three have skill 2, but only one has skill 3")
  assert.equal(campaignTickSeconds([3, 3, 1]), 3600, "an hour at skill 3")
  assert.equal(campaignTickSeconds([4, 4, 1, 1]), 7200, "2 hours at skill 4")
  assert.equal(campaignTickSeconds([5, 1]), 10_800, "3 hours at skill 5")
  assert.equal(campaignTickSeconds([5, 4, 2]), 7200, "two of three reached skill 4, one of three skill 5")
  assert.equal(campaignTickSeconds([2]), 600, "a lone player sets the pace")
})

test("closing the map vote opens the speed vote for another full stage, and map votes are then refused", () => {
  const flow = lobbyFlow(1000)
  flow.lobbyEndsAt = 5000
  castMapVote(flow, "v1", "world")
  assert.equal(closeMapVote(flow, 5000, STAGE_MS), "world")
  assert.equal(flow.stage, "speed")
  assert.equal(flow.lobbyEndsAt, 5000 + STAGE_MS)
  assert.deepEqual(castMapVote(flow, "v2", "random"), { ok: false, message: "The map vote is closed." })
  assert.deepEqual(castMapVote(playingFlow(1000), "v2", "random"), { ok: false, message: "The map vote is closed." })
})

test("a saved lobby keeps its stage and map votes, and an older lobby save is at the speed vote", () => {
  const flow = lobbyFlow(1000)
  castMapVote(flow, "v1", "world")
  flow.lobbyEndsAt = 99
  assert.deepEqual(restoreFlow(JSON.parse(JSON.stringify(flow))), flow)
  const old = { phase: "lobby", lobbyEndsAt: 5, votes: {}, voteSeq: 0, mode: null, tickMs: 1000, endedAt: null }
  const restored = restoreFlow(old)!
  assert.equal(restored.stage, "speed", "before the map vote existed, the lobby was the speed vote")
  assert.deepEqual(restored.mapVotes, {})
  assert.equal(restoreFlow({ ...flow, mapVotes: { v: { mode: "moon", seq: 1 } } }), null)
  assert.equal(restoreFlow({ ...flow, mapVotes: [] }), null)
})
