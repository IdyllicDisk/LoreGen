/** A stretch of event text: plain words, or the name of a region. */
export type TextPart = string | { name: string; regionId: number }

/**
 * Splits an event's text at every region it names. Longer names win, so "Central Asia (excluding Kazakhstan)" is one place
 * and not also Kazakhstan, and a nation called "New Fenmoor" is not mistaken for the region of Fenmoor.
 */
export function splitPlaces(text: string, regions: readonly { id: number; name: string }[], nations: readonly { name: string }[] = []): TextPart[] {
  const ids = new Map(regions.map((region) => [region.name, region.id]))
  const names = [...new Set([...ids.keys(), ...nations.map((nation) => nation.name)])].filter(Boolean).sort((a, b) => b.length - a.length)
  if (!names.length) return [text]
  const any = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")
  const parts: TextPart[] = []
  let plain = ""
  let from = 0
  for (const match of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?![\\p{L}\\p{N}])`, "gu"))) {
    const name = match[0]
    const regionId = ids.get(name)
    if (regionId === undefined) continue // a nation: left as plain words
    plain += text.slice(from, match.index)
    if (plain) parts.push(plain)
    plain = ""
    parts.push({ name, regionId })
    from = match.index + name.length
  }
  plain += text.slice(from)
  if (plain) parts.push(plain)
  return parts
}
