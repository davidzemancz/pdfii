import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PDFDocument, PDFName } from 'pdf-lib'
import { signPdf } from '../src/main/pdf/sign.ts'
import { inspectPdf, parsePdfDate } from '../src/main/pdf/verify.ts'
import { font, identity, samplePdf } from './helpers.ts'

const place = { page: 1, rect: [60, 100, 260, 160] as [number, number, number, number] }

for (const streams of [false, true]) for (const type of ['rsa', 'ec'] as const) {
  test(`podpis a ověření (${streams ? 'xref stream' : 'xref tabulka'}, ${type})`, async () => {
    const original = await samplePdf(streams)
    const id = await identity(type)
    const signed = await signPdf(original, { ...id, font, place })
    assert.deepEqual(signed.subarray(0, original.length), original, 'původní bajty se nesmí změnit')
    const { signatures: [s, ...rest] } = await inspectPdf(signed)
    assert.equal(rest.length, 0)
    assert.equal(s.integrity, 'ok', s.problem)
    assert.equal(s.coversWholeFile, true)
    assert.equal(s.certValidAtTime, true)
    assert.equal(s.timeSource, 'signer')
    assert.equal(s.page, 1)
    assert.deepEqual(s.signer, { name: 'Žofie Příkladová', organization: 'Testovací s.r.o.' })
  })

  test(`druhý podpis nezneplatní první (${streams}, ${type})`, async () => {
    const first = await signPdf(await samplePdf(streams), { ...(await identity(type)), font, place })
    const second = await signPdf(first, { ...(await identity(type, 'Jiří Druhý')), font, place: { page: 1, rect: [300, 100, 500, 160] } })
    const { signatures: s } = await inspectPdf(second)
    assert.deepEqual(s.map((x) => [x.integrity, x.coversWholeFile, x.signer?.name]), [['ok', false, 'Žofie Příkladová'], ['ok', true, 'Jiří Druhý']])
    assert.equal(s[0].revisionLength, first.length)
    assert.deepEqual(second.subarray(0, s[0].revisionLength), first)
  })
}

test('změna jediného bajtu se pozná', async () => {
  const signed = await signPdf(await samplePdf(false), { ...(await identity()), font, place })
  for (const at of [30, signed.length - 12]) {
    const bad = signed.slice()
    bad[at] ^= 1
    const s = (await inspectPdf(bad)).signatures[0]
    assert.equal(s.integrity, 'broken')
  }
})

test('dodatečně připojená data se poznají', async () => {
  const signed = await signPdf(await samplePdf(false), { ...(await identity()), font })
  const s = (await inspectPdf(new Uint8Array(Buffer.concat([signed, Buffer.from('\n% dodatek\n')])))).signatures[0]
  assert.equal(s.integrity, 'ok')
  assert.equal(s.coversWholeFile, false)
})

test('neviditelný podpis a nepodepsané PDF', async () => {
  const plain = await samplePdf(true)
  assert.deepEqual((await inspectPdf(plain)).signatures, [])
  assert.equal((await inspectPdf(await signPdf(plain, { ...(await identity()), font }))).signatures[0].integrity, 'ok')
})

test('uzamčený dokument nejde podepsat', async () => {
  for (const [P, visible, message] of [[1, false, /zakazuje/], [2, true, /neviditelný/]] as const) {
    const doc = await PDFDocument.create()
    doc.addPage()
    doc.catalog.set(PDFName.of('Perms'), doc.context.obj({ DocMDP: { Type: 'Sig', Reference: [{ TransformMethod: 'DocMDP', TransformParams: { P } }] } }))
    const id = await identity()
    await assert.rejects(signPdf(await doc.save(), { ...id, font, ...(visible ? { place: { ...place, page: 0 } } : {}) }), message)
  }
})

test('zaheslované a poškozené PDF se odmítne', async () => {
  const encrypted = Buffer.from(await samplePdf(false)).toString('latin1').replace('/Root', '/Encrypt << /Filter /Standard >> /Root')
  const id = await identity()
  await assert.rejects(signPdf(new Uint8Array(Buffer.from(encrypted, 'latin1')), { ...id, font }), /heslem/)
  await assert.rejects(inspectPdf(new Uint8Array(Buffer.from('to není pdf'))), /nepodařilo/)
})

test('datum v PDF', () => {
  assert.equal(parsePdfDate("D:20261227110500+01'00'")?.toISOString(), '2026-12-27T10:05:00.000Z')
  assert.equal(parsePdfDate('D:20261227110500Z')?.toISOString(), '2026-12-27T11:05:00.000Z')
  assert.equal(parsePdfDate('nesmysl'), undefined)
})

test('podpisy a razítka z cizího programu (pyHanko)', async () => {
  const read = async (n: string) => (await inspectPdf(new Uint8Array(readFileSync(new URL(`./fixtures/${n}.pdf`, import.meta.url))))).signatures
  const brief = (s: Awaited<ReturnType<typeof read>>) => s.map((x) => [x.kind, x.signer?.name, x.integrity, x.timeSource, x.timestampCerts?.length ?? 0])
  assert.deepEqual(brief(await read('pss')), [['signature', 'Cizí Program', 'ok', 'signer', 0]])
  assert.deepEqual(brief(await read('tst')), [['signature', 'Cizí Program', 'ok', 'timestamp', 1]])
  assert.deepEqual(brief(await read('doctst')), [['signature', 'Cizí Program', 'ok', 'timestamp', 1], ['timestamp', 'Test TSA', 'ok', 'timestamp', 1]])
  const locked = new Uint8Array(readFileSync(new URL('./fixtures/lock1.pdf', import.meta.url)))
  await assert.rejects(signPdf(locked, { ...(await identity()), font }), /zakazuje/)
})
