// Pokusy oklamat aplikaci: aby o podpisu tvrdila něco, co neplatí, nebo aby uživatel podepsal něco jiného, než co vidí.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as pkijs from 'pkijs'
import { signPdf } from '../src/main/pdf/sign.ts'
import { inspectPdf } from '../src/main/pdf/verify.ts'
import { addTimestamp, contentType, digest, editEnvelope, envelope, messageDigest, rsaIdentity } from './cms.ts'
import { font, identity, samplePdf } from './helpers.ts'
import { append, binary, build, FONT, join, lastGap, PAGE, show, signRaw, simple, stream, textOf, type Obj } from './pdfs.ts'

const [REAL, FAKE] = ['Cena je 100 000 Kc', 'Cena je 9 900 000 Kc']
const alice = await identity('rsa', 'Alice')
const signed = await signPdf(build(simple(REAL)), { ...alice, font })
const inspect = async (pdf: Uint8Array) => (await inspectPdf(pdf)).signatures
const one = async (pdf: Uint8Array) => { const [s, ...rest] = await inspect(pdf); assert.equal(rest.length, 0); return s }

/** Přesune obálku podpisu na místo `at`. Otisk nepodepsanou mezeru vynechává, takže bude dál souhlasit. */
function moveEnvelope(pdf: Uint8Array, at: number): Uint8Array {
  const [start, end] = lastGap(pdf)
  return join(pdf.subarray(0, at), pdf.subarray(start, end), pdf.subarray(at, start), pdf.subarray(end))
}

/** Přesune obálku a na konec souboru připíše slovník podpisu, který s novým místem souhlasí. */
function moveAndOverride(pdf: Uint8Array, at: number): Uint8Array {
  const moved = moveEnvelope(pdf, at)
  const [, num, head] = /(\d+) 0 obj\n(<< \/Type \/Sig .*?)\/ByteRange/s.exec(binary(pdf))!
  const [start, end] = lastGap(pdf)
  return join(moved, `\n${num} 0 obj\n${head}/ByteRange [0 ${at} ${at + end - start} ${pdf.length - at - end + start}] /Contents <00> >>\nendobj\n`)
}

test('přesunutá mezera pro podpis: skrytá verze v připraveném dokumentu', async () => {
  const objects = simple(REAL)
  const prepared = build([...objects, [5, show(FAKE), false]])
  assert.deepEqual(await textOf(prepared), [REAL])
  const forged = moveAndOverride(await signPdf(prepared, { ...alice, font }), 14)
  assert.deepEqual(await textOf(forged), [FAKE])
  assert.notEqual((await one(forged)).integrity, 'ok')
})

test('přesunutá mezera pro podpis: návrat ke starší verzi obyčejného dokumentu', async () => {
  const draft = build(simple(FAKE))
  const forged = moveAndOverride(await signPdf(append(draft, [[5, show(REAL)]]), { ...alice, font }), draft.length + 4)
  assert.notEqual((await one(forged)).integrity, 'ok')
})

for (const [where, open, close] of [['v obsahu proudu', ' /Contents <00> >>\nendobj', ''], ['ve vlastním slovníku', ' /Contents ', ' >>']] as const) {
  test(`přesunutá mezera pro podpis: slovník připravený předem ${where}`, async () => {
    const pad = (n: number) => String(n).padStart(10, '0')
    const prepare = (range: number[]) => {
      const planted = `<< /Type /Sig /SubFilter /ETSI.CAdES.detached /ByteRange [0 ${range.map(pad).join(' ')}]${open}${close}`
      const objects = simple(REAL).filter(([num]) => num !== 1)
      return build([[1, '<< /Type /Catalog /Pages 2 0 R /AcroForm 10 0 R >>'], ...objects, [5, show(REAL)], [5, show(FAKE), false], [10, '<< /Fields [11 0 R] >>'],
        [11, '<< /Type /Annot /Subtype /Widget /FT /Sig /T (Podpis1) /Rect [0 0 0 0] /V 900 0 R >>'],
        close ? [900, planted] : [19, stream(`900 0 obj\n${planted}`)]])
    }
    // Útočník zná předem jen veřejný certifikát, z něj si spočítá, kde co bude.
    const probe = prepare([0, 0, 0])
    const at = close ? binary(probe).indexOf(`${open}${close}`) + open.length : binary(probe).indexOf('\nstream\n900 0 obj')
    const signedProbe = await signPdf(probe, { cert: alice.cert, sign: async () => new Uint8Array(256), font })
    const [start, end] = lastGap(signedProbe)
    const document = prepare([at, at + end - start, signedProbe.length - at - end + start])
    const forged = moveEnvelope(await signPdf(document, { ...alice, font }), at)
    for (const s of await inspect(forged)) assert.notEqual(s.integrity, 'ok')
  })
}

test('podepsat jde jen to, co uživatel vidí', async () => {
  const other: Obj[] = [[8, '<< /Type /Pages /Kids [9 0 R] /Count 1 >>'], [9, PAGE.replace('5 0 R', '6 0 R').replace('2 0 R', '8 0 R')], [6, show(FAKE)]]
  for (const hidden of [
    [1, '<< /Type /Catalog /Pages 8 0 R >>', false], // jiný katalog, na který xref neodkazuje
    [2, '<< /Type /Pages /Kids [9 0 R] /Count 1 >>', false],
    [3, PAGE.replace('5 0 R', '6 0 R'), false],
  ] as Obj[]) {
    const pdf = build([...simple(REAL), ...other, hidden])
    assert.deepEqual(await textOf(pdf), [REAL])
    await assert.rejects(signPdf(pdf, { ...alice, font }), /poškozenou vnitřní strukturu/)
  }
  // Chybný odkaz donutí prohlížeč odvodit si strukturu jinak, vybrat si přitom může i jiný katalog.
  const pdf = build([...simple(REAL), ...other, [12, '<< /Type /Catalog /Pages 8 0 R >>'], [13, 'null']])
  const at = binary(pdf).lastIndexOf('xref\n0 ')
  const broken = join(pdf.subarray(0, at), 'trailer\n<< /Root 12 0 R >>\n', binary(pdf.subarray(at)).replace(/startxref\n\d+/, `startxref\n${at + 26}`).replace(/\d{10} 00000 n \n(?=trailer)/, '0000000001 00000 n \n'))
  await assert.rejects(signPdf(broken, { ...alice, font }), /poškozenou vnitřní strukturu/)
})

test('strana, kterou pdf-lib přehlíží, neposune podpis jinam', async () => {
  const pdf = build([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 >>'], [3, PAGE], [4, PAGE.replace('/Type /Page ', '')], [5, show(REAL)], [7, FONT]])
  assert.equal((await textOf(pdf)).length, 2)
  await assert.rejects(signPdf(pdf, { ...alice, font, place: { page: 0, rect: [60, 100, 260, 160] } }), /seznam stran/)
  assert.equal((await one(await signPdf(pdf, { ...alice, font }))).integrity, 'ok')
})

test('vyměněný certifikát podepisujícího', async () => {
  const stranger = await rsaIdentity('Bob')
  const forged = editEnvelope(signed, (sd) => {
    const original = sd.certificates![0] as pkijs.Certificate
    const { certificate } = stranger // jiné jméno, ale klíč, vydavatel i číslo jako u Alice
    Object.assign(certificate, { serialNumber: original.serialNumber, issuer: original.issuer, subjectPublicKeyInfo: original.subjectPublicKeyInfo })
    sd.certificates = [pkijs.Certificate.fromBER(certificate.toSchema(true).toBER())]
  })
  const s = await one(forged)
  assert.deepEqual([s.signer?.name, s.integrity], ['Bob', 'broken'])
  assert.match(s.problem!, /certifikát není ten/)
})

test('čas přepsaný na konci souboru neplatí', async () => {
  const [, num, dict] = /(\d+) 0 obj\n(<< \/Type \/Sig .*?>>)\nendobj/s.exec(binary(signed))!
  const forged = append(signed, [[Number(num), dict.replace(/\/M \(.*?\)/, "/M (D:20200101120000+01'00')")]])
  const s = await one(forged)
  assert.equal(s.time, (await one(signed)).time)
  assert.equal(s.laterChanges, 'content')
})

test('obálka s neúplnými podepsanými atributy', async () => {
  const id = await rsaIdentity('Alice')
  const pdf = await samplePdf(false)
  const sha1 = (data: Uint8Array) => digest('sha1', data)
  const check = async (subFilter: string, make: (data: Uint8Array) => Uint8Array) => { const s = await one(await signRaw(pdf, subFilter, make)); return [s.integrity, s.problem ?? ''] as const }
  const cases: [string, string, (d: Uint8Array) => Uint8Array, string, RegExp][] = [
    ['otisk nekryje dokument', 'adbe.pkcs7.sha1', (d) => envelope(id, 'sha1', { attributes: [contentType()], content: sha1(d) }), 'unsupported', /otisk/],
    ['chybí otisk', 'adbe.pkcs7.detached', () => envelope(id, 'sha256', { attributes: [contentType()] }), 'unsupported', /otisk/],
    ['jiný druh dat', 'adbe.pkcs7.detached', (d) => envelope(id, 'sha256', { attributes: [contentType('1.2.840.113549.1.9.16.1.4'), messageDigest(digest('sha256', d))] }), 'unsupported', /druhu/],
    ['chybí certifikát', 'ETSI.CAdES.detached', (d) => envelope(id, 'sha256', { attributes: [contentType(), messageDigest(digest('sha256', d))] }), 'unsupported', /certifikát/],
    ['starší formát', 'adbe.pkcs7.sha1', (d) => envelope(id, 'sha1', { attributes: [contentType(), messageDigest(sha1(sha1(d)))], content: sha1(d) }), 'ok', /zastaralý/],
    ['bez atributů', 'adbe.pkcs7.detached', (d) => envelope(id, 'sha256', { data: d }), 'ok', /^$/],
    ['SHA-1', 'adbe.pkcs7.detached', (d) => envelope(id, 'sha1', { attributes: [contentType(), messageDigest(sha1(d))] }), 'ok', /zastaralý/],
    ['neznámý formát', 'adbe.x509.rsa_sha1', (d) => envelope(id, 'sha1', { data: d }), 'unsupported', /formát \(adbe\.x509\.rsa_sha1\)/],
    ['nečitelná obálka', 'adbe.pkcs7.detached', () => new Uint8Array([1, 2, 3]), 'unsupported', /nepodařilo/i],
  ]
  for (const [name, subFilter, make, integrity, problem] of cases) {
    const found = await check(subFilter, make)
    assert.equal(found[0], integrity, name)
    assert.match(found[1], problem, name)
  }
})

test('krátký klíč a certifikát k jinému účelu', async () => {
  const pdf = await samplePdf(false)
  const problem = async (options: Parameters<typeof rsaIdentity>[1]) => {
    const id = await rsaIdentity('Alice', options)
    return (await one(await signRaw(pdf, 'adbe.pkcs7.detached', (d) => envelope(id, 'sha256', { attributes: [contentType(), messageDigest(digest('sha256', d))] })))).problem
  }
  assert.match((await problem({ bits: 1024 }))!, /zastaralý/)
  assert.match((await problem({ usage: ['1.3.6.1.5.5.7.3.1'] }))!, /není určený k podepisování/)
  assert.equal(await problem({ usage: ['1.3.6.1.5.5.7.3.2', '1.3.6.1.5.5.7.3.4'] }), undefined) // přihlašování i e-mail
})

test('podpis přenesený na jiná data odstraněním atributů', async () => {
  const [start, end] = lastGap(signed)
  let attributes = new Uint8Array()
  const stripped = editEnvelope(signed, (sd) => { attributes = new Uint8Array(sd.signerInfos[0].signedAttrs!.encodedValue); sd.signerInfos[0].signedAttrs = undefined })
  const gap = binary(stripped.subarray(start, end))
  const document = binary(build(simple(FAKE))).replace('/Type /Catalog', '/Type /Catalog /AcroForm << /Fields [90 0 R] >>')
  const forged = join(gap, attributes, '\n', document, `90 0 obj\n<< /FT /Sig /T (S) /V 91 0 R >>\nendobj\n91 0 obj\n<< /Type /Sig /SubFilter /ETSI.CAdES.detached /ByteRange [0 0 ${gap.length} ${attributes.length}] /Contents <00> >>\nendobj\n`)
  assert.notEqual((await one(forged)).integrity, 'ok')
})

test('neplatný rozsah podepsaných bajtů', async () => {
  const text = binary(signed)
  const [range, a, b, c] = /\/ByteRange \[0 (\d+) (\d+) (\d+)\]/.exec(text)!
  const n = (value: string, by = 0) => String(Number(value) + by).padStart(10, '0')
  const broken = async (changed: string) => { const s = await one(join(text.replace(range, `/ByteRange ${changed}`))); assert.equal(s.integrity, 'broken'); return s.problem! }
  for (const changed of [`[1 ${a} ${b} ${c}]`, `[0 ${b} ${a} ${c}]`, `[0 ${a} ${b} ${n(c, 1)}]`, `[0 ${a} ${b}           ]`]) assert.match(await broken(changed), /Nejde určit/, changed)
  for (const changed of [`[0 ${n(a, -1)} ${b} ${c}]`, `[0 ${a} ${n(b, 1)} ${n(c, -1)}]`]) assert.match(await broken(changed), /cizí data/, changed)
})

test('poškozený podpis se nikdy nevydává za platný ani za nepodepsaný dokument', async (t) => {
  t.mock.method(console, 'warn', () => {}) // pdf-lib hlásí poškozené objekty
  t.mock.method(console, 'error', () => {})
  const [start, end] = lastGap(signed)
  for (let at = 0; at < signed.length; at += 11) {
    if (at >= start && at < end) continue // obálku chrání její vlastní podpis, ne otisk dokumentu
    const bad = signed.slice()
    bad[at] ^= 1
    const found = await inspectPdf(bad).then(({ signatures }) => signatures.map((s) => s.integrity), () => ['chyba'])
    assert.ok(found.length && !found.includes('ok'), `bajt ${at}: ${found}`)
  }
})

test('časové razítko od neznámé autority podpis nepoškodí, ale je poznat', async () => {
  const tsa = await rsaIdentity('Falešná autorita', { usage: ['1.3.6.1.5.5.7.3.8'], from: 0 })
  const s = await one(await addTimestamp(signed, tsa, new Date('2019-05-05T10:00:00Z')))
  assert.deepEqual([s.integrity, s.time, s.timeSource, s.claimedTime], ['ok', '2019-05-05T10:00:00.000Z', 'timestamp', (await one(signed)).time])
  const wrong = await one(await addTimestamp(signed, await rsaIdentity('Bez oprávnění'), new Date()))
  assert.equal(wrong.timeSource, 'signer')
  assert.match(wrong.problem!, /razítko k podpisu nepatří/)
})

test('strom stran odkazující sám na sebe nezdrží otevření', { timeout: 5000 }, async () => {
  const levels: Obj[] = Array.from({ length: 40 }, (_, i) => [2 + i, `<< /Type /Pages /Count 1 /Kids [${3 + i} 0 R ${3 + i} 0 R] >>`])
  const pdf = build([[1, '<< /Type /Catalog /Pages 2 0 R >>'], ...levels, [42, '<< /Type /Page /MediaBox [0 0 100 100] >>']])
  assert.deepEqual(await inspect(pdf), [])
  await assert.rejects(signPdf(pdf, { ...alice, font }), /poškozenou/)
})

test('jméno a čas bez podpisu nejsou údaje z certifikátu', async () => {
  const s = await one(await signRaw(await samplePdf(false), 'x', () => new Uint8Array(), '/Name (Ceska sporitelna, a.s.) /M (D:20261228080000Z)'))
  assert.deepEqual([s.integrity, s.signer?.name, s.issuer], ['unsupported', 'Ceska sporitelna, a.s.', undefined])
  const id = await rsaIdentity('Alice')
  const timeless = await one(await signRaw(await samplePdf(false), 'adbe.pkcs7.detached', (d) => envelope(id, 'sha256', { data: d }), ''))
  assert.deepEqual([timeless.integrity, timeless.time, timeless.certValidAtTime], ['ok', undefined, undefined])
})
