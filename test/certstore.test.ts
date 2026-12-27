import assert from 'node:assert/strict'
import { createPublicKey, sign, verify, generateKeyPairSync, X509Certificate } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createCertStore, p1363ToDer } from '../src/main/certstore/index.ts'
import { signPdf } from '../src/main/pdf/sign.ts'
import { inspectPdf } from '../src/main/pdf/verify.ts'
import { font, samplePdf } from './helpers.ts'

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

// Běží v CI proti opravdovému úložišti s testovacím certifikátem. Hodnota je jeho SHA-1 otisk.
const id = process.env.PDFII_TEST_CERT?.toLowerCase()
test('podpis přes systémové úložiště', { skip: !id }, async () => {
  const store = createCertStore(fileURLToPath(new URL('../native', import.meta.url)))
  const found = (await store.list()).find((c) => c.id === id)
  assert.ok(found, 'certifikát v úložišti chybí')
  const isEc = new X509Certificate(found.cert).publicKey.asymmetricKeyType === 'ec'
  const signed = await signPdf(await samplePdf(true), { ...found, font, sign: (d) => store.sign(found.id, d, isEc) })
  const [s] = (await inspectPdf(signed)).signatures
  assert.equal(s.integrity, 'ok', s.problem)
  assert.equal(await store.checkTrust(s.certs, s.time), false, 'samopodepsaný certifikát nesmí být důvěryhodný')
  await assert.rejects(store.sign('0'.repeat(40), new Uint8Array([1]), false), /není/)
})
