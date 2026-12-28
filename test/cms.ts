// Ručně sestavené podpisové obálky CMS, i takové, jaké by poctivý program nevytvořil.
import { createHash, createPrivateKey, sign, webcrypto, type KeyObject } from 'node:crypto'
import * as asn1js from 'asn1js'
import * as pkijs from 'pkijs'
import { toArrayBuffer } from '../src/main/pdf/cms.ts'
import './helpers.ts' // nastaví pkijs
import { binary, lastGap, join } from './pdfs.ts'

export const SHA1 = '1.3.14.3.2.26'
export const SHA256 = '2.16.840.1.101.3.4.2.1'
const RSA = { sha1: '1.2.840.113549.1.1.5', sha256: '1.2.840.113549.1.1.11' }
const DATA = '1.2.840.113549.1.7.1'
export const digest = (name: string, data: Uint8Array) => createHash(name).update(data).digest()

const der = (item: asn1js.BaseBlock) => Buffer.from(item.toBER())
function tlv(tag: number, ...content: Uint8Array[]): Buffer {
  const body = Buffer.concat(content)
  const length = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255]
  return Buffer.concat([Uint8Array.from([tag, ...length]), body])
}
const oid = (value: string) => der(new asn1js.ObjectIdentifier({ value }))
const attribute = (type: string, value: Uint8Array) => tlv(0x30, oid(type), tlv(0x31, value))
export const contentType = (value = DATA) => attribute('1.2.840.113549.1.9.3', oid(value))
export const messageDigest = (value: Uint8Array) => attribute('1.2.840.113549.1.9.4', tlv(4, value))

export interface Identity { certificate: pkijs.Certificate; cert: Uint8Array; key: KeyObject }

/** Certifikát s klíčem RSA, který jde použít s libovolným otiskem. `usage` jsou účely certifikátu. */
export async function rsaIdentity(name: string, { bits = 2048, usage = [] as string[], from = Date.now() - 864e5, to = Date.now() + 864e7 } = {}): Promise<Identity> {
  const keys = await webcrypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: bits, publicExponent: Uint8Array.of(1, 0, 1) }, true, ['sign', 'verify'])
  const certificate = new pkijs.Certificate({ version: 2, serialNumber: new asn1js.Integer({ value: 5 }) })
  for (const rdn of [certificate.subject, certificate.issuer]) rdn.typesAndValues.push(new pkijs.AttributeTypeAndValue({ type: '2.5.4.3', value: new asn1js.Utf8String({ value: name }) }))
  certificate.notBefore.value = new Date(from)
  certificate.notAfter.value = new Date(to)
  if (usage.length) certificate.extensions = [new pkijs.Extension({ extnID: '2.5.29.37', critical: true, extnValue: new pkijs.ExtKeyUsage({ keyPurposes: usage }).toSchema().toBER() })]
  await certificate.subjectPublicKeyInfo.importKey(keys.publicKey as never)
  await certificate.sign(keys.privateKey as never, 'SHA-256')
  const key = createPrivateKey({ key: Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)), format: 'der', type: 'pkcs8' })
  return { certificate, cert: new Uint8Array(certificate.toSchema(true).toBER()), key }
}

/** Obálka s podepsanými atributy `attributes`, bez nich kryje podpis přímo `data`. `content` je obsah vložený dovnitř. */
export function envelope({ certificate, cert, key }: Identity, hash: 'sha1' | 'sha256', { attributes, data = new Uint8Array(), content }: { attributes?: Uint8Array[]; data?: Uint8Array; content?: Uint8Array }): Uint8Array {
  const algorithm = tlv(0x30, oid(hash === 'sha1' ? SHA1 : SHA256), Buffer.from([5, 0]))
  const signature = sign(hash, attributes ? tlv(0x31, ...attributes) : data, key)
  const signer = tlv(0x30, der(certificate.issuer.toSchema()), der(certificate.serialNumber))
  const one = Buffer.from([2, 1, 1])
  return tlv(0x30, oid('1.2.840.113549.1.7.2'), tlv(0xa0, tlv(0x30, one, tlv(0x31, algorithm),
    tlv(0x30, oid(DATA), ...(content ? [tlv(0xa0, tlv(4, content))] : [])), tlv(0xa0, cert),
    tlv(0x31, tlv(0x30, one, signer, algorithm, ...(attributes ? [tlv(0xa0, ...attributes)] : []), tlv(0x30, oid(RSA[hash]), Buffer.from([5, 0])), tlv(4, signature))))))
}

/** Přepíše obálku posledního podpisu v dokumentu; je v nepodepsané mezeře, takže ji změnit může kdokoli. */
export function editEnvelope(pdf: Uint8Array, edit: (sd: pkijs.SignedData) => void): Uint8Array {
  const [start, end] = lastGap(pdf)
  const old = Buffer.from(binary(pdf.subarray(start + 1, end - 1)), 'hex')
  const sd = new pkijs.SignedData({ schema: pkijs.ContentInfo.fromBER(toArrayBuffer(old)).content })
  edit(sd)
  const hex = Buffer.from(new pkijs.ContentInfo({ contentType: '1.2.840.113549.1.7.2', content: sd.toSchema(true) }).toSchema().toBER()).toString('hex')
  return join(pdf.subarray(0, start + 1), hex.padEnd(end - start - 2, '0'), pdf.subarray(end - 1))
}

/** Přidá k poslednímu podpisu časové razítko, které vydal `tsa`. */
export async function addTimestamp(pdf: Uint8Array, tsa: Identity, time: Date): Promise<Uint8Array> {
  let signature = new Uint8Array()
  editEnvelope(pdf, (sd) => { signature = new Uint8Array(sd.signerInfos[0].signature.getValue()) })
  const info = new pkijs.TSTInfo({
    version: 1, policy: '1.2.3', serialNumber: new asn1js.Integer({ value: 1 }), genTime: time,
    messageImprint: new pkijs.MessageImprint({ hashAlgorithm: new pkijs.AlgorithmIdentifier({ algorithmId: SHA256 }), hashedMessage: new asn1js.OctetString({ valueHex: toArrayBuffer(digest('sha256', signature)) }) }),
  })
  const token = new pkijs.SignedData({
    version: 3, certificates: [tsa.certificate],
    encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: '1.2.840.113549.1.9.16.1.4', eContent: new asn1js.OctetString({ valueHex: info.toSchema().toBER() }) }),
    signerInfos: [new pkijs.SignerInfo({ version: 1, sid: new pkijs.IssuerAndSerialNumber({ issuer: tsa.certificate.issuer, serialNumber: tsa.certificate.serialNumber }) })],
  })
  const key = await webcrypto.subtle.importKey('pkcs8', tsa.key.export({ type: 'pkcs8', format: 'der' }), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  await token.sign(key as never, 0, 'SHA-256')
  const content = new pkijs.ContentInfo({ contentType: '1.2.840.113549.1.7.2', content: token.toSchema(true) }).toSchema()
  return editEnvelope(pdf, (sd) => {
    sd.signerInfos[0].unsignedAttrs = new pkijs.SignedAndUnsignedAttributes({ type: 1, attributes: [new pkijs.Attribute({ type: '1.2.840.113549.1.9.16.2.14', values: [content] })] })
  })
}
