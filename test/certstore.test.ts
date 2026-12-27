import assert from 'node:assert/strict'
import { createPublicKey, sign, verify, generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createCertStore, p1363ToDer } from '../src/main/certstore/index.ts'
import { signPdf } from '../src/main/pdf/sign.ts'
import { inspectPdf } from '../src/main/pdf/verify.ts'
import { font, identity, samplePdf } from './helpers.ts'

test('převod ECDSA podpisu z .NET do DER', () => {
  for (const namedCurve of ['P-256', 'P-521']) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve })
    const publicKey = createPublicKey(privateKey)
    for (let i = 0; i < 50; i++) {
      const data = Buffer.from(`data ${i}`)
      const raw = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
      assert.ok(verify('sha256', data, publicKey, p1363ToDer(raw)))
    }
  }
})

const path = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url))
const native = process.platform === 'win32' || existsSync(path('native/bin/certstore'))

test('PostSignum je důvěryhodný, cizí vydavatel stejného jména ne', { skip: !native }, async () => {
  const store = createCertStore(path('native'), path('assets/ca'))
  const ca = (name: string) => new Uint8Array(readFileSync(path(`assets/ca/postsignum_${name}.cer`)))
  const fake = await identity('rsa', 'PostSignum Root QCA 4')
  const time = '2026-06-01T00:00:00Z'
  assert.deepEqual(await store.checkTrust([
    { certs: [ca('qca4_sub')], time }, { certs: [ca('qca5_sub')], time }, { certs: [ca('qca_eccr1ca1')], time },
    { certs: [fake.cert, ca('qca4_root')] }, { certs: [ca('qca4_sub')], time: '2050-01-01T00:00:00Z' },
  ]), [true, true, true, false, false])
})

// Běží v CI proti opravdovému úložišti s testovacím certifikátem. Hodnota je jeho SHA-1 otisk.
const id = process.env.PDFII_TEST_CERT?.toLowerCase()
test('podpis přes systémové úložiště', { skip: !id }, async () => {
  const store = createCertStore(path('native'), path('assets/ca'))
  const found = (await store.list()).find((c) => c.id === id)
  assert.ok(found, 'certifikát v úložišti chybí')
  const signed = await signPdf(await samplePdf(true), { ...found, font, sign: (d) => store.sign(found, d) })
  const [s] = (await inspectPdf(signed)).signatures
  assert.equal(s.integrity, 'ok', s.problem)
  assert.deepEqual(await store.checkTrust([{ certs: s.certs, time: s.time }, { certs: [new Uint8Array([1])] }]), [false, undefined], 'samopodepsaný certifikát nesmí být důvěryhodný')
  await assert.rejects(store.sign({ ...found, id: '0'.repeat(40) }, new Uint8Array([1])), (e: Error) => /není/.test(String(e.cause)))
})
