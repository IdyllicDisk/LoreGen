// How a game begins: a lobby where nations vote on the speed of the game, then play at the winning speed.
// Pure functions over plain data, so the voting rules can be tested without a server.

export type ModeId = "campaign" | "classic" | "frenzy"

export interface GameMode {
  id: ModeId
  label: string
  /** Wall-clock seconds per simulation tick. */
  tickSeconds: number
}

export const GAME_MODES: readonly GameMode[] = [
  { id: "campaign", label: "Campaign", tickSeconds: 2700 },
  { id: "classic", label: "Classic", tickSeconds: 45 },
  { id: "frenzy", label: "Frenzy", tickSeconds: 25 },
]

/** The mode played when nobody votes. */
export const DEFAULT_MODE: ModeId = "classic"

/** How long voting stays open once the first nation is founded. */
export const LOBBY_MS = 10 * 60_000

/** How long a finished game stays on screen before a new lobby opens. */
export const REMATCH_MS = 10 * 60_000

export interface Vote {
  mode: ModeId
  /** Order in which votes were cast. Casting a vote again, even for the same mode after removing it, takes a new place. */
  seq: number
}

export interface Flow {
  phase: "lobby" | "playing"
  /** When voting closes. Null until the first nation is founded. */
  lobbyEndsAt: number | null
  /** Nation id -> that nation's vote. */
  votes: Record<string, Vote>
  voteSeq: number
  /** The mode being played, once voting has closed. Null in a game that never had a vote. */
  mode: ModeId | null
  /** Wall-clock milliseconds per tick while playing. */
  tickMs: number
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
  return { phase: "playing", lobbyEndsAt: null, votes: {}, voteSeq: 0, mode: null, tickMs, endedAt: null }
}

/** A fresh lobby. Its clock starts when the first nation is founded. */
export function lobbyFlow(tickMs: number): Flow {
  return { phase: "lobby", lobbyEndsAt: null, votes: {}, voteSeq: 0, mode: null, tickMs, endedAt: null }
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
  const counts = voteCounts(flow)
  const best = Math.max(...GAME_MODES.map((mode) => counts[mode.id]))
  if (best === 0) return DEFAULT_MODE
  const reachedAt = (id: ModeId): number => {
    const seqs = Object.values(flow.votes)
      .filter((vote) => vote.mode === id)
      .map((vote) => vote.seq)
      .sort((a, b) => a - b)
    return seqs[best - 1]!
  }
  const tied = GAME_MODES.filter((mode) => counts[mode.id] === best)
  return tied.reduce((first, mode) => (reachedAt(mode.id) < reachedAt(first.id) ? mode : first)).id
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
  return { phase: r.phase, lobbyEndsAt, votes, voteSeq: r.voteSeq, mode, tickMs: Math.floor(r.tickMs), endedAt }
}
