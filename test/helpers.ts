import { createSign, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as asn1js from 'asn1js'
import * as pkijs from 'pkijs'
import { PDFDocument, degrees } from 'pdf-lib'

pkijs.setEngine('node', new pkijs.CryptoEngine({ name: 'node', crypto: webcrypto as any }))
export const font = new Uint8Array(readFileSync(new URL('../assets/NotoSans-Regular.ttf', import.meta.url)))

/** Vytvoří jednorázový samopodepsaný certifikát; klíč existuje jen v paměti. */
export async function identity(type: 'rsa' | 'ec' = 'rsa', name = 'Žofie Příkladová') {
  const alg = type === 'rsa'
    ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1) }
    : { name: 'ECDSA', namedCurve: 'P-256' }
  const keys = await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']) as webcrypto.CryptoKeyPair
  const cert = new pkijs.Certificate()
  cert.version = 2
  cert.serialNumber = new asn1js.Integer({ value: Date.now() % 1e9 })
  for (const rdn of [cert.subject, cert.issuer]) {
    rdn.typesAndValues.push(
      new pkijs.AttributeTypeAndValue({ type: '2.5.4.3', value: new asn1js.Utf8String({ value: name }) }),
      new pkijs.AttributeTypeAndValue({ type: '2.5.4.10', value: new asn1js.Utf8String({ value: 'Testovací s.r.o.' }) }),
    )
  }
  cert.notBefore.value = new Date(Date.now() - 864e5)
  cert.notAfter.value = new Date(Date.now() + 864e5 * 365)
  await cert.subjectPublicKeyInfo.importKey(keys.publicKey as any)
  await cert.sign(keys.privateKey as any, 'SHA-256')
  const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey))
  return {
    cert: new Uint8Array(cert.toSchema(true).toBER()),
    pkcs8,
    sign: async (d: Uint8Array) => new Uint8Array(createSign('sha256').update(d).sign({ key: pkcs8, format: 'der', type: 'pkcs8' })),
  }
}

export async function samplePdf(useObjectStreams: boolean, rotate = 0) {
  const doc = await PDFDocument.create()
  for (let i = 1; i <= 2; i++) {
    const page = doc.addPage([595, 842])
    page.drawText(`Smlouva, strana ${i}`, { x: 60, y: 760, size: 20 })
    page.setRotation(degrees(rotate))
  }
  return new Uint8Array(await doc.save({ useObjectStreams }))
}
