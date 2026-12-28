import assert from 'node:assert/strict'
import { createPublicKey, sign, verify, generateKeyPairSync, webcrypto, X509Certificate } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import * as asn1js from 'asn1js'
import * as pkijs from 'pkijs'
import { createCertStore, p1363ToDer, SigningCancelled } from '../src/main/certstore/index.ts'
import { UserError } from '../src/main/errors.ts'
import { toArrayBuffer } from '../src/main/pdf/cms.ts'
import { signPdf } from '../src/main/pdf/sign.ts'
import { inspectPdf } from '../src/main/pdf/verify.ts'
import { font, identity, samplePdf } from './helpers.ts'
import { noScripts, onWindows, program } from './programs.ts'
import { inTemp } from './temp.ts'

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
const ca = (name: string) => new Uint8Array(readFileSync(path(`assets/ca/postsignum_${name}.cer`)))
const native = process.platform === 'win32' || existsSync(path('native/bin/certstore'))

test('PostSignum je důvěryhodný, cizí vydavatel stejného jména ne', { skip: !native }, async () => {
  const store = createCertStore(path('native'), path('assets/ca'))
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

test('přiložené certifikáty autorit odpovídají svým názvům a ještě aspoň rok platí', () => {
  const names: Record<string, string> = {
    qca4_root: 'PostSignum Root QCA 4', root_eccr1: 'PostSignum Root QCA ECC R1',
    qca4_sub: 'PostSignum Qualified CA 4', qca5_sub: 'PostSignum Qualified CA 5', vca4_sub: 'PostSignum Public CA 4', vca5_sub: 'PostSignum Public CA 5',
    qca_eccr1ca1: 'PostSignum Qualified ECC R1 CA1', qca_eccr1ca3: 'PostSignum Qualified ECC R1 CA3',
    vca_eccr1ca1: 'PostSignum Public ECC R1 CA1', vca_eccr1ca2: 'PostSignum Public ECC R1 CA2',
  }
  assert.deepEqual(readdirSync(path('assets/ca')).sort(), Object.keys(names).map((name) => `postsignum_${name}.cer`).sort())
  const roots = ['qca4_root', 'root_eccr1'].map((name) => new X509Certificate(ca(name)))
  for (const [file, name] of Object.entries(names)) {
    const cert = new X509Certificate(ca(file))
    assert.equal(/CN=(.*)/.exec(cert.subject)![1], name)
    assert.ok(cert.ca, name)
    assert.ok(Date.parse(cert.validTo) > Date.now() + 365 * 864e5, `${name} platí jen do ${cert.validTo}, vydavatel už nejspíš má nový`)
    assert.ok(roots.some((root) => cert.checkIssued(root) && cert.verify(root.publicKey)), name)
  }
})

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
/** Úložiště, místo kterého odpovídá skript `body`. */
const storeOf = (dir: string, body: string) => { program(join(dir, 'bin', 'certstore'), body); return createCertStore(dir, path('assets/ca')) }

/** Certifikát, který se jen tváří, že ho vydal `issuer`. */
async function forged(issuer: Uint8Array): Promise<Uint8Array> {
  const keys = await webcrypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1) }, true, ['sign', 'verify'])
  const cert = new pkijs.Certificate({ version: 2, serialNumber: new asn1js.Integer({ value: 7 }), issuer: pkijs.Certificate.fromBER(toArrayBuffer(issuer)).subject })
  cert.subject.typesAndValues.push(new pkijs.AttributeTypeAndValue({ type: '2.5.4.3', value: new asn1js.Utf8String({ value: 'Podvržený' }) }))
  cert.notBefore.value = new Date(Date.now() - 864e5)
  cert.notAfter.value = new Date(Date.now() + 864e5)
  await cert.subjectPublicKeyInfo.importKey(keys.publicKey as never)
  await cert.sign(keys.privateKey as never, 'SHA-256')
  return new Uint8Array(cert.toSchema(true).toBER())
}

test('řetěz se doplní přiloženými autoritami, jen když certifikát opravdu vydaly', noScripts, inTemp(async (dir) => {
  const [own, fake] = [(await identity('ec')).cert, await forged(ca('qca4_root'))]
  assert.ok(new X509Certificate(fake).checkIssued(new X509Certificate(ca('qca4_root'))), 'jméno vydavatele sedí')
  const listed = [{ id: 'a', cert: ca('qca4_sub') }, { id: 'b', cert: ca('qca4_root') }, { id: 'c', cert: own }, { id: 'd', cert: fake }, { id: 'e', cert: fake, chain: [ca('qca4_sub')] }]
  const output = JSON.stringify(listed.map(({ id, cert, chain = [] }) => ({ id, cert: b64(cert), chain: chain.map(b64) })))
  const store = storeOf(dir, `process.stdout.write(${JSON.stringify(output)})`)
  assert.deepEqual((await store.list()).map(({ id, chain }) => [id, chain]), [['a', [ca('qca4_root')]], ['b', []], ['c', []], ['d', []], ['e', [ca('qca4_sub'), ca('qca4_root')]]])
}))

test('návratový kód 2 je zrušení uživatelem, jiný je chyba s podrobnostmi', noScripts, inTemp(async (dir) => {
  const { cert } = await identity('ec')
  const signing = (body: string) => storeOf(dir, body).sign({ id: 'a', cert, chain: [] }, new Uint8Array([1]))
  const cause = (e: Error) => (e.cause as Error).message
  await assert.rejects(signing('process.exit(2)'), SigningCancelled)
  await assert.rejects(signing('console.error("PIN blocked"); process.exit(1)'), (e: Error) => e instanceof UserError && !(e instanceof SigningCancelled) && /token/.test(e.message) && cause(e) === 'PIN blocked')
  await assert.rejects(signing('process.exit(1)'), (e: Error) => /neodpovídá/.test(cause(e)))
  await assert.rejects(signing('process.kill(process.pid, "SIGTERM")'), (e: Error) => /neodpovídá/.test(cause(e)))
}))

test('pomocný program dostane id a data v base64; když skončí dřív, než je přečte, aplikace nespadne', noScripts, inTemp(async (dir) => {
  const echo = storeOf(dir, 'console.log(Buffer.from(JSON.stringify([args, input()])).toString("base64"))')
  const output = await echo.sign({ id: 'ab12', cert: ca('qca4_sub'), chain: [] }, new Uint8Array([0, 255]))
  assert.deepEqual(JSON.parse(Buffer.from(output).toString()), [['sign', 'ab12'], 'AP8='])
  await assert.rejects(storeOf(dir, 'process.exit(1)').checkTrust([{ certs: [new Uint8Array(5e6)] }]), /neodpovídá/)
}))

test('na Windows se podpis ECDSA převede do DER, RSA zůstane', noScripts, inTemp(async (dir) => {
  const [ec, rsa] = [await identity('ec'), await identity('rsa')]
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const data = new Uint8Array([1, 2, 3])
  const raw = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
  const store = createCertStore(join(dir, 'native'), path('assets/ca'))
  await onWindows(dir, `process.stdout.write('${raw.toString('base64')}')`, async () => {
    assert.ok(verify('sha256', data, createPublicKey(privateKey), await store.sign({ id: 'a', cert: ec.cert, chain: [] }, data)))
    assert.deepEqual(await store.sign({ id: 'a', cert: rsa.cert, chain: [] }, data), new Uint8Array(raw))
  })
}))
