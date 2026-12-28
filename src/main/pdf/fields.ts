import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib'
import { UserError } from '../errors.ts'

const N = PDFName.of

export function text(dict: PDFDict, key: string): string | undefined {
  const v = dict.lookup(N(key))
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined
}

/** `damaged` znamená, že pole hodnotu má, ale nejde ji přečíst. */
export interface Field { name: string; type?: string; value?: PDFDict; damaged: boolean; dict: PDFDict; ref?: PDFRef }

/** Koncová pole formuláře; typ a hodnota se dědí z nadřazených polí. */
export function listFields(doc: PDFDocument): Field[] {
  const out: Field[] = []
  const seen = new Set<PDFDict>()
  const walk = (array: PDFArray | undefined, parent: { name: string; type?: string; value?: PDFDict }) => {
    for (let i = 0; i < (array?.size() ?? 0); i++) {
      const ref = array!.get(i)
      const dict = array!.lookup(i)
      if (!(dict instanceof PDFDict) || seen.has(dict)) continue
      seen.add(dict)
      const own = text(dict, 'T')
      const type = dict.lookup(N('FT'))
      const value = dict.lookup(N('V'))
      const field = {
        name: [parent.name, own].filter(Boolean).join('.'),
        type: type instanceof PDFName ? type.decodeText() : parent.type,
        value: value instanceof PDFDict ? value : parent.value,
        damaged: dict.get(N('V')) !== undefined && !(value instanceof PDFDict),
      }
      const kids = dict.lookup(N('Kids'))
      if (kids instanceof PDFArray && kids.size()) walk(kids, field)
      else out.push({ ...field, dict, ref: ref instanceof PDFRef ? ref : undefined })
    }
  }
  const form = doc.catalog.lookup(N('AcroForm'))
  const fields = form instanceof PDFDict ? form.lookup(N('Fields')) : undefined
  walk(fields instanceof PDFArray ? fields : undefined, { name: '' })
  return out
}

/** Jaký další podpis dovoluje autor dokumentu. */
export type AllowedSignature = 'any' | 'invisible' | 'none'

const LOCKED = 1

/** Co podpis dovoluje v dokumentu dál měnit: 1 nic, 2 vyplňovat formulář a podepisovat, 3 i přidávat poznámky. */
function readLevel(sig: PDFDict, methods: string[]): number | undefined {
  const refs = sig.lookup(N('Reference'))
  for (let i = 0; refs instanceof PDFArray && i < refs.size(); i++) {
    const r = refs.lookup(i)
    if (!(r instanceof PDFDict) || !methods.includes(String(r.lookup(N('TransformMethod'))))) continue
    const params = r.lookup(N('TransformParams'))
    const p = params instanceof PDFDict ? params.lookup(N('P')) : undefined
    if (p instanceof PDFNumber) return p.asNumber()
  }
  return undefined
}

/** Podepisující dokument uzamkl: certifikačním podpisem, nebo volbou „uzamknout po podepsání“ u obyčejného. */
export const locksDocument = (sig: PDFDict) => readLevel(sig, ['/DocMDP', '/FieldMDP']) === LOCKED

/**
 * Co dovolí podpisy, které v dokumentu už jsou. Při úrovni 2 a 3 by norma připustila i viditelný podpis do připraveného pole,
 * aplikace ale vždy zakládá nové, proto dovolí jen neviditelný.
 */
export function readAllowed(doc: PDFDocument): AllowedSignature {
  const locked = listFields(doc).some(({ type, value, dict }) => {
    if (type !== 'Sig' || !value) return false
    const lock = dict.lookup(N('Lock'))
    const level = lock instanceof PDFDict ? lock.lookup(N('P')) : undefined
    return locksDocument(value) || (level instanceof PDFNumber && level.asNumber() === LOCKED)
  })
  if (locked) return 'none'
  const perms = doc.catalog.lookup(N('Perms'))
  const sig = perms instanceof PDFDict ? perms.lookup(N('DocMDP')) : undefined
  if (!(sig instanceof PDFDict)) return 'any'
  return readLevel(sig, ['/DocMDP']) === LOCKED ? 'none' : 'invisible' // výchozí úroveň podle normy je 2
}

/** Odmítne podpis, který by zneplatnil některý z předchozích. */
export function checkAllowed(allowed: AllowedSignature, visible: boolean) {
  if (allowed === 'none') throw new UserError('Dokument je uzamčený podpisem, který zakazuje jakékoli změny. Další podpis by ho zneplatnil.')
  if (allowed === 'invisible' && visible) throw new UserError('Autor dokument uzamkl certifikačním podpisem. Přidat lze jen neviditelný podpis.')
}
