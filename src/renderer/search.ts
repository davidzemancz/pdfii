// Hledání v textu strany bez ohledu na velikost písmen, diakritiku a zalomení řádků.

/** Místo v textu strany: pořadí úseku, jak ho vrací pdf.js, a znak v něm. */
export interface Position { item: number; offset: number }
export interface Match { start: Position; end: Position }
/** Zjednodušený text strany; `items` a `offsets` říkají, odkud který jeho znak pochází. */
export interface PageText { text: string; items: number[]; offsets: number[] }

function simplify(char: string): string {
  if (/\s/.test(char)) return ' '
  return (char < '\x80' ? char : char.normalize('NFD').replace(/\p{M}/gu, '')).toLowerCase()
}

export function readText(parts: { str: string; hasEOL: boolean }[]): PageText {
  const chars: string[] = []
  const items: number[] = []
  const offsets: number[] = []
  const add = (simple: string, item: number, offset: number) => {
    if (simple === ' ' && (chars.at(-1) ?? ' ') === ' ') return // více mezer platí za jednu
    for (let i = 0; i < simple.length; i++) { chars.push(simple[i]); items.push(item); offsets.push(offset) }
  }
  parts.forEach(({ str, hasEOL }, item) => {
    let offset = 0
    for (const char of str) { add(simplify(char), item, offset); offset += char.length }
    if (hasEOL) add(' ', item, offset)
  })
  return { text: chars.join(''), items, offsets }
}

export function findMatches({ text, items, offsets }: PageText, query: string): Match[] {
  const wanted = readText([{ str: query, hasEOL: false }]).text.trim()
  const matches: Match[] = []
  if (!wanted) return matches
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
    const last = at + wanted.length - 1
    matches.push({ start: { item: items[at], offset: offsets[at] }, end: { item: items[last], offset: offsets[last] + 1 } })
  }
  return matches
}
