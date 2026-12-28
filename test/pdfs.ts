// Ručně sestavená PDF pro testy: takové soubory pdf-lib vytvořit neumí.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { IncrementalUpdate, latin1 } from '../src/main/pdf/incremental.ts'

export const binary = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')
export const join = (...parts: (string | Uint8Array)[]) => new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === 'string' ? latin1(p) : p))))

export const stream = (content: string, dict = '') => `<< ${dict} /Length ${content.length} >>\nstream\n${content}\nendstream`
/** Obsah strany s jediným řádkem textu. */
export const show = (text: string) => stream(`BT /F1 20 Tf 60 760 Td (${text}) Tj ET`)
export const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
export const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R >>'

/** Číslo objektu a jeho tělo. S `false` se na objekt xref neodkazuje, prohlížeč ho tedy nevidí. */
export type Obj = [num: number, body: string, listed?: boolean]
/** Dokument s jednou stranou, katalog je objekt 1 a obsah strany objekt 5. */
export const simple = (text: string): Obj[] =>
  [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, PAGE], [5, show(text)], [7, FONT]]

const entry = (offset?: number) => (offset === undefined ? '0000000000 65535 f \n' : `${String(offset).padStart(10, '0')} 00000 n \n`)

/** Celý soubor s tabulkou xref. Ze dvou objektů stejného čísla platí poslední, na který xref odkazuje. */
export function build(objects: Obj[]): Uint8Array {
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'
  const offsets = new Map<number, number>()
  for (const [num, body, listed = true] of objects) {
    if (listed) offsets.set(num, out.length)
    out += `${num} 0 obj\n${body}\nendobj\n`
  }
  const size = Math.max(...objects.map(([num]) => num)) + 1
  const table = Array.from({ length: size }, (_, num) => entry(offsets.get(num))).join('')
  return latin1(`${out}xref\n0 ${size}\n${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`)
}

/** Připíše na konec souboru nové objekty a tabulku, která na ně odkazuje. */
export function append(pdf: Uint8Array, objects: Obj[], extra = ''): Uint8Array {
  let out = binary(pdf)
  const previous = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(out)![1]
  const size = Math.max(Number([...out.matchAll(/\/Size (\d+)/g)].at(-1)![1]), ...objects.map(([num]) => num + 1))
  let table = ''
  for (const [num, body, listed = true] of objects) {
    if (listed) table += `${num} 1\n${entry(out.length)}`
    out += `${num} 0 obj\n${body}\nendobj\n`
  }
  return latin1(`${out}xref\n${table}trailer\n<< /Size ${size} /Root 1 0 R /Prev ${previous} ${extra} >>\nstartxref\n${out.length}\n%%EOF\n`)
}

/** Text stran tak, jak ho vidí uživatel. */
export async function textOf(bytes: Uint8Array): Promise<string[]> {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 })
  const pdf = await task.promise
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => (await (await pdf.getPage(i + 1)).getTextContent()).items))
  await task.destroy()
  return pages.map((items) => items.map((item) => ('str' in item ? item.str : '')).join(''))
}

/** Místo nepodepsané mezery posledního podpisu, který vytvořila aplikace. */
export function lastGap(pdf: Uint8Array): [start: number, end: number] {
  const [, a, b] = [...binary(pdf).matchAll(/\/ByteRange \[0 (\d+) (\d+) \d+\]/g)].at(-1)!
  return [Number(a), Number(b)]
}

/** Podpisové pole s obálkou, kterou z podepisovaných bajtů vytvoří `make`. `info` jsou další položky slovníku podpisu. */
export async function signRaw(pdf: Uint8Array, subFilter: string, make: (data: Uint8Array) => Uint8Array, info = '/M (D:20261228080000Z)'): Promise<Uint8Array> {
  const update = await IncrementalUpdate.open(pdf)
  const { context } = update.doc
  const signature = context.nextRef()
  const field = context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: [0, 0, 0, 0], V: signature }))
  update.catalog.set(context.obj('AcroForm') as never, context.obj({ SigFlags: 3, Fields: [field] }))
  update.touch(update.rootRef)
  const [before, range, room] = [`<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /${subFilter} ${info} /ByteRange `, '[0 0000000000 0000000000 0000000000]', 6000]
  const { bytes, bodyAt } = update.save(signature, latin1(`${before}${range} /Contents <${'0'.repeat(room * 2)}> >>`))
  const start = bodyAt + before.length + range.length + ' /Contents '.length
  const end = start + room * 2 + 2
  const pad = (n: number) => String(n).padStart(10, '0')
  bytes.set(latin1(`[0 ${pad(start)} ${pad(end)} ${pad(bytes.length - end)}]`), bodyAt + before.length)
  bytes.set(latin1(Buffer.from(make(join(bytes.subarray(0, start), bytes.subarray(end)))).toString('hex')), start + 1)
  return bytes
}
