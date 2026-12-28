// Co se v dokumentu změnilo po podpisu. Podpis chrání jen svou verzi souboru, na konec souboru ale může kdokoli
// připsat nové znění čehokoli. Za neškodné se tu proto považuje jen to, co je prokazatelně další podpis nebo údaje,
// které se nezobrazují; všechno ostatní, i to, čemu kód nerozumí, je změna dokumentu.
import { PDFArray, PDFDict, PDFName, PDFObject, PDFRef, type PDFContext } from 'pdf-lib'
import { isStream, Xref, XrefError, type Entry, type Section } from './xref.ts'

/** `none`: přibyly jen údaje, které se nezobrazují. `signatures`: přibyly další podpisy. `content`: změnilo se i něco jiného. */
export type LaterChanges = 'none' | 'signatures' | 'content'

const N = PDFName.of
/** Klíče katalogu, na kterých vzhled stran nezávisí. Formulář se kontroluje zvlášť. */
const CATALOG = ['AcroForm', 'DSS', 'Extensions', 'Metadata', 'Perms', 'Version']
const FORM = ['Fields', 'SigFlags', 'DR', 'DA']
/** Co se podepsáním změní v poli, které na podpis čekalo. */
const FIELD = ['V', 'AP', 'AS', 'M', 'F', 'DA', 'DR', 'MK', 'P', 'Ff', 'Lock', 'SV']
/** Větší dokument se neprohlíží, trvalo by to příliš dlouho. */
const MAX_OBJECTS = 100_000

class Changed extends Error {}
const refuse = (what: string): never => { throw new Changed(what) }

/** Porovná verzi souboru dlouhou `end` bajtů se současnou. `parsed` ušetří čas, když se porovnává víc verzí téhož souboru. */
export function changesAfter(bytes: Uint8Array, end: number, context: PDFContext, parsed = new Map<number, PDFObject>()): LaterChanges {
  try {
    const before = new Xref(bytes.subarray(0, end), context, parsed).all()
    const after = new Xref(bytes, context, parsed).all()
    return compare(bytes, end, before, after)
  } catch (e) {
    if (!(e instanceof Changed || e instanceof XrefError)) console.error('Porovnání verzí:', e)
    return 'content'
  }
}

function compare(bytes: Uint8Array, end: number, before: Xref, after: Xref): LaterChanges {
  const signed = after.sections.findIndex((s) => s.at === before.sections[0].at)
  if (signed < 0 || signed !== after.sections.length - before.sections.length) refuse('Nová verze na podepsanou nenavazuje.')
  const newer = after.sections.slice(0, signed)
  checkAppended(bytes, end, newer, before, after)
  const root = before.sections[0].dict.get(N('Root'))
  if (!(root instanceof PDFRef) || newer.some((s) => s.dict.get(N('Root')) !== root || s.dict.has(N('Encrypt')))) refuse('Jiný katalog.')

  const touched = new Set<number>()
  for (const { entries } of newer) for (const num of entries.keys()) if (differs(num, before, after)) touched.add(num)
  // S novým proudem objektů by se změnily i všechny objekty v něm.
  for (const { entries } of before.sections) for (const e of entries.values()) if (e !== 'free' && 'stream' in e && touched.has(e.stream)) refuse('Změněný proud objektů.')

  const old = display(before, root as PDFRef)
  const catalogs = [before, after].map((x) => dictOf(x, root))
  sameExcept(catalogs[0], catalogs[1], CATALOG)
  for (const num of touched) {
    if (num === (root as PDFRef).objectNumber || old.separately.has(num)) continue
    if (old.shown.has(num)) refuse(`Změněný objekt ${num}.`)
  }

  let signatures = false
  /** Všechno původní musí zůstat ve stejném pořadí a přibýt smí jen podpisová pole. */
  const onlySignaturesAdded = (a: PDFObject[], b: PDFObject[]) => {
    let kept = 0
    for (const item of b) {
      if (kept < a.length && String(item) === String(a[kept])) { kept++; continue }
      if (!isSignatureField(after, item)) refuse('Přibylo něco jiného než podpis.')
      signatures = true
    }
    if (kept < a.length) refuse('Něco zmizelo.')
  }
  for (const page of old.pages) {
    const [a, b] = [before, after].map((x) => dictOf(x, page))
    sameExcept(a, b, ['Annots'])
    onlySignaturesAdded(items(before, a.get(N('Annots'))), items(after, b.get(N('Annots'))))
  }
  const forms = [before, after].map((x, i) => resolve(x, catalogs[i].get(N('AcroForm'))))
  const [a, b] = forms.map((form) => (form instanceof PDFDict ? form : undefined))
  if (a && !b) refuse('Formulář zmizel.')
  if (a && b) sameExcept(a, b, FORM)
  if (!a && b) for (const key of b.keys()) if (!FORM.includes(key.decodeText())) refuse('Nový formulář.') // třeba příkaz k překreslení polí
  onlySignaturesAdded(items(before, a?.get(N('Fields'))), items(after, b?.get(N('Fields'))))
  for (const field of old.unsigned) {
    if (!touched.has(field.objectNumber)) continue
    const [a, b] = [before, after].map((x) => dictOf(x, field))
    sameExcept(a, b, FIELD)
    signatures = true
  }
  return signatures ? 'signatures' : 'none'
}

/**
 * Když prohlížeč narazí na chybný odkaz, přestane se tabulkami xref řídit a vezme všechno, co v souboru najde.
 * Za koncem podepsané verze proto nesmí být nic, co v nich chybí nebo co na uvedeném místě není.
 */
function checkAppended(bytes: Uint8Array, end: number, newer: Section[], before: Xref, after: Xref) {
  const known = new Set(newer.map((s) => after.skipSpace(s.at)))
  for (const { entries } of newer) {
    for (const [num, entry] of entries) {
      if (entry === 'free') continue
      if ('offset' in entry) {
        const old = before.entry(num)
        const unchanged = !!old && old !== 'free' && 'offset' in old && old.offset === entry.offset
        if (!unchanged && (entry.offset < end || after.bodyAt(num, entry.offset) === undefined)) refuse(`Objekt ${num} není na svém místě.`)
        known.add(after.skipSpace(entry.offset))
      } else if (after.object(num) === undefined) refuse(`Objekt ${num} není na svém místě.`)
    }
  }
  const text = Buffer.from(bytes.subarray(end)).toString('latin1')
  for (const { index } of text.matchAll(/\d+\s+\d+\s+obj/g)) if (!known.has(end + index)) refuse('Objekt mimo xref.')
  if ((text.match(/trailer/g) ?? []).length !== newer.filter((s) => !s.isStream).length) refuse('Hlavička mimo xref.')
}

/** Objekt je jiný než v podepsané verzi, nebo v ní nebyl. */
function differs(num: number, before: Xref, after: Xref): boolean {
  const [a, b] = [before.entry(num), after.entry(num)]
  const missing = (e: Entry | undefined) => !e || e === 'free'
  if (missing(a) && missing(b)) return false
  const [x, y] = [before.object(num), after.object(num)]
  if (!x || !y || isStream(x) || isStream(y)) return true // obsah proudů se neporovnává, přepsaný se bere jako změněný
  return String(x) !== String(y)
}

const resolve = (xref: Xref, value: PDFObject | undefined) => (value instanceof PDFRef ? xref.object(value.objectNumber) : value)
function dictOf(xref: Xref, value: PDFObject | undefined): PDFDict {
  const dict = resolve(xref, value)
  return dict instanceof PDFDict ? dict : refuse('Chybí část dokumentu.')
}
const items = (xref: Xref, value: PDFObject | undefined): PDFObject[] => {
  const array = resolve(xref, value)
  return array instanceof PDFArray ? array.asArray() : []
}

function sameExcept(a: PDFDict, b: PDFDict, except: string[]) {
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    if (!except.includes(key.decodeText()) && String(a.get(key)) !== String(b.get(key))) refuse(`Změna v ${key}.`)
  }
}

/** Podpisové pole; typ může mít až v nadřazeném poli. */
function isSignatureField(xref: Xref, value: PDFObject): boolean {
  let field = resolve(xref, value)
  for (let depth = 0; field instanceof PDFDict && depth < 20; depth++) {
    const type = resolve(xref, field.get(N('FT')))
    if (type) return type === N('Sig')
    field = resolve(xref, field.get(N('Parent')))
  }
  return false
}

/** Projde všechno, na čem záleží vzhled dokumentu, včetně odkazů na objekty, které zatím neexistují. */
function display(xref: Xref, root: PDFRef) {
  const shown = new Set<number>()
  const pages: PDFRef[] = []
  /** Podpisová pole bez podpisu; ten do nich smí přibýt. */
  const unsigned: PDFRef[] = []
  /** Seznamy a pole, jejichž změny posuzuje `compare` zvlášť. */
  const separately = new Set<number>()
  const queue: PDFObject[] = []
  const list = (value: PDFObject | undefined) => {
    if (value instanceof PDFRef) separately.add(value.objectNumber)
    for (const item of items(xref, value)) {
      const field = resolve(xref, item)
      const empty = field instanceof PDFDict && !field.has(N('V')) && !field.has(N('Kids')) && !field.has(N('Parent')) && isSignatureField(xref, item)
      if (item instanceof PDFRef && empty) {
        if (!separately.has(item.objectNumber)) unsigned.push(item)
        separately.add(item.objectNumber)
      } else queue.push(item)
    }
  }
  const walk = (value: PDFObject | undefined, ref?: PDFRef) => {
    if (value instanceof PDFRef) queue.push(value)
    else if (value instanceof PDFArray) for (const item of value.asArray()) walk(item)
    else if (value instanceof PDFDict) {
      const isPage = !!ref && value.get(N('Type')) === N('Page')
      if (isPage) {
        pages.push(ref)
        separately.add(ref.objectNumber)
        list(value.get(N('Annots')))
      }
      for (const [key, item] of value.entries()) if (!(isPage && key === N('Annots'))) walk(item)
    }
  }
  const catalog = dictOf(xref, root)
  for (const [key, value] of catalog.entries()) if (!CATALOG.includes(key.decodeText())) walk(value)
  const formRef = catalog.get(N('AcroForm'))
  if (formRef instanceof PDFRef) separately.add(formRef.objectNumber)
  const form = resolve(xref, formRef)
  if (form instanceof PDFDict) list(form.get(N('Fields')))

  while (queue.length) {
    const item = queue.pop()!
    if (!(item instanceof PDFRef)) { walk(item); continue }
    if (shown.has(item.objectNumber) || item === root) continue
    if (shown.size > MAX_OBJECTS) refuse('Příliš velký dokument.')
    shown.add(item.objectNumber)
    walk(xref.object(item.objectNumber), item)
  }
  return { shown, pages, unsigned, separately }
}
