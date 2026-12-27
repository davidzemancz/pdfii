// Podpisová obálka CMS podle PAdES B-B (ETSI EN 319 142-1).
import { createHash, X509Certificate } from 'node:crypto'
import * as asn1js from 'asn1js'
import * as pkijs from 'pkijs'
import { UserError } from '../errors.ts'

const concat = (parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts))

function der(tag: number, ...content: Uint8Array[]): Uint8Array {
  const body = concat(content)
  const len: number[] = []
  if (body.length < 0x80) len.push(body.length)
  else {
    for (let n = body.length; n > 0; n = Math.floor(n / 256)) len.unshift(n % 256)
    len.unshift(0x80 | len.length)
  }
  return concat([Uint8Array.from([tag, ...len]), body])
}
const oid = (value: string) => new Uint8Array(new asn1js.ObjectIdentifier({ value }).toBER())
const seq = (...c: Uint8Array[]) => der(0x30, ...c)
const octets = (b: Uint8Array) => der(0x04, b)
const NULL = Uint8Array.from([0x05, 0x00])
const int = (n: number) => der(0x02, Uint8Array.from([n]))
export const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest())

export const toArrayBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

export function parseCert(raw: Uint8Array): pkijs.Certificate {
  return pkijs.Certificate.fromBER(toArrayBuffer(raw))
}

/** Klíč smí podepisovat dokumenty: digitalSignature nebo nonRepudiation, případně bez omezení. */
export function allowsSigning(cert: pkijs.Certificate): boolean {
  const usage = cert.extensions?.find((e) => e.extnID === '2.5.29.15')?.parsedValue
  return !usage || (new Uint8Array(usage.valueBlock.valueHexView)[0] & 0xc0) !== 0
}

export type Sign = (data: Uint8Array) => Promise<Uint8Array>

/** `digest` je SHA-256 podepisovaných bajtů, `sign` podepíše data (SHA-256 + RSA PKCS#1 nebo ECDSA v DER). */
export async function buildCms(digest: Uint8Array, cert: Uint8Array, chain: Uint8Array[], sign: Sign): Promise<Uint8Array> {
  const parsed = parseCert(cert)
  const keyType = new X509Certificate(cert).publicKey.asymmetricKeyType
  const signatureAlgorithm =
    keyType === 'rsa' ? seq(oid('1.2.840.113549.1.1.11'), NULL)
    : keyType === 'ec' ? seq(oid('1.2.840.10045.4.3.2'))
    : undefined
  if (!signatureAlgorithm) throw new UserError(`Certifikát má typ klíče, který aplikace nepodporuje (${keyType}). Vyberte jiný certifikát.`)

  const sha256Alg = seq(oid('2.16.840.1.101.3.4.2.1'))
  const attr = (type: string, value: Uint8Array) => seq(oid(type), der(0x31, value))
  const attributes = concat([
    attr('1.2.840.113549.1.9.3', oid('1.2.840.113549.1.7.1')), // contentType = data
    attr('1.2.840.113549.1.9.4', octets(digest)), // messageDigest
    attr('1.2.840.113549.1.9.16.2.47', seq(seq(seq(octets(sha256(cert)))))), // signingCertificateV2
  ].sort(Buffer.compare)) // DER vyžaduje seřazený SET

  const signature = await sign(der(0x31, attributes))
  const issuerAndSerial = seq(
    new Uint8Array(parsed.issuer.toSchema().toBER()),
    new Uint8Array(parsed.serialNumber.toBER()),
  )
  const certs = [cert, ...chain.filter((c) => Buffer.compare(c, cert) !== 0)]
  const signedData = seq(
    int(1),
    der(0x31, sha256Alg),
    seq(oid('1.2.840.113549.1.7.1')),
    der(0xa0, ...certs),
    der(0x31, seq(int(1), issuerAndSerial, sha256Alg, der(0xa0, attributes), signatureAlgorithm, octets(signature))),
  )
  return seq(oid('1.2.840.113549.1.7.2'), der(0xa0, signedData))
}
