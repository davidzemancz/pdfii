// Přírůstkový zápis PDF: původní bajty zůstanou beze změny a na konec se připojí
// jen nové a změněné objekty. Jen tak zůstanou platné podpisy, které už v souboru jsou.
import { PDFDict, PDFDocument, PDFObject, PDFObjectParser, PDFRef, PDFStream, PDFName, PDFNumber } from 'pdf-lib'
import { randomBytes } from 'node:crypto'

export class PdfError extends Error {}

export const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))

/** Objekt zapsaný doslova. */
export interface RawObject { ref: PDFRef; body: Uint8Array }

interface Xref { offset: number; isStream: boolean; dict: PDFDict }

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false })
  } catch (e) {
    // Chyby pdf-lib jsou zkompilované do ES5, instanceof na nich nefunguje.
    if (/encrypted/i.test(String(e))) throw new PdfError('Dokument je chráněný heslem, takže ho nelze podepsat ani v něm ověřit podpisy.')
    throw new PdfError('Soubor se nepodařilo přečíst jako PDF.')
  }
}

function readLastXref(bytes: Uint8Array, doc: PDFDocument): Xref {
  const broken = () => new PdfError('PDF má poškozenou vnitřní strukturu (xref). Podpis by nešel bezpečně připojit.')
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const at = buf.lastIndexOf('startxref')
  if (at < 0) throw broken()
  const m = /^startxref\s+(\d+)/.exec(buf.toString('latin1', at, at + 60))
  if (!m) throw broken()
  const offset = Number(m[1])
  const head = buf.toString('latin1', offset, offset + 60)
  let isStream: boolean
  let dictAt: number
  const obj = /^\s*\d+\s+\d+\s+obj\s*/.exec(head)
  if (/^\s*xref\b/.test(head)) {
    const t = buf.indexOf('trailer', offset)
    if (t < 0) throw broken()
    isStream = false
    dictAt = t + 'trailer'.length
  } else if (obj) {
    isStream = true
    dictAt = offset + obj[0].length
  } else throw broken()
  while (/\s/.test(String.fromCharCode(buf[dictAt]))) dictAt++
  const parsed = PDFObjectParser.forBytes(bytes.subarray(dictAt), doc.context).parseObject()
  const dict = parsed instanceof PDFStream ? parsed.dict : parsed
  if (!(dict instanceof PDFDict) || !(dict.get(PDFName.of('Root')) instanceof PDFRef)) throw broken()
  return { offset, isStream, dict }
}

export class IncrementalUpdate {
  readonly doc: PDFDocument
  readonly rootRef: PDFRef
  private readonly original: Uint8Array
  private readonly xref: Xref
  private readonly firstNew: number
  private readonly changed = new Set<PDFRef>()

  private constructor(original: Uint8Array, doc: PDFDocument, xref: Xref) {
    this.original = original
    this.doc = doc
    this.xref = xref
    this.rootRef = xref.dict.get(PDFName.of('Root')) as PDFRef
    const size = xref.dict.lookup(PDFName.of('Size'), PDFNumber).asNumber()
    // Číslo objektu může být obsazené, i když ho pdf-lib nezná (například samotný xref stream).
    doc.context.largestObjectNumber = Math.max(doc.context.largestObjectNumber, size - 1)
    this.firstNew = doc.context.largestObjectNumber + 1
  }

  static async open(original: Uint8Array): Promise<IncrementalUpdate> {
    const doc = await loadPdf(original)
    return new IncrementalUpdate(original, doc, readLastXref(original, doc))
  }

  get catalog(): PDFDict { return this.doc.context.lookup(this.rootRef, PDFDict) }

  touch(ref: PDFRef) { this.changed.add(ref) }

  /** Vrátí celý soubor a pozice těl doslovných objektů v něm. */
  save(raw: RawObject[]): { bytes: Uint8Array; bodyOffsets: number[] } {
    const { context } = this.doc
    const parts: Uint8Array[] = [this.original]
    let pos = this.original.length
    const push = (b: Uint8Array) => { parts.push(b); pos += b.length }
    const offsets: { ref: PDFRef; offset: number }[] = []
    const bodyOffsets: number[] = []
    const writeObj = (ref: PDFRef, body: Uint8Array) => {
      offsets.push({ ref, offset: pos })
      push(latin1(`${ref.objectNumber} ${ref.generationNumber} obj\n`))
      const bodyAt = pos
      push(body)
      push(latin1('\nendobj\n'))
      return bodyAt
    }

    push(latin1('\n'))
    const rawRefs = new Set(raw.map((r) => r.ref))
    for (const [ref, object] of context.enumerateIndirectObjects()) {
      if (rawRefs.has(ref)) continue
      if (ref.objectNumber >= this.firstNew || this.changed.has(ref)) writeObj(ref, serialize(object))
    }
    for (const r of raw) bodyOffsets.push(writeObj(r.ref, r.body))

    const xrefAt = pos
    const keep = ['Root', 'Info'].map((k) => [k, this.xref.dict.get(PDFName.of(k))] as const)
      .filter(([, v]) => v).map(([k, v]) => `/${k} ${v}`).join(' ')
    const oldId = context.lookup(this.xref.dict.get(PDFName.of('ID')))
    const firstId = oldId && 'get' in oldId ? String((oldId as any).get(0)) : `<${randomBytes(16).toString('hex')}>`
    const id = `/ID [${firstId} <${randomBytes(16).toString('hex')}>]`

    if (this.xref.isStream) {
      const ref = context.nextRef()
      offsets.push({ ref, offset: xrefAt })
      const groups = group(offsets)
      const data = Buffer.alloc(offsets.length * 7)
      groups.flat().forEach((e, i) => {
        data[i * 7] = 1
        data.writeUInt32BE(e.offset, i * 7 + 1)
        data.writeUInt16BE(e.ref.generationNumber, i * 7 + 5)
      })
      const index = groups.map((g) => `${g[0].ref.objectNumber} ${g.length}`).join(' ')
      push(latin1(`${ref.objectNumber} 0 obj\n<< /Type /XRef /W [1 4 2] /Index [${index}] /Size ${ref.objectNumber + 1} ${keep} ${id} /Prev ${this.xref.offset} /Length ${data.length} >>\nstream\n`))
      push(data)
      push(latin1('\nendstream\nendobj\n'))
    } else {
      let table = 'xref\n'
      for (const g of group(offsets)) {
        table += `${g[0].ref.objectNumber} ${g.length}\n`
        for (const e of g) table += `${String(e.offset).padStart(10, '0')} ${String(e.ref.generationNumber).padStart(5, '0')} n\r\n`
      }
      push(latin1(`${table}trailer\n<< /Size ${context.largestObjectNumber + 1} ${keep} ${id} /Prev ${this.xref.offset} >>\n`))
    }
    push(latin1(`startxref\n${xrefAt}\n%%EOF\n`))
    return { bytes: new Uint8Array(Buffer.concat(parts)), bodyOffsets }
  }
}

function serialize(object: PDFObject): Uint8Array {
  const out = new Uint8Array(object.sizeInBytes())
  object.copyBytesInto(out, 0)
  return out
}

/** Seřadí záznamy a rozdělí je na souvislé řady čísel objektů. */
function group<T extends { ref: PDFRef }>(entries: T[]): T[][] {
  const out: T[][] = []
  for (const e of [...entries].sort((a, b) => a.ref.objectNumber - b.ref.objectNumber)) {
    const last = out.at(-1)
    if (last && last.at(-1)!.ref.objectNumber + 1 === e.ref.objectNumber) last.push(e)
    else out.push([e])
  }
  return out
}
