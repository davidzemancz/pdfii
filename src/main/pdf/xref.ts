// Objekty v PDF tak, jak je podle tabulek xref najde prohlížeč. pdf-lib je nečte: projde celý soubor a když je v něm objekt
// víckrát, platí pro něj poslední výskyt. V podvrženém souboru proto může vidět něco jiného než uživatel.
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFObject, PDFObjectParser, PDFRawStream, type PDFContext } from 'pdf-lib'

const N = PDFName.of
const SPACE = /[\0\t\n\f\r ]/

/** Kde objekt leží: přímo v souboru, nebo v proudu objektů. Uvolněný objekt neexistuje. */
export type Entry = { offset: number } | { stream: number; index: number } | 'free'
/** Jeden zápis do souboru: tabulka nebo proud xref se svou hlavičkou. */
export interface Section { at: number; isStream: boolean; dict: PDFDict; entries: Map<number, Entry> }

/** Soubor nejde přečíst tak, jak ho čte prohlížeč. */
export class XrefError extends Error {}
const fail = (what: string): never => { throw new XrefError(what) }

const streams = new WeakSet<PDFObject>()
/** Objekt je proud. `Xref` z něj čte jen slovník, obsah ne. */
export const isStream = (object: PDFObject) => streams.has(object)

export class Xref {
  /** Od nejnovější. Dřívější čte až `all`. */
  readonly sections: Section[]
  private readonly bytes: Uint8Array
  private readonly buffer: Buffer
  private readonly context: PDFContext
  /** Hotové objekty podle místa v souboru; verze téhož souboru je můžou sdílet. */
  private readonly parsed: Map<number, PDFObject>
  /** Rozbalené proudy objektů podle místa v souboru: obsah a pro každé pořadí číslo objektu a jeho začátek. */
  private readonly containers = new Map<number, { data: Uint8Array; objects: { num: number; at: number }[] }>()

  /** Přečte poslední zápis v `bytes`. */
  constructor(bytes: Uint8Array, context: PDFContext, parsed = new Map<number, PDFObject>()) {
    this.bytes = bytes
    this.buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.context = context
    this.parsed = parsed
    const at = this.buffer.lastIndexOf('startxref')
    const [, offset] = /^startxref\s+(\d+)/.exec(at < 0 ? '' : this.text(at, 60)) ?? fail('Chybí startxref.')
    this.sections = [this.section(Number(offset))]
  }

  /** Přečte i všechny dřívější zápisy. */
  all(): this {
    const seen = new Set(this.sections.map((s) => s.at))
    for (;;) {
      const prev = this.sections.at(-1)!.dict.get(N('Prev'))
      if (prev === undefined) return this
      if (!(prev instanceof PDFNumber) || seen.has(prev.asNumber())) return fail('Neplatný odkaz na dřívější xref.')
      seen.add(prev.asNumber())
      this.sections.push(this.section(prev.asNumber()))
    }
  }

  /** Platí nejnovější zápis, který objekt zmiňuje. */
  entry(num: number): Entry | undefined {
    for (const { entries } of this.sections) if (entries.has(num)) return entries.get(num)
    return undefined
  }

  /** Objekt daného čísla; u proudu jen jeho slovník. Když chybí nebo na uvedeném místě není, nevrátí nic. */
  object(num: number): PDFObject | undefined {
    const entry = this.entry(num)
    if (!entry || entry === 'free') return undefined
    if ('stream' in entry) return this.compressed(num, entry)
    const known = this.parsed.get(entry.offset)
    const start = this.bodyAt(num, entry.offset)
    if (start === undefined || known) return start === undefined ? undefined : known
    const object = this.parse(this.bytes, start)
    if (object) this.parsed.set(entry.offset, object)
    return object
  }

  /** Místo za hlavičkou `num gen obj`, pokud na `offset` opravdu je. */
  bodyAt(num: number, offset: number): number | undefined {
    const match = /^\s*(\d+)\s+\d+\s+obj/.exec(this.text(offset, 60))
    return match && Number(match[1]) === num ? this.skipSpace(offset + match[0].length) : undefined
  }

  /** První místo od `at`, kde není mezera ani komentář. */
  skipSpace(at: number, bytes = this.bytes): number {
    for (;; at++) {
      if (bytes[at] === 0x25) while (at < bytes.length && bytes[at] !== 0x0a && bytes[at] !== 0x0d) at++
      if (at >= bytes.length || !SPACE.test(String.fromCharCode(bytes[at]))) return at
    }
  }

  private text(at: number, length: number) { return this.buffer.toString('latin1', at, at + length) }

  private parse(bytes: Uint8Array, at: number): PDFObject | undefined {
    const parser = PDFObjectParser.forBytes(bytes.subarray(at), this.context)
    try {
      if (bytes[at] !== 0x3c || bytes[at + 1] !== 0x3c) return parser.parseObject()
      // Obsah proudu, třeba velký obrázek, by parseObject zbytečně zkopíroval.
      const { bytes: reader } = parser as unknown as { bytes: { offset(): number } }
      const dict = (parser as unknown as { parseDict(): PDFDict }).parseDict()
      const next = this.skipSpace(at + reader.offset(), bytes)
      if (Buffer.from(bytes.subarray(next, next + 6)).toString('latin1') === 'stream') streams.add(dict)
      return dict
    } catch { return undefined }
  }

  /** Rozbalený obsah proudu na daném místě. */
  private decode(at: number): { dict: PDFDict; data: Uint8Array } {
    let stream: PDFObject | undefined
    try { stream = PDFObjectParser.forBytes(this.bytes.subarray(at), this.context).parseObject() } catch { /* poškozený */ }
    if (!(stream instanceof PDFRawStream)) return fail(`Na pozici ${at} není proud.`)
    return { dict: stream.dict, data: unpredict(decodePDFRawStream(stream).decode(), stream.dict) }
  }

  private section(at: number): Section {
    const head = this.text(at, 60)
    const object = /^\s*(\d+)\s+\d+\s+obj/.exec(head)
    if (object) {
      const { dict, data } = this.decode(this.skipSpace(at + object[0].length))
      return { at, isStream: true, dict, entries: streamEntries(dict, data) }
    }
    if (!/^\s*xref\b/.test(head)) return fail(`Na pozici ${at} není xref.`)
    const trailer = this.buffer.indexOf('trailer', at)
    const dict = trailer < 0 ? undefined : this.parse(this.bytes, this.skipSpace(trailer + 'trailer'.length))
    if (!(dict instanceof PDFDict)) return fail('Chybí trailer.')
    const entries = tableEntries(this.buffer.toString('latin1', at, trailer))
    const hidden = dict.get(N('XRefStm'))
    if (hidden instanceof PDFNumber) {
      // Přednost má tabulka, i když je v ní objekt označený jako volný; stejně to dělá pdf.js.
      for (const [num, entry] of this.section(hidden.asNumber()).entries) if (!entries.has(num)) entries.set(num, entry)
    }
    return { at, isStream: false, dict, entries }
  }

  private compressed(num: number, { stream, index }: { stream: number; index: number }): PDFObject | undefined {
    const container = this.entry(stream)
    if (!container || container === 'free' || 'stream' in container) return undefined
    let content = this.containers.get(container.offset)
    if (!content) {
      const start = this.bodyAt(stream, container.offset)
      if (start === undefined) return undefined
      const { dict, data } = this.decode(start)
      const [count, first] = ['N', 'First'].map((key) => number(dict, key) ?? 0)
      const header = Buffer.from(data.subarray(0, first)).toString('latin1').trim().split(/\s+/).map(Number)
      content = { data, objects: Array.from({ length: Math.min(count, header.length / 2) }, (_, i) => ({ num: header[2 * i], at: first + header[2 * i + 1] })) }
      this.containers.set(container.offset, content)
    }
    const found = content.objects[index]
    return found?.num === num ? this.parse(content.data, this.skipSpace(found.at, content.data)) : undefined
  }
}

function number(dict: PDFDict, key: string): number | undefined {
  const value = dict.lookup(N(key))
  return value instanceof PDFNumber ? value.asNumber() : undefined
}
const numbers = (dict: PDFDict, key: string): number[] | undefined => {
  const value = dict.lookup(N(key))
  return value instanceof PDFArray ? value.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : undefined
}

function tableEntries(table: string): Map<number, Entry> {
  const entries = new Map<number, Entry>()
  const tokens = table.trim().split(/\s+/)
  for (let i = 1; i < tokens.length;) {
    let first = Number(tokens[i++])
    const count = Number(tokens[i++])
    if (!Number.isInteger(first) || !Number.isInteger(count) || i + 3 * count > tokens.length) fail('Poškozená tabulka xref.')
    for (let k = 0; k < count; k++, i += 3) {
      const kind = tokens[i + 2]
      if (kind !== 'n' && kind !== 'f') fail('Poškozená tabulka xref.')
      if (k === 0 && kind === 'f' && first === 1) first = 0 // častá chyba v číslování, prohlížeče ji opravují stejně
      if (!entries.has(first + k)) entries.set(first + k, kind === 'f' ? 'free' : { offset: Number(tokens[i]) })
    }
  }
  return entries
}

function streamEntries(dict: PDFDict, data: Uint8Array): Map<number, Entry> {
  const entries = new Map<number, Entry>()
  const widths = numbers(dict, 'W') ?? []
  const index = numbers(dict, 'Index') ?? [0, number(dict, 'Size') ?? NaN]
  if (widths.length < 3 || ![...widths, ...index].every((n) => Number.isInteger(n) && n >= 0)) fail('Poškozený proud xref.')
  let at = 0
  const read = (width: number, missing: number) => {
    if (!width) return missing
    let value = 0
    for (const end = at + width; at < end; at++) value = value * 256 + (data[at] ?? fail('Neúplný proud xref.'))
    return value
  }
  for (let i = 0; i + 1 < index.length; i += 2) {
    for (let num = index[i]; num < index[i] + index[i + 1]; num++) {
      const [type, second, third] = [read(widths[0], 1), read(widths[1], 0), read(widths[2], 0)]
      if (!entries.has(num)) entries.set(num, type === 1 ? { offset: second } : type === 2 ? { stream: second, index: third } : 'free')
    }
  }
  return entries
}

/** Zruší předzpracování PNG, které pdf-lib nezná a proudy xref ho běžně používají. */
function unpredict(data: Uint8Array, dict: PDFDict): Uint8Array {
  const given = dict.lookup(N('DecodeParms'))
  const params = given instanceof PDFArray ? given.lookup(given.size() - 1) : given
  if (!(params instanceof PDFDict) || (number(params, 'Predictor') ?? 1) < 10) return data
  const pixel = Math.max(1, ((number(params, 'Colors') ?? 1) * (number(params, 'BitsPerComponent') ?? 8)) >> 3)
  const width = Math.ceil(((number(params, 'Columns') ?? 1) * (number(params, 'Colors') ?? 1) * (number(params, 'BitsPerComponent') ?? 8)) / 8)
  const rows = Math.ceil(data.length / (width + 1))
  const out = new Uint8Array(rows * width)
  for (let row = 0; row < rows; row++) {
    const filter = data[row * (width + 1)]
    for (let i = 0; i < width; i++) {
      const to = row * width + i
      const left = i >= pixel ? out[to - pixel] : 0
      const up = row ? out[to - width] : 0
      const corner = row && i >= pixel ? out[to - width - pixel] : 0
      const p = left + up - corner
      const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)]
      const guess = [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : corner][filter] ?? 0
      out[to] = (data[row * (width + 1) + 1 + i] ?? 0) + guess
    }
  }
  return out
}
