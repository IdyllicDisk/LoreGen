import type { Outcome } from "../sim/types.js"

export interface NarrationInput {
  type: Outcome["type"]
  success: boolean
  interrupted: boolean
  summary: string
  numbers: Record<string, number>
}

/** Anything that can turn an outcome into flavour text, such as a language model. Optional. */
export type Narrator = (input: NarrationInput) => Promise<string | null | undefined>

const MAX_LENGTH = 400

export function numbersIn(text: string): number[] {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number)
}

/**
 * Narration may add colour but must not invent figures: every number it contains has to
 * appear in the outcome's own summary or recorded numbers.
 */
export function isFaithful(narration: string, input: NarrationInput): boolean {
  const text = narration.trim()
  if (!text || text.length > MAX_LENGTH) return false
  const allowed = new Set<number>(numbersIn(input.summary))
  for (const value of Object.values(input.numbers)) allowed.add(Math.abs(value))
  return numbersIn(text).every((n) => allowed.has(n))
}

/** Returns validated narration, or null when there is no narrator, it fails, times out or embellishes figures. */
export async function narrateOutcome(outcome: Outcome, narrator?: Narrator, timeoutMs = 10_000): Promise<string | null> {
  if (!narrator) return null
  const input: NarrationInput = {
    type: outcome.type,
    success: outcome.success,
    interrupted: outcome.interrupted,
    summary: outcome.summary,
    numbers: outcome.numbers,
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      narrator(input),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
      }),
    ])
    if (typeof result !== "string") return null
    const cleaned = result.replace(/\s+/g, " ").trim()
    return isFaithful(cleaned, input) ? cleaned : null
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}
