// How a game begins: a lobby in two stages. First everyone present votes on the map (a random landmass or the real world);
// nobody can found a nation yet. Then nations are founded on the winning map, and they vote on the speed of the game.
// When that vote closes the game plays at the winning speed. Pure functions over plain data, so the voting rules can be
// tested without a server.

import type { MapKind } from "../sim/types.js"

export type ModeId = "campaign" | "classic" | "frenzy"

export interface GameMode {
  id: ModeId
  label: string
  /** Wall-clock seconds per simulation tick. For a mode that escalates, the pace it starts at. */
  tickSeconds: number
  /** The pace lengthens as nations grow in skill: see CAMPAIGN_STAGES. */
  escalates?: boolean
}

export const GAME_MODES: readonly GameMode[] = [
  { id: "campaign", label: "Campaign", tickSeconds: 60, escalates: true },
  { id: "classic", label: "Classic", tickSeconds: 45 },
  { id: "frenzy", label: "Frenzy", tickSeconds: 25 },
]

/**
 * Campaign starts at one tick every minute and slows as the players grow: each stage applies once at least half of the
 * players have reached its skill (bots, vassals and wiped-out players are not counted). The pace only ever lengthens.
 */
export const CAMPAIGN_STAGES: readonly { skill: number; tickSeconds: number }[] = [
  { skill: 1, tickSeconds: 60 },
  { skill: 2, tickSeconds: 120 },
  { skill: 3, tickSeconds: 7200 },
  { skill: 4, tickSeconds: 10_800 },
  { skill: 5, tickSeconds: 14_400 },
]

/** Seconds per tick for a campaign whose players have these skills (one entry per player), before the never-speed-back-up rule. */
export function campaignTickSeconds(skills: readonly number[]): number {
  let seconds = CAMPAIGN_STAGES[0]!.tickSeconds
  if (skills.length === 0) return seconds
  for (const stage of CAMPAIGN_STAGES) {
    const reached = skills.filter((skill) => skill >= stage.skill).length
    if (reached * 2 >= skills.length) seconds = Math.max(seconds, stage.tickSeconds)
  }
  return seconds
}

/** The mode played when nobody votes. */
export const DEFAULT_MODE: ModeId = "classic"

export interface MapChoice {
  id: MapKind
  label: string
}

export const MAP_CHOICES: readonly MapChoice[] = [
  { id: "random", label: "Random land" },
  { id: "world", label: "World map" },
]

/** The map played when nobody votes is picked at random between the choices: a coin below this gives the random landmass, otherwise the world map. */
export const NO_VOTE_RANDOM_BELOW = 0.5

/** How long each stage of voting stays open: the map vote, then the speed vote. */
export const STAGE_MS = 5 * 60_000

/** How long a finished game stays on screen before a new lobby opens. */
export const REMATCH_MS = 10 * 60_000

export interface Vote<T = ModeId> {
  mode: T
  /** Order in which votes were cast. Casting a vote again, even for the same mode after removing it, takes a new place. */
  seq: number
}

export interface Flow {
  phase: "lobby" | "playing"
  /** Lobby only: "map" while the map is chosen (nobody may found a nation), then "speed" while nations vote on speed. */
  stage: "map" | "speed"
  /**
   * When the current stage closes. The map vote's clock starts when someone presses Start (null until then); the speed
   * vote's when the map vote closes, or, if nobody has founded a nation by the time it would close, when the first nation
   * is founded.
   */
  lobbyEndsAt: number | null
  /** Visitor id -> that visitor's map vote. Visitors are browsers: nobody has a nation yet. */
  mapVotes: Record<string, Vote<MapKind>>
  mapVoteSeq: number
  /** Nation id -> that nation's vote. */
  votes: Record<string, Vote>
  voteSeq: number
  /** The mode being played, once voting has closed. Null in a game that never had a vote. */
  mode: ModeId | null
  /** Wall-clock milliseconds per tick while playing. */
  tickMs: number
  /** True once an admin has set the tick length by hand: a campaign then stops slowing itself by skill. Cleared when a game starts. */
  tickPinned?: boolean
  /** When the game was found to be over, for the countdown to the next lobby. */
  endedAt: number | null
}

export function modeById(id: unknown): GameMode | undefined {
  return GAME_MODES.find((mode) => mode.id === id)
}

export function isModeId(value: unknown): value is ModeId {
  return modeById(value) !== undefined
}

/** A game already under way, ticking at the given speed (no lobby). */
export function playingFlow(tickMs: number): Flow {
  return { phase: "playing", stage: "speed", lobbyEndsAt: null, mapVotes: {}, mapVoteSeq: 0, votes: {}, voteSeq: 0, mode: null, tickMs, endedAt: null }
}

/** A fresh lobby, at the map vote. Its clock starts when the first player arrives. */
export function lobbyFlow(tickMs: number): Flow {
  return { phase: "lobby", stage: "map", lobbyEndsAt: null, mapVotes: {}, mapVoteSeq: 0, votes: {}, voteSeq: 0, mode: null, tickMs, endedAt: null }
}

export function mapById(id: unknown): MapChoice | undefined {
  return MAP_CHOICES.find((map) => map.id === id)
}

export function isMapId(value: unknown): value is MapKind {
  return mapById(value) !== undefined
}

export function mapVoteCounts(flow: Flow): Record<MapKind, number> {
  const counts: Record<MapKind, number> = { random: 0, world: 0 }
  for (const vote of Object.values(flow.mapVotes)) counts[vote.mode] += 1
  return counts
}

/**
 * The map with the most votes; a tie goes to the map that reached that score first. With no votes at all it is a toss-up
 * between the two: `coin` is a number from 0 up to (not including) 1, and below one half the land is random, otherwise it
 * is the world map.
 */
export function winningMap(flow: Flow, coin = 0): MapKind {
  return leader(MAP_CHOICES.map((map) => map.id), flow.mapVotes, coin < NO_VOTE_RANDOM_BELOW ? "random" : "world")
}

/** Whether the map vote has been opened by someone pressing Start. Before that its clock is not running and nobody can vote. */
export function mapVoteOpen(flow: Flow): boolean {
  return flow.phase === "lobby" && flow.stage === "map" && flow.lobbyEndsAt !== null
}

/** Opens the map vote: its clock starts now. Anyone present may do it, once. */
export function startMapVote(flow: Flow, at: number, stageMs: number): { ok: boolean; message: string } {
  if (flow.phase !== "lobby" || flow.stage !== "map") return { ok: false, message: "The voting has already started." }
  if (flow.lobbyEndsAt !== null) return { ok: false, message: "The voting has already started." }
  flow.lobbyEndsAt = at + stageMs
  return { ok: true, message: "The voting has started." }
}

/** Records, changes or (with null) removes a visitor's map vote. */
export function castMapVote(flow: Flow, voterId: string, map: MapKind | null): { ok: boolean; message: string } {
  if (flow.phase !== "lobby" || flow.stage !== "map") return { ok: false, message: "The map vote is closed." }
  const current = flow.mapVotes[voterId]
  if (map === null) {
    if (!current) return { ok: false, message: "You have no map vote to remove." }
    delete flow.mapVotes[voterId]
    return { ok: true, message: "Your map vote has been removed." }
  }
  const chosen = mapById(map)
  if (!chosen) return { ok: false, message: "That is not a map." }
  if (current?.mode === map) return { ok: false, message: `You have already voted for the ${chosen.label.toLowerCase()}.` }
  flow.mapVoteSeq += 1
  flow.mapVotes[voterId] = { mode: map, seq: flow.mapVoteSeq }
  return { ok: true, message: current ? `You changed your vote to the ${chosen.label.toLowerCase()}.` : `You voted for the ${chosen.label.toLowerCase()}.` }
}

/** The map vote has closed: the speed vote opens, and nations may be founded. Returns the map chosen. `coin` settles a vote nobody cast. */
export function closeMapVote(flow: Flow, at: number, stageMs: number, coin = 0): MapKind {
  const map = winningMap(flow, coin)
  flow.stage = "speed"
  flow.lobbyEndsAt = at + stageMs
  return map
}

/** Among `ids`, the one with the most votes; a tie goes to the one that reached that score first. */
function leader<T extends string>(ids: readonly T[], votes: Record<string, Vote<T>>, fallback: T): T {
  const counts = new Map<T, number>(ids.map((id) => [id, 0]))
  for (const vote of Object.values(votes)) counts.set(vote.mode, (counts.get(vote.mode) ?? 0) + 1)
  const best = Math.max(...ids.map((id) => counts.get(id) ?? 0))
  if (best === 0) return fallback
  const reachedAt = (id: T): number => {
    const seqs = Object.values(votes)
      .filter((vote) => vote.mode === id)
      .map((vote) => vote.seq)
      .sort((a, b) => a - b)
    return seqs[best - 1]!
  }
  const tied = ids.filter((id) => counts.get(id) === best)
  return tied.reduce((first, id) => (reachedAt(id) < reachedAt(first) ? id : first))
}

export function voteCounts(flow: Flow): Record<ModeId, number> {
  const counts: Record<ModeId, number> = { campaign: 0, classic: 0, frenzy: 0 }
  for (const vote of Object.values(flow.votes)) counts[vote.mode] += 1
  return counts
}

/**
 * The mode with the most votes. With no votes, the default. If several modes share the top score, the one that
 * reached that score first wins: the moment a mode reached the score is when its last needed vote was cast,
 * counting only the votes still standing.
 */
export function winningMode(flow: Flow): ModeId {
  return leader(GAME_MODES.map((mode) => mode.id), flow.votes, DEFAULT_MODE)
}

/** Records, changes or (with null) removes a nation's vote. */
export function castVote(flow: Flow, nationId: string, mode: ModeId | null): { ok: boolean; message: string } {
  const current = flow.votes[nationId]
  if (mode === null) {
    if (!current) return { ok: false, message: "You have no vote to remove." }
    delete flow.votes[nationId]
    return { ok: true, message: "Your vote has been removed." }
  }
  const chosen = modeById(mode)
  if (!chosen) return { ok: false, message: "That is not a game mode." }
  if (current?.mode === mode) return { ok: false, message: `You have already voted for ${chosen.label}.` }
  flow.voteSeq += 1
  flow.votes[nationId] = { mode, seq: flow.voteSeq }
  return { ok: true, message: current ? `You changed your vote to ${chosen.label}.` : `You voted for ${chosen.label}.` }
}

/** Rebuilds a Flow from a save, or returns null when the saved value is not usable. */
export function restoreFlow(raw: unknown): Flow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.phase !== "lobby" && r.phase !== "playing") return null
  const finiteOrNull = (value: unknown): number | null | undefined =>
    value === null ? null : typeof value === "number" && Number.isFinite(value) ? value : undefined
  const lobbyEndsAt = finiteOrNull(r.lobbyEndsAt)
  const endedAt = finiteOrNull(r.endedAt)
  if (lobbyEndsAt === undefined || endedAt === undefined) return null
  if (typeof r.tickMs !== "number" || !Number.isFinite(r.tickMs) || r.tickMs < 1) return null
  if (typeof r.voteSeq !== "number" || !Number.isFinite(r.voteSeq)) return null
  const mode = r.mode === null ? null : isModeId(r.mode) ? r.mode : undefined
  if (mode === undefined) return null
  if (!r.votes || typeof r.votes !== "object" || Array.isArray(r.votes)) return null
  const votes: Record<string, Vote> = {}
  for (const [nationId, value] of Object.entries(r.votes)) {
    const vote = value as Record<string, unknown> | null
    if (!vote || typeof vote !== "object" || !isModeId(vote.mode) || typeof vote.seq !== "number" || !Number.isFinite(vote.seq)) return null
    votes[nationId] = { mode: vote.mode, seq: vote.seq }
  }
  // Saves from before the map vote had only the speed vote: their lobby was already at that stage.
  const stage = r.stage === "map" || r.stage === "speed" ? r.stage : "speed"
  const mapVotes: Record<string, Vote<MapKind>> = {}
  if (r.mapVotes !== undefined) {
    if (!r.mapVotes || typeof r.mapVotes !== "object" || Array.isArray(r.mapVotes)) return null
    for (const [voterId, value] of Object.entries(r.mapVotes)) {
      const vote = value as Record<string, unknown> | null
      if (!vote || typeof vote !== "object" || !isMapId(vote.mode) || typeof vote.seq !== "number" || !Number.isFinite(vote.seq)) return null
      mapVotes[voterId] = { mode: vote.mode, seq: vote.seq }
    }
  }
  const mapVoteSeq = typeof r.mapVoteSeq === "number" && Number.isFinite(r.mapVoteSeq) ? r.mapVoteSeq : 0
  return { phase: r.phase, stage, lobbyEndsAt, mapVotes, mapVoteSeq, votes, voteSeq: r.voteSeq, mode, tickMs: Math.floor(r.tickMs), endedAt, ...(r.tickPinned === true ? { tickPinned: true } : {}) }
}
