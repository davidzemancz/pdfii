// Přírůstkový zápis PDF: původní bajty zůstanou beze změny a na konec se připojí
// jen nové a změněné objekty. Jen tak zůstanou platné podpisy, které už v souboru jsou.
import { ParseSpeeds, PDFArray, PDFCrossRefSection, PDFCrossRefStream, PDFDict, PDFDocument, PDFHexString, PDFObject, PDFObjectParser, PDFRef, PDFName, PDFNumber } from 'pdf-lib'
import { randomBytes } from 'node:crypto'
import { UserError } from '../errors.ts'
import { pageTree } from './pages.ts'
import { Xref, type Section } from './xref.ts'

export const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))

/**
 * Načte dokument pomocí pdf-lib. Pozor: ta nečte tabulky xref a pro objekt, který je v souboru víckrát, použije poslední výskyt.
 * V podvrženém souboru proto může vidět něco jiného než prohlížeč; co na tom záleží, se ověřuje pomocí xref.ts.
 */
export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest })
  } catch (e) {
    // Chyby pdf-lib jsou zkompilované do ES5, instanceof na nich nefunguje.
    if (/encrypted/i.test(String(e))) throw new UserError('Dokument je chráněný heslem, takže ho nelze podepsat ani v něm ověřit podpisy.')
    throw new UserError('Dokument se nepodařilo přečíst, soubor je zřejmě poškozený. Nelze ho podepsat ani v něm ověřit podpisy.')
  }
}

const broken = () => new UserError('Dokument má poškozenou vnitřní strukturu, podpis do něj nejde bezpečně přidat.')

/** Přečte tabulky xref a ověří, že pdf-lib vidí to samé co prohlížeč. Jinak by se podepsalo něco jiného, než co má uživatel před sebou. */
function readXref(bytes: Uint8Array, doc: PDFDocument): Xref {
  const N = PDFName.of
  try {
    const xref = new Xref(bytes, doc.context).all()
    const root = xref.sections[0].dict.get(N('Root'))
    if (!(root instanceof PDFRef) || doc.context.lookup(root) !== doc.catalog) throw broken()
    const { pages, nodes } = pageTree(doc)
    const form = doc.catalog.lookup(N('AcroForm'))
    // Všechno, co se při podepisování přepisuje, a cesta ke stranám.
    const used = [root, ...nodes, doc.catalog.get(N('AcroForm')), form instanceof PDFDict ? form.get(N('Fields')) : undefined, ...pages.map((p) => p.get(N('Annots')))]
    for (const ref of used) {
      if (ref instanceof PDFRef && String(xref.object(ref.objectNumber)) !== String(doc.context.lookup(ref))) throw broken()
    }
    if (hasBrokenEntry(xref) && hasOtherRoot(bytes, doc, root)) throw broken()
    return xref
  } catch (e) {
    if (!(e instanceof UserError)) console.error('Struktura dokumentu:', e)
    throw broken()
  }
}

/** Na některém z uvedených míst objekt není. Prohlížeč pak tabulkám přestane věřit a strukturu si odvodí sám. */
function hasBrokenEntry(xref: Xref): boolean {
  const seen = new Set<number>()
  for (const { entries } of xref.sections) {
    for (const [num, entry] of entries) {
      if (seen.has(num)) continue
      seen.add(num)
      if (entry !== 'free' && 'offset' in entry && xref.bodyAt(num, entry.offset) === undefined) return true
    }
  }
  return false
}

/** V souboru je hlavička s jiným katalogem, který by si prohlížeč při odvozování mohl vybrat. */
function hasOtherRoot(bytes: Uint8Array, doc: PDFDocument, root: PDFRef): boolean {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let at = buffer.indexOf('trailer'); at >= 0; at = buffer.indexOf('trailer', at + 1)) {
    try {
      const dict = PDFObjectParser.forBytes(bytes.subarray(at + 'trailer'.length), doc.context).parseObject()
      if (dict instanceof PDFDict && (dict.get(PDFName.of('Root')) ?? root) !== root) return true
    } catch { /* není to hlavička */ }
  }
  return false
}

export class IncrementalUpdate {
  readonly doc: PDFDocument
  readonly rootRef: PDFRef
  private readonly original: Uint8Array
  private readonly last: Section
  private readonly firstNew: number
  private readonly changed = new Set<PDFRef>()

  private constructor(original: Uint8Array, doc: PDFDocument, last: Section) {
    this.original = original
    this.doc = doc
    this.last = last
    this.rootRef = last.dict.get(PDFName.of('Root')) as PDFRef
    const size = last.dict.lookup(PDFName.of('Size'), PDFNumber).asNumber()
    // Číslo objektu může být obsazené, i když ho pdf-lib nezná (například samotný xref stream).
    doc.context.largestObjectNumber = Math.max(doc.context.largestObjectNumber, size - 1)
    this.firstNew = doc.context.largestObjectNumber + 1
  }

  static async open(original: Uint8Array): Promise<IncrementalUpdate> {
    const doc = await loadPdf(original)
    return new IncrementalUpdate(original, doc, readXref(original, doc).sections[0])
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
    const xrefRef = this.last.isStream ? context.nextRef() : undefined
    const newId = () => PDFHexString.of(randomBytes(16).toString('hex'))
    const oldId = this.last.dict.lookupMaybe(PDFName.of('ID'), PDFArray)
    const trailer = context.obj({
      Size: context.largestObjectNumber + 1,
      Root: this.rootRef,
      ID: [oldId?.get(0) ?? newId(), newId()],
      Prev: this.last.at,
    })
    const info = this.last.dict.get(PDFName.of('Info'))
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
