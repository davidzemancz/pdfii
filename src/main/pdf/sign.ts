import fontkit from '@pdf-lib/fontkit'
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, type PDFFont, type PDFImage } from 'pdf-lib'
import { buildCms, parseCert, sha256, type Sign } from './cms.ts'
import { UserError } from '../errors.ts'
import { IncrementalUpdate, latin1 } from './incremental.ts'
import { readName } from './names.ts'
import { checkAllowed, listFields, readAllowed } from './fields.ts'
import { pageTree, rotationOf } from './pages.ts'

/** Umístění viditelného podpisu v souřadnicích PDF. */
export interface Placement { page: number; rect: [number, number, number, number] }

export interface SignOptions {
  cert: Uint8Array
  chain?: Uint8Array[]
  sign: Sign
  font: Uint8Array
  /** Bez umístění je podpis neviditelný. */
  place?: Placement
  /** Obrázek PNG do viditelného podpisu. */
  logo?: Uint8Array
  date?: Date
}

const N = PDFName.of
const pad = (n: number) => String(n).padStart(2, '0')

function zone(d: Date): [string, string, string] {
  const o = -d.getTimezoneOffset()
  return [o < 0 ? '-' : '+', pad(Math.floor(Math.abs(o) / 60)), pad(Math.abs(o) % 60)]
}
function pdfDate(d: Date): string {
  const [s, h, m] = zone(d)
  return `D:${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${s}${h}'${m}'`
}
function humanDate(d: Date): string {
  const [s, h, m] = zone(d)
  return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()} ${d.getHours()}:${pad(d.getMinutes())}:${pad(d.getSeconds())} (UTC${s}${h}:${m})`
}

export async function signPdf(original: Uint8Array, options: SignOptions): Promise<Uint8Array> {
  const { cert, place, date = new Date() } = options
  const update = await IncrementalUpdate.open(original)
  const { doc, catalog } = update
  const { context } = doc

  checkAllowed(readAllowed(doc), !!place)

  const subject = readName(parseCert(cert).subject)
  const page = doc.getPages()[place?.page ?? 0]
  if (!page) throw new UserError('Strana, na které má být podpis, v dokumentu není.')
  if (place) {
    const { pages, regular } = pageTree(doc)
    // Jinak by se podpis mohl objevit na jiné straně, než kam ho uživatel umístil.
    if (!regular || pages[place.page] !== page.node) throw new UserError('Dokument má poškozený seznam stran, viditelný podpis do něj nejde spolehlivě umístit. Přidat můžete neviditelný.')
  }

  let ap: PDFRef | undefined
  if (place) {
    const lines = ['Elektronicky podepsal(a)', subject.name, subject.organization, humanDate(date)].filter((l) => l !== undefined)
    doc.registerFontkit(fontkit as any)
    const font = await doc.embedFont(options.font, { subset: true })
    const logo = options.logo && await doc.embedPng(options.logo)
    ap = appearance(update, font, logo, lines, place.rect, rotationOf(page))
    await font.embed()
    await logo?.embed()
  }

  const names = new Set(listFields(doc).map((f) => f.name))
  let i = 1
  while (names.has(`Podpis${i}`)) i++

  const sigRef = context.nextRef()
  const widget = context.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', F: 132, // Print + Locked
    Rect: place ? place.rect : [0, 0, 0, 0],
    P: page.ref, V: sigRef,
    ...(ap ? { AP: { N: ap } } : {}),
  })
  widget.set(N('T'), PDFHexString.fromText(`Podpis${i}`))
  const widgetRef = context.register(widget)

  append(update, page.node, page.ref, 'Annots', widgetRef)
  const formRef = catalog.get(N('AcroForm'))
  let form = catalog.lookupMaybe(N('AcroForm'), PDFDict)
  if (!form) {
    form = context.obj({})
    catalog.set(N('AcroForm'), form)
  }
  const formOwner = formRef instanceof PDFRef ? formRef : update.rootRef
  form.set(N('SigFlags'), PDFNumber.of(3))
  update.touch(formOwner)
  append(update, form, formOwner, 'Fields', widgetRef)

  // Místo na obálku: pevná rezerva, certifikáty a podpis (RSA 4096 má 512 bajtů).
  const chain = options.chain ?? []
  const room = 4096 + cert.length + chain.reduce((s, c) => s + c.length, 0)
  const range = '[0 0000000000 0000000000 0000000000]'
  const before = `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /ETSI.CAdES.detached /Name ${PDFHexString.fromText(subject.name)} /M (${pdfDate(date)}) /ByteRange `
  const body = latin1(`${before}${range} /Contents <${'0'.repeat(room * 2)}> >>`)
  const { bytes, bodyAt: at } = update.save(sigRef, body)

  const gapStart = at + before.length + range.length + ' /Contents '.length
  const gapEnd = gapStart + room * 2 + 2
  const num = (n: number) => String(n).padStart(10, '0')
  bytes.set(latin1(`[0 ${num(gapStart)} ${num(gapEnd)} ${num(bytes.length - gapEnd)}]`), at + before.length)

  const digest = sha256(Buffer.concat([bytes.subarray(0, gapStart), bytes.subarray(gapEnd)]))
  const cms = await buildCms(digest, cert, chain, options.sign)
  if (cms.length > room) throw new UserError('Podpis je větší, než aplikace umí do dokumentu uložit.')
  bytes.set(latin1(Buffer.from(cms).toString('hex')), gapStart + 1)
  return bytes
}

/** Přidá odkaz do pole, které může být přímé, samostatné, nebo chybět. */
function append(update: IncrementalUpdate, dict: PDFDict, owner: PDFRef, key: string, item: PDFRef) {
  const current = dict.get(N(key))
  const array = dict.lookupMaybe(N(key), PDFArray)
  if (array) array.push(item)
  else dict.set(N(key), update.doc.context.obj([item]))
  update.touch(array && current instanceof PDFRef ? current : owner)
}

function appearance(update: IncrementalUpdate, font: PDFFont, logo: PDFImage | undefined, lines: string[], rect: number[], rotation: number): PDFRef {
  const [rw, rh] = [rect[2] - rect[0], rect[3] - rect[1]]
  const [w, h] = rotation % 180 ? [rh, rw] : [rw, rh]
  const margin = Math.min(5, w / 10, h / 10)
  // Logo je vlevo od textu, v úzkém obdélníku nad ním.
  const beside = w >= h * 1.2
  let image = ''
  let [left, top] = [margin, h - margin]
  if (logo) {
    const [maxW, maxH] = beside ? [(w - 2 * margin) * 0.35, h - 2 * margin] : [w - 2 * margin, (h - 2 * margin) * 0.4]
    const { width: iw, height: ih } = logo.scaleToFit(maxW, maxH)
    const x = beside ? margin : (w - iw) / 2
    const y = beside ? (h - ih) / 2 : top - ih
    image = `q ${[iw, 0, 0, ih, x, y].map((n) => n.toFixed(3)).join(' ')} cm /Logo Do Q\n`
    if (beside) left += iw + margin * 1.4
    else top -= ih + margin
  }
  const scale = (i: number) => (i === 1 ? 1.35 : 1) // jméno je větší
  const widest = Math.max(...lines.map((l, i) => font.widthOfTextAtSize(l, 1) * scale(i)))
  const leading = 1.3
  const total = lines.reduce((s, _, i) => s + scale(i) * leading, 0)
  const size = Math.min((w - left - margin) / widest, (top - margin) / total, 24)
  let y = top - (top - margin - total * size) / 2
  let ops = `q 1 1 1 rg 0.12 0.3 0.6 RG 0.8 w 0.4 0.4 ${w - 0.8} ${h - 0.8} re B Q\n${image}BT 0.08 0.16 0.32 rg\n`
  lines.forEach((l, i) => {
    const s = size * scale(i)
    y -= s * leading
    ops += `/F1 ${s.toFixed(3)} Tf 1 0 0 1 ${left.toFixed(3)} ${(y + s * 0.3).toFixed(3)} Tm ${font.encodeText(l)} Tj\n`
  })
  const a = (rotation * Math.PI) / 180
  const [c, s] = [Math.round(Math.cos(a)), Math.round(Math.sin(a))]
  return update.doc.context.register(update.doc.context.flateStream(`${ops}ET`, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], Matrix: [c, s, -s, c, 0, 0],
    Resources: { Font: { F1: font.ref }, ...(logo ? { XObject: { Logo: logo.ref } } : {}) },
  }))
}
