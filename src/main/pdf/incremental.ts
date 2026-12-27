// Přírůstkový zápis PDF: původní bajty zůstanou beze změny a na konec se připojí
// jen nové a změněné objekty. Jen tak zůstanou platné podpisy, které už v souboru jsou.
import { ParseSpeeds, PDFArray, PDFCrossRefSection, PDFCrossRefStream, PDFDict, PDFDocument, PDFHexString, PDFObject, PDFObjectParser, PDFRef, PDFStream, PDFName, PDFNumber } from 'pdf-lib'
import { randomBytes } from 'node:crypto'
import { UserError } from '../errors.ts'

export const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))

interface Xref { offset: number; isStream: boolean; dict: PDFDict }

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest })
  } catch (e) {
    // Chyby pdf-lib jsou zkompilované do ES5, instanceof na nich nefunguje.
    if (/encrypted/i.test(String(e))) throw new UserError('Dokument je chráněný heslem, takže ho nelze podepsat ani v něm ověřit podpisy.')
    throw new UserError('Dokument se nepodařilo přečíst, soubor je zřejmě poškozený. Nelze ho podepsat ani v něm ověřit podpisy.')
  }
}

function readLastXref(bytes: Uint8Array, doc: PDFDocument): Xref {
  const broken = () => new UserError('Dokument má poškozenou vnitřní strukturu, podpis do něj nejde bezpečně přidat.')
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

  /** Připojí změny a nakonec objekt `ref` s doslovným tělem; vrátí celý soubor a pozici toho těla. */
  save(ref: PDFRef, body: Uint8Array): { bytes: Uint8Array; bodyAt: number } {
    const { context } = this.doc
    const parts: Uint8Array[] = [this.original]
    let pos = this.original.length
    const push = (b: Uint8Array) => { parts.push(b); pos += b.length }
    const entries: { ref: PDFRef; offset: number }[] = []
    const writeObj = (ref: PDFRef, body: Uint8Array) => {
      entries.push({ ref, offset: pos })
      push(latin1(`${ref.objectNumber} ${ref.generationNumber} obj\n`))
      const bodyAt = pos
      push(body)
      push(latin1('\nendobj\n'))
      return bodyAt
    }

    push(latin1('\n'))
    for (const [ref, object] of context.enumerateIndirectObjects()) {
      if (ref.objectNumber >= this.firstNew || this.changed.has(ref)) writeObj(ref, serialize(object))
    }
    const bodyAt = writeObj(ref, body)

    const xrefAt = pos
    const xrefRef = this.xref.isStream ? context.nextRef() : undefined
    const newId = () => PDFHexString.of(randomBytes(16).toString('hex'))
    const oldId = this.xref.dict.lookupMaybe(PDFName.of('ID'), PDFArray)
    const trailer = context.obj({
      Size: context.largestObjectNumber + 1,
      Root: this.rootRef,
      ID: [oldId?.get(0) ?? newId(), newId()],
      Prev: this.xref.offset,
    })
    const info = this.xref.dict.get(PDFName.of('Info'))
    if (info) trailer.set(PDFName.of('Info'), info)

    // pdf-lib spojuje jen sousední záznamy, proto musí přijít seřazené.
    if (xrefRef) entries.push({ ref: xrefRef, offset: xrefAt })
    entries.sort((a, b) => a.ref.objectNumber - b.ref.objectNumber)
    if (xrefRef) {
      const stream = PDFCrossRefStream.of(trailer, [], false)
      for (const e of entries) stream.addUncompressedEntry(e.ref, e.offset)
      push(latin1(`${xrefRef.objectNumber} 0 obj\n`))
      push(serialize(stream))
      push(latin1('\nendobj\n'))
    } else {
      const table = PDFCrossRefSection.createEmpty()
      for (const e of entries) table.addEntry(e.ref, e.offset)
      push(latin1(`${table}\ntrailer\n${trailer}\n`))
    }
    push(latin1(`startxref\n${xrefAt}\n%%EOF\n`))
    return { bytes: new Uint8Array(Buffer.concat(parts)), bodyAt }
  }
}

function serialize(object: PDFObject): Uint8Array {
  const out = new Uint8Array(object.sizeInBytes())
  object.copyBytesInto(out, 0)
  return out
}
