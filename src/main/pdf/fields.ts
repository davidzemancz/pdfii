import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib'
import { UserError } from '../errors.ts'

const N = PDFName.of

export function text(dict: PDFDict, key: string): string | undefined {
  const v = dict.lookup(N(key))
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined
}

export interface Field { name: string; type?: string; value?: PDFDict; dict: PDFDict; ref?: PDFRef }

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

/** Omezení z certifikačního podpisu (DocMDP): úroveň 1 zakazuje vše, 2 a 3 jen viditelné změny. */
export function readAllowed(doc: PDFDocument): AllowedSignature {
  const perms = doc.catalog.lookup(N('Perms'))
  const sig = perms instanceof PDFDict ? perms.lookup(N('DocMDP')) : undefined
  if (!(sig instanceof PDFDict)) return 'any'
  const refs = sig.lookup(N('Reference'))
  for (let i = 0; refs instanceof PDFArray && i < refs.size(); i++) {
    const r = refs.lookup(i)
    if (!(r instanceof PDFDict) || String(r.lookup(N('TransformMethod'))) !== '/DocMDP') continue
    const params = r.lookup(N('TransformParams'))
    const p = params instanceof PDFDict ? params.lookup(N('P')) : undefined
    if (p instanceof PDFNumber) return p.asNumber() === 1 ? 'none' : 'invisible'
  }
  return 'invisible' // výchozí úroveň podle normy je 2
}

/** Odmítne podpis, který by zneplatnil certifikační podpis autora. */
export function checkAllowed(allowed: AllowedSignature, visible: boolean) {
  if (allowed === 'none') throw new UserError('Autor dokument uzamkl certifikačním podpisem, který zakazuje jakékoli změny. Další podpis by ho zneplatnil.')
  if (allowed === 'invisible' && visible) throw new UserError('Autor dokument uzamkl certifikačním podpisem. Přidat lze jen neviditelný podpis.')
}
