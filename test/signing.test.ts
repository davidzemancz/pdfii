import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from 'pdf-lib'
import type { CertStore } from '../src/main/certstore/index.ts'
import { UserError } from '../src/main/errors.ts'
import { createSigning, readPdf } from '../src/main/signing.ts'
import { addTimestamp, rsaIdentity } from './cms.ts'
import { font, identity, samplePdf } from './helpers.ts'
import { signPdf } from '../src/main/pdf/sign.ts'
import { inTemp } from './temp.ts'

const assets = fileURLToPath(new URL('../assets', import.meta.url))
const create = (store: Partial<CertStore>) => createSigning(assets, { list: async () => [], sign: async () => assert.fail('klíč se neměl použít'), checkTrust: async (r) => r.map(() => true), ...store }, { read: async () => undefined })

test('nečitelný certifikát v úložišti neznemožní použít ostatní', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { cert } = await identity('ec')
  const signing = create({ list: async () => [{ id: 'a', cert, chain: [] }, { id: 'b', cert: new Uint8Array([0x30, 3, 2, 1, 1]), chain: [] }] })
  assert.deepEqual((await signing.listCerts()).map((c) => c.id), ['a'])
})

test('certifikáty jsou seřazené: platné první, z nich nejdéle platící', async () => {
  const day = 864e5
  const certs = await Promise.all([[-9, -1], [-1, 10], [-1, 20], [5, 90]].map(async ([from, to], i) =>
    ({ id: String(i), cert: (await rsaIdentity(`C${i}`, { from: Date.now() + from * day, to: Date.now() + to * day })).cert, chain: [] })))
  const listed = await create({ list: async () => certs }).listCerts()
  assert.deepEqual(listed.map((c) => [c.id, c.info.usable]), [['2', true], ['1', true], ['3', false], ['0', false]])
})

test('podpis jiným klíčem se neuloží', inTemp(async (dir) => {
  const [alice, bob] = [await identity('ec', 'Alice'), await identity('ec', 'Bob')]
  const target = join(dir, 'b.pdf')
  const document = { path: join(dir, 'a.pdf'), bytes: await samplePdf(false) }
  const chosen = { id: 'a', cert: alice.cert, chain: [] }
  await assert.rejects(create({ sign: (_c, data) => bob.sign(data) }).sign(document, chosen, undefined, { path: target, replace: false }), /Kontrola hotového podpisu selhala/)
  assert.ok(!existsSync(target))
}))

test('změněný dokument se odmítne dřív, než se použije klíč', inTemp(async (dir) => {
  const { cert } = await identity('ec')
  const document = { path: join(dir, 'a.pdf'), bytes: await samplePdf(false) }
  writeFileSync(document.path, 'jiný obsah')
  await assert.rejects(create({}).sign(document, { id: 'a', cert, chain: [] }, undefined, { path: document.path, replace: true }), /změnil/)
  assert.equal(readFileSync(document.path, 'utf8'), 'jiný obsah')
}))

test('časové razítko nahradí čas podepisujícího, jen když je jeho vydavatel důvěryhodný', async () => {
  const signed = await signPdf(await samplePdf(false), { ...(await identity('rsa', 'Alice')), font })
  const claimed = (await create({}).inspect(signed)).signatures[0].time
  const stamped = await addTimestamp(signed, await rsaIdentity('Autorita', { usage: ['1.3.6.1.5.5.7.3.8'], from: 0 }), new Date('2019-05-05T10:00:00Z'))
  // Certifikát je důvěryhodný jen v čase, který uvedl podepisující.
  const inspect = async (timestamp: boolean | undefined) => (await create({ checkTrust: async (requests) => requests.map((_, i) => (i === 1 ? timestamp : i === 2)) }).inspect(stamped)).signatures[0]
  const trusted = await inspect(true)
  assert.deepEqual([trusted.time, trusted.timeSource, trusted.trusted, trusted.certValidAtTime], ['2019-05-05T10:00:00.000Z', 'timestamp', false, false])
  for (const answer of [false, undefined]) {
    const s = await inspect(answer)
    assert.deepEqual([s.time, s.timeSource, s.trusted, s.certValidAtTime, s.timestampTrusted], [claimed, 'signer', true, true, undefined])
    assert.match(s.problem!, answer === false ? /nevydala důvěryhodná/ : /nepodařilo zjistit/)
  }
  const failed = await create({ checkTrust: () => Promise.reject(new Error('x')) }).inspect(stamped)
  assert.equal(failed.signatures[0].trusted, undefined)
})

test('soubor, který není PDF, se odmítne', inTemp(async (dir) => {
  const path = join(dir, 'a.pdf')
  writeFileSync(path, 'text')
  await assert.rejects(readPdf(path), (e) => e instanceof UserError && /není PDF/.test(e.message))
  writeFileSync(path, await (await PDFDocument.create()).save())
  assert.equal((await readPdf(path)).path, path)
}))
