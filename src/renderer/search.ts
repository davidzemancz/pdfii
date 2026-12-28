// Hledání v textu strany bez ohledu na velikost písmen, diakritiku, zalomení řádků a rozdělení slov na jejich konci.

/** Místo v textu strany: pořadí úseku, jak ho vrací pdf.js, a znak v něm. */
export interface Position { item: number; offset: number }
export interface Match { start: Position; end: Position }
/** Jeden znak zjednodušeného textu a odkud do kud v úseku `item` sahá jeho předloha. */
interface Char { char: string; item: number; from: number; to: number }
/** Zjednodušený text strany. `joined` je stejný text se slovy rozdělenými na konci řádku spojenými v jedno, pokud na straně nějaká jsou. */
export interface PageText { text: string; chars: Char[]; joined?: PageText }

const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/ // měkké rozdělovníky a mezery nulové šířky

function simplify(char: string): string {
  if (/\s/.test(char)) return ' '
  return (char < '\x80' ? char : char.normalize('NFD').replace(/\p{M}/gu, '')).toLowerCase()
}

const toText = (chars: Char[]): PageText => ({ text: chars.map(({ char }) => char).join(''), chars })

export function readText(parts: { str: string; hasEOL: boolean }[]): PageText {
  const chars: Char[] = []
  const hyphens = new Set<Char>() // rozdělovníky na konci řádku
  const isHyphen = () => /[-\u2010]/.test(chars.at(-1)?.char ?? '') && /\p{L}/u.test(chars.at(-2)?.char ?? '')
  const add = (simple: string, item: number, from: number, to: number) => {
    if (simple === ' ' && (chars.at(-1)?.char ?? ' ') === ' ') return // více mezer platí za jednu
    for (const char of simple.split('')) chars.push({ char, item, from, to })
  }
  parts.forEach(({ str, hasEOL }, item) => {
    let offset = 0
    for (const char of str) {
      const end = offset + char.length
      const simple = INVISIBLE.test(char) ? '' : simplify(char)
      const last = chars.at(-1)
      if (simple) add(simple, item, offset, end)
      else if (last?.item === item && last.to === offset) last.to = end // samostatná diakritika patří k předchozímu písmenu
      offset = end
    }
    if (!hasEOL) return
    if (isHyphen()) hyphens.add(chars.at(-1)!) // bez mezery, slovo na dalším řádku pokračuje
    else add(' ', item, offset, offset)
  })
  const page = toText(chars)
  return hyphens.size ? { ...page, joined: toText(chars.filter((c) => !hyphens.has(c))) } : page
}

function find({ text, chars }: PageText, wanted: string): Match[] {
  const matches: Match[] = []
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
    const [first, last] = [chars[at], chars[at + wanted.length - 1]]
    matches.push({ start: { item: first.item, offset: first.from }, end: { item: last.item, offset: last.to } })
  }
  return matches
}

export function findMatches(page: PageText, query: string): Match[] {
  const wanted = readText([{ str: query, hasEOL: false }]).text.trim()
  if (!wanted) return []
  const matches = find(page, wanted)
  if (!page.joined) return matches
  // Slovo „e-mail“ rozdělené přesně v místě spojovníku se má najít s ním i bez něj.
  const key = ({ start }: Match) => `${start.item}:${start.offset}`
  const known = new Set(matches.map(key))
  return [...matches, ...find(page.joined, wanted).filter((m) => !known.has(key(m)))]
    .sort((a, b) => a.start.item - b.start.item || a.start.offset - b.start.offset)
}
