// Co aplikace řekne o dokumentu, který se po podpisu změnil.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signPdf } from '../src/main/pdf/sign.ts'
import { inspectPdf } from '../src/main/pdf/verify.ts'
import { contentType, digest, envelope, messageDigest, rsaIdentity } from './cms.ts'
import { font, identity, samplePdf } from './helpers.ts'
import { append, binary, build, FONT, join, PAGE, show, signRaw, simple, stream, textOf, type Obj } from './pdfs.ts'

const [REAL, FAKE] = ['Cena je 100 000 Kc', 'Cena je 9 900 000 Kc']
const alice = await identity('ec', 'Alice')
const inspect = async (pdf: Uint8Array) => (await inspectPdf(pdf)).signatures
/** Co se změnilo po podpisu, který vytvořila Alice. */
const changes = async (pdf: Uint8Array) => {
  const signature = (await inspect(pdf)).find((s) => s.signer?.name === 'Alice')
  assert.equal(signature?.integrity, 'ok', signature?.problem)
  return signature!.laterChanges
}
const field = (rest: string) => `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Prazdne) /F 4 ${rest} >>`
const sign = (pdf: Uint8Array) => signPdf(pdf, { ...alice, font })
/** Tělo objektu, které by v souboru našel prohlížeč. */
const body = (pdf: Uint8Array, num: number) => [...binary(pdf).matchAll(new RegExp(`(?<!\\d)${num} 0 obj\\n(.*?)\\nendobj`, 'gs'))].at(-1)![1]

/** Strana je v proudu objektů, na který se odkazuje jen proud xref. */
function hybrid(): Uint8Array {
  const page = PAGE.replace(' /MediaBox [0 0 595 842]', '')
  const head = '3 0 '
  const objects: Obj[] = [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 595 842] >>'], [5, show(REAL)], [7, FONT], [8, stream(head + page, `/Type /ObjStm /N 1 /First ${head.length}`)]]
  const pdf = binary(build(objects))
  const table = pdf.lastIndexOf('xref\n0 ')
  const row = '\x02\x00\x08\x00' // objekt 3 je první v proudu 8
  const hidden = `9 0 obj\n${stream(row, '/Type /XRef /Size 10 /W [1 2 1] /Index [3 1] /Root 1 0 R')}\nendobj\n`
  const rows = pdf.slice(table).split('\n').slice(2, 11) // objekt 3 v tabulce chybět musí, jinak by měla přednost
  const visible = `xref\n0 3\n${rows.slice(0, 3).join('\n')}\n4 5\n${rows.slice(4).join('\n')}\n`
  return join(pdf.slice(0, table), hidden, visible, `trailer\n<< /Size 10 /Root 1 0 R /XRefStm ${table} >>\nstartxref\n${table + hidden.length}\n%%EOF\n`)
}

const inherited: Obj[] = [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 595 842] /Rotate 90 /Resources << /Font << /F1 7 0 R >> >> >>'], [3, '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>'], [5, show(REAL)], [7, FONT]]
const documents: [string, () => Uint8Array | Promise<Uint8Array>][] = [
  ...[0, 90, 180, 270].map((rotate) => [`otočení ${rotate}`, () => samplePdf(rotate % 180 === 0, rotate)] as [string, () => Promise<Uint8Array>]),
  ['zděděné vlastnosti', () => build(inherited)],
  ['bez posledního konce řádku', () => build(inherited).slice(0, -1)],
  ['samostatné seznamy polí', () => build([...simple(REAL).filter(([num]) => num !== 1 && num !== 3), [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm 8 0 R >>'], [3, PAGE.replace('/Contents', '/Annots 10 0 R /Contents')], [8, '<< /Fields 9 0 R /DA (/Helv 0 Tf) >>'], [9, '[11 0 R]'], [10, '[11 0 R]'], [11, '<< /Type /Annot /Subtype /Widget /FT /Tx /T (Podpis1) /V (x) /Rect [10 10 50 30] >>']])],
  ['formulář přímo v katalogu', () => build([...simple(REAL).filter(([num]) => num !== 1 && num !== 3), [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] >> >>'], [3, PAGE.replace('/Contents', '/Annots null /Contents')]])],
  ['strana skrytá v proudu objektů', hybrid],
]
for (const [name, create] of documents) for (const visible of [true, false]) {
  test(`dva podpisy za sebou, ${visible ? 'viditelné' : 'neviditelné'}: ${name}`, async () => {
    const original = await create()
    const place = (y: number) => (visible ? { place: { page: 0, rect: [60, y, 260, y + 60] as [number, number, number, number] } } : {})
    const first = await signPdf(original, { ...alice, font, ...place(100) })
    const second = await signPdf(first, { ...(await identity('rsa', 'Bob')), font, ...place(200) })
    assert.deepEqual(await textOf(second), await textOf(original))
    assert.deepEqual((await inspect(second)).map((s) => [s.signer?.name, s.integrity, s.coversWholeFile, s.laterChanges, s.page]),
      [['Alice', 'ok', false, 'signatures', visible ? 0 : undefined], ['Bob', 'ok', true, undefined, visible ? 0 : undefined]])
  })
}

test('přepsaný obsah strany se nevydává za další podpis', async () => {
  const signed = await sign(build(simple(REAL)))
  const page = body(signed, 3)
  const cases: [string, Obj[]][] = [
    ['obsah', [[5, show(FAKE)]]],
    ['strana', [[20, show(FAKE)], [3, page.replace('5 0 R', '20 0 R')]]],
    ['seznam stran', [[20, show(FAKE)], [21, PAGE.replace('5 0 R', '20 0 R')], [2, '<< /Type /Pages /Kids [21 0 R] /Count 1 >>']]],
    ['písmo', [[7, FONT.replace('Helvetica', 'Symbol')]]],
    ['poznámka', [[20, '<< /Type /Annot /Subtype /FreeText /Rect [0 0 600 800] /Contents (x) >>'], [3, page.replace('/Annots [ ', '/Annots [ 20 0 R ')]]],
    ['katalog', [[1, body(signed, 1).replace('/Pages 2 0 R', '/Pages 2 0 R /OpenAction << /S /JavaScript /JS (x) >>')]]],
    ['překreslení formuláře', [[1, body(signed, 1).replace('/SigFlags', '/NeedAppearances true /SigFlags')]]],
  ]
  for (const [name, objects] of cases) {
    const changed = append(signed, objects)
    assert.equal(await changes(changed), 'content', name)
    const [first, last] = await inspect(await sign(changed)) // ani s dalším podpisem
    assert.deepEqual([first.laterChanges, last.coversWholeFile], ['content', true], name)
    assert.deepEqual(await textOf(changed.slice(0, first.revisionLength)), [REAL], 'podepsanou verzi jde pořád ukázat')
  }
})

test('smazaný podpis je změna dokumentu pro ten, který po něm zůstal', async () => {
  const both = await sign(await signPdf(build(simple(REAL)), { ...(await identity('ec', 'Bob')), font }))
  const catalog = body(both, 1)
  const [, first] = /\/Fields \[ (\d+ 0 R) \d+ 0 R \]/.exec(catalog)!
  const cut = append(both, [[1, catalog.replace(`${first} `, '')]])
  assert.equal((await inspect(cut)).length, 1)
  assert.equal(await changes(cut), 'content')
})

test('změny, na které tabulka xref neupozorní', async () => {
  const signed = await sign(build(simple(REAL)))
  assert.equal(await changes(append(signed, [[30, 'null'], [5, show(FAKE), false]])), 'content', 'objekt mimo tabulku')
  assert.equal(await changes(join(append(signed, [[30, 'null']]), 'trailer\n<< /Root 1 0 R >>\n')), 'content', 'hlavička navíc')
  const offset = (by: number) => `30 1\n${String(signed.length + by).padStart(10, '0')}`
  const shifted = binary(append(signed, [[30, 'null']])).replace(offset(0), offset(1))
  assert.equal(await changes(join(shifted)), 'content', 'odkaz vedle')
  const lost = binary(append(signed, [[30, 'null']])).replace(/\/Prev \d+(?!.*\/Prev)/s, '/Prev 5')
  assert.equal(await changes(join(lost)), 'content', 'přetržená návaznost')
})

test('objekt, na který dokument odkazoval předem, je změna obsahu', async () => {
  const signed = await sign(build(simple(REAL).map(([num, text]) => [num, num === 3 ? text.replace('5 0 R', '[5 0 R 40 0 R]') : text])))
  assert.equal(await changes(append(signed, [[41, show(FAKE)]])), 'none')
  const filled = append(signed, [[40, show(FAKE)]])
  assert.match((await textOf(filled))[0], /9 900 000/)
  assert.equal(await changes(filled), 'content')
})

test('přepsaný proud objektů mění i všechno, co v něm je', async () => {
  const original = hybrid()
  const signed = await sign(original)
  const page = body(signed, 8).replace('/F1 7 0 R', '/F1 6 0 R')
  assert.equal(await changes(append(signed, [[8, page]])), 'content')
})

test('údaje, které se nezobrazují, dokument nemění', async () => {
  const signed = await sign(build([...simple(REAL).filter(([num]) => num !== 1), [1, '<< /Type /Catalog /Pages 2 0 R /Metadata 8 0 R >>'], [8, stream('<x/>', '/Type /Metadata /Subtype /XML')], [9, '<< /Title (a) >>']]))
  const catalog = body(signed, 1)
  assert.equal(await changes(join(signed, '\n% dodatek\n')), 'none')
  assert.equal(await changes(append(signed, [[9, '<< /Title (b) >>'], [8, stream('<y/>', '/Type /Metadata /Subtype /XML')]], '/Info 9 0 R')), 'none')
  assert.equal(await changes(append(signed, [[30, stream('certifikat')], [1, catalog.replace('/Pages', '/DSS << /Certs [30 0 R] >> /Pages')]])), 'none')
  // Stejný objekt jako metadata i jako obsah strany: na jeho změně záleží.
  const shared = await sign(build(simple(REAL).map(([num, text]) => [num, num === 1 ? text.replace('/Pages', '/Metadata 5 0 R /Pages') : text])))
  assert.equal(await changes(append(shared, [[5, show(FAKE)]])), 'content')
})

test('podpis do připraveného pole', async () => {
  const prepared = (dict = '') => build([...simple(REAL).filter(([num]) => num !== 1 && num !== 3), [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [20 0 R] >> >>'], [3, PAGE.replace('/Contents', '/Annots [20 0 R] /Contents')], [20, field(`/Rect [10 10 100 40] ${dict}`)]])
  const signed = await sign(prepared())
  const dict = body(signed, 20)
  const filled = (text: string) => append(signed, [[30, '<< /Type /Sig >>'], [20, text]])
  assert.equal(await changes(filled(dict.replace('/F 4', '/F 132 /V 30 0 R'))), 'signatures')
  assert.equal(await changes(filled(dict.replace('/F 4', '/V 30 0 R').replace('[ 10 10 100 40 ]', '[ 0 0 600 800 ]').replace('[10 10 100 40]', '[0 0 600 800]'))), 'content', 'zvětšené přes celou stranu')
})

test('uzamčený dokument: vadí každá změna kromě razítek a údajů k ověření', async () => {
  const id = await rsaIdentity('Autor')
  const reference = '/M (D:20261228080000Z) /Reference [<< /TransformMethod /DocMDP /TransformParams << /P 1 >> >>]'
  const locked = await signRaw(build(simple(REAL)), 'adbe.pkcs7.detached', (d) => envelope(id, 'sha256', { attributes: [contentType(), messageDigest(digest('sha256', d))] }), reference)
  const broken = async (pdf: Uint8Array) => (await inspect(pdf))[0].lockBroken
  assert.equal(await broken(locked), undefined)
  assert.equal(await broken(join(locked, '\n')), undefined)
  assert.equal(await broken(append(locked, [[5, show(FAKE)]])), true)
  await assert.rejects(sign(locked), /uzamčený/)
})

test('uzamčení po podepsání platí i u obyčejného podpisu', async () => {
  const pdf = (lock: string, reference: string) => build([...simple(REAL).filter(([num]) => num !== 1), [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [20 0 R] >> >>'], [20, field(`/Rect [0 0 0 0] /V 21 0 R ${lock}`)], [21, `<< /Type /Sig ${reference} >>`]])
  const allowed = async (...args: [string, string]) => (await inspectPdf(pdf(...args))).allowed
  assert.equal(await allowed('', ''), 'any')
  assert.equal(await allowed('/Lock << /Type /SigFieldLock /Action /All /P 1 >>', ''), 'none')
  assert.equal(await allowed('', '/Reference [<< /TransformMethod /FieldMDP /TransformParams << /Action /All /P 1 >> >>]'), 'none')
  assert.equal(await allowed('/Lock << /Type /SigFieldLock /Action /All >>', ''), 'any')
})
