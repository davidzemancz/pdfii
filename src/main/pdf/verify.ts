import { constants, createHash, verify as verifySignature, X509Certificate } from 'node:crypto'
import * as asn1js from 'asn1js'
import { PDFArray, PDFDict, PDFName, PDFNumber, type PDFPage } from 'pdf-lib'
import * as pkijs from 'pkijs'
import { toArrayBuffer } from './cms.ts'
import { listFields, readPermission, text } from './fields.ts'
import { loadPdf } from './incremental.ts'
import { readName, type Subject } from './names.ts'

export interface SignatureInfo {
  field: string
  kind: 'signature' | 'timestamp'
  signer?: Subject
  issuer?: Subject
  /** ISO čas; `timeSource` říká, komu je třeba věřit. */
  time?: string
  timeSource?: 'signer' | 'timestamp'
  integrity: 'ok' | 'broken' | 'unsupported'
  problem?: string
  /** Podpis pokrývá celý soubor, nic za něj nebylo připojeno. */
  coversWholeFile: boolean
  /** Délka podepsané verze souboru. */
  revisionLength?: number
  certValidAtTime?: boolean
  page?: number
  /** Certifikáty v base64, první je podepisující. */
  certs: string[]
  /** Certifikáty autority časového razítka, pokud z něj pochází `time`. */
  timestampCerts?: string[]
}

export interface Inspection { signatures: SignatureInfo[]; permission?: number }

const HASHES: Record<string, string> = {
  '1.3.14.3.2.26': 'sha1',
  '2.16.840.1.101.3.4.2.1': 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
}
const SIGNATURE_HASHES: Record<string, string> = {
  '1.2.840.113549.1.1.5': 'sha1', '1.2.840.113549.1.1.11': 'sha256', '1.2.840.113549.1.1.12': 'sha384', '1.2.840.113549.1.1.13': 'sha512',
  '1.2.840.10045.4.1': 'sha1', '1.2.840.10045.4.3.2': 'sha256', '1.2.840.10045.4.3.3': 'sha384', '1.2.840.10045.4.3.4': 'sha512',
}
const RSA_PSS = '1.2.840.113549.1.1.10'

class Unsupported extends Error {}

function hashName(oid: string): string {
  const h = HASHES[oid]
  if (!h) throw new Unsupported(`Neznámý algoritmus otisku ${oid}.`)
  return h
}
const hash = (name: string, data: Uint8Array) => createHash(name).update(data).digest()
const bytesOf = (o: asn1js.OctetString) => Buffer.from(o.getValue())

interface Cms { ok: boolean; content?: Buffer; digest?: Buffer; digestHash: string; signature: Buffer; signer: pkijs.SignerInfo; cert: pkijs.Certificate; certs: Buffer[] }

function attribute(attrs: pkijs.SignedAndUnsignedAttributes | undefined, type: string): any {
  return attrs?.attributes.find((a) => a.type === type)?.values[0]
}

/** Ověří podpis nad atributy obálky. Shodu otisku s dokumentem kontroluje volající. */
function openCms(data: Uint8Array, detached?: Uint8Array): Cms {
  const sd = new pkijs.SignedData({ schema: pkijs.ContentInfo.fromBER(toArrayBuffer(data)).content })
  const signer = sd.signerInfos[0]
  if (!signer) throw new Unsupported('Podpis neobsahuje podepisujícího.')
  const certs = (sd.certificates ?? []).filter((c) => c instanceof pkijs.Certificate)
  const cert = certs.find((c) => {
    if (signer.sid instanceof pkijs.IssuerAndSerialNumber) {
      return c.issuer.isEqual(signer.sid.issuer) && c.serialNumber.isEqual(signer.sid.serialNumber)
    }
    const ski = c.extensions?.find((e) => e.extnID === '2.5.29.14')?.parsedValue
    const wanted = signer.sid?.valueBlock?.valueHexView ?? signer.sid?.valueBlock?.value?.[0]?.valueBlock?.valueHexView
    return ski && wanted && Buffer.compare(bytesOf(ski), Buffer.from(wanted)) === 0
  })
  if (!cert) throw new Unsupported('Podpis neobsahuje certifikát podepisujícího.')

  const digestHash = hashName(signer.digestAlgorithm.algorithmId)
  const content = sd.encapContentInfo.eContent ? bytesOf(sd.encapContentInfo.eContent) : undefined
  const digestAttr = attribute(signer.signedAttrs, '1.2.840.113549.1.9.4')
  const digest = digestAttr ? bytesOf(digestAttr) : undefined
  const signed = signer.signedAttrs ? Buffer.from(signer.signedAttrs.encodedValue) : content ?? detached
  if (!signed) throw new Unsupported('Podpis neobsahuje podepsaná data.')

  const signature = bytesOf(signer.signature)
  const der = Buffer.from(cert.toSchema().toBER())
  const key = new X509Certificate(der).publicKey
  const alg = signer.signatureAlgorithm.algorithmId
  let ok: boolean
  if (alg === RSA_PSS) {
    const p = new pkijs.RSASSAPSSParams({ schema: signer.signatureAlgorithm.algorithmParams })
    ok = verifySignature(hashName(p.hashAlgorithm.algorithmId), signed, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: p.saltLength }, signature)
  } else {
    ok = verifySignature(SIGNATURE_HASHES[alg] ?? digestHash, signed, key, signature)
  }
  // Obsah uvnitř obálky musí odpovídat podepsanému otisku.
  if (content && digest) ok &&= hash(digestHash, content).equals(digest)
  return { ok, content, digest, digestHash, signature, signer, cert, certs: [der, ...certs.filter((c) => c !== cert).map((c) => Buffer.from(c.toSchema().toBER()))] }
}

/** Ověří token RFC 3161 a vrátí jeho čas, pokud patří k `data`. */
function openTimestamp(token: Uint8Array, data: Uint8Array): { ok: boolean; time: Date; cms: Cms } {
  const cms = openCms(token)
  if (!cms.content) throw new Unsupported('Časové razítko nemá obsah.')
  const tst = pkijs.TSTInfo.fromBER(toArrayBuffer(cms.content))
  const imprint = tst.messageImprint
  const matches = hash(hashName(imprint.hashAlgorithm.algorithmId), data).equals(bytesOf(imprint.hashedMessage))
  // Razítko smí vydat jen certifikát určený k razítkování.
  const usage = cms.cert.extensions?.find((e) => e.extnID === '2.5.29.37')?.parsedValue as pkijs.ExtKeyUsage | undefined
  const isTsa = usage?.keyPurposes.includes('1.3.6.1.5.5.7.3.8') ?? false
  return { ok: cms.ok && matches && isTsa, time: tst.genTime, cms }
}

function useTimestamp(info: SignatureInfo, ts: { time: Date; cms: Cms }) {
  info.time = ts.time.toISOString()
  info.timeSource = 'timestamp'
  info.timestampCerts = ts.cms.certs.map((c) => c.toString('base64'))
}

export function parsePdfDate(s: string | undefined): Date | undefined {
  const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:(Z)|([+-])(\d\d)'?(\d\d)?)?/.exec(s ?? '')
  if (!m) return undefined
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', , sign, oh, om = '00'] = m
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}${sign ? `${sign}${oh}:${om}` : 'Z'}`)
  return Number.isNaN(date.getTime()) ? undefined : date
}

export async function inspectPdf(bytes: Uint8Array): Promise<Inspection> {
  const doc = await loadPdf(bytes)
  let pages: PDFPage[] = []
  try { pages = doc.getPages() } catch { /* poškozený strom stránek nebrání kontrole podpisů */ }
  const signatures: SignatureInfo[] = []
  for (const field of listFields(doc)) {
    if (field.type !== 'Sig' || !field.value) continue
    const info = inspectSignature(bytes, field.value, field.name)
    const page = pages.findIndex((p) => {
      const annots = p.node.lookup(PDFName.of('Annots'))
      return annots instanceof PDFArray && annots.asArray().some((a) => a === field.ref || a === field.dict)
    })
    if (page >= 0) info.page = page
    signatures.push(info)
  }
  signatures.sort((a, b) => (a.revisionLength ?? 0) - (b.revisionLength ?? 0))
  return { signatures, permission: readPermission(doc) }
}

function inspectSignature(file: Uint8Array, value: PDFDict, field: string): SignatureInfo {
  const info: SignatureInfo = { field, kind: 'signature', integrity: 'unsupported', coversWholeFile: false, certs: [] }
  const claimed = parsePdfDate(text(value, 'M'))
  if (claimed) Object.assign(info, { time: claimed.toISOString(), timeSource: 'signer' })
  const claimedName = text(value, 'Name')
  if (claimedName) info.signer = { name: claimedName }

  const fail = (integrity: 'broken' | 'unsupported', problem: string) => Object.assign(info, { integrity, problem })
  try {
    const array = value.lookup(PDFName.of('ByteRange'))
    const r = array instanceof PDFArray ? array.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : []
    const [start, a, b, c] = r
    if (r.length !== 4 || start !== 0 || !r.every((n) => Number.isInteger(n) && n >= 0) || b <= a || b + c > file.length) {
      return fail('broken', 'Neplatný rozsah podepsaných dat.')
    }
    // Nepodepsaná mezera smí obsahovat jen samotný podpis, jinak by v ní šlo něco schovat.
    const gap = Buffer.from(file.subarray(a, b)).toString('latin1')
    if (!/^<[0-9a-fA-F\s]*>$/.test(gap)) return fail('broken', 'V nepodepsané části souboru jsou cizí data.')
    info.revisionLength = b + c
    info.coversWholeFile = b + c === file.length
    const data = Buffer.concat([file.subarray(0, a), file.subarray(b, b + c)])
    const contents = Buffer.from(gap.replace(/[<>\s]/g, ''), 'hex')
    const subFilter = String(value.lookup(PDFName.of('SubFilter')))

    let cms: Cms
    let ok: boolean
    if (subFilter === '/ETSI.RFC3161') {
      const ts = openTimestamp(contents, data)
      cms = ts.cms
      ok = ts.ok
      info.kind = 'timestamp'
      if (ok) useTimestamp(info, ts)
    } else if (subFilter === '/ETSI.CAdES.detached' || subFilter === '/adbe.pkcs7.detached') {
      cms = openCms(contents, data)
      // Bez podepsaných atributů kryje podpis přímo data; vložený obsah by kryl něco jiného.
      ok = cms.ok && !cms.content && (cms.digest ? cms.digest.equals(hash(cms.digestHash, data)) : !cms.signer.signedAttrs)
    } else if (subFilter === '/adbe.pkcs7.sha1') {
      cms = openCms(contents)
      ok = cms.ok && !!cms.content?.equals(hash('sha1', data))
    } else return fail('unsupported', `Formát podpisu ${subFilter.slice(1)} tento nástroj neumí ověřit.`)

    info.signer = readName(cms.cert.subject)
    info.issuer = readName(cms.cert.issuer)
    info.certs = cms.certs.map((x) => x.toString('base64'))
    info.integrity = ok ? 'ok' : 'broken'
    if (!ok) info.problem = 'Obsah nebo podpis byl po podepsání změněn.'

    if (info.kind === 'signature') {
      const signingTime = attribute(cms.signer.signedAttrs, '1.2.840.113549.1.9.5')
      if (!info.time && signingTime?.toDate) Object.assign(info, { time: signingTime.toDate().toISOString(), timeSource: 'signer' })
      const token = attribute(cms.signer.unsignedAttrs, '1.2.840.113549.1.9.16.2.14')
      if (token) {
        try {
          const ts = openTimestamp(new Uint8Array(token.toBER()), cms.signature)
          if (ts.ok) useTimestamp(info, ts)
          else info.problem ??= 'Přiložené časové razítko nesedí, čas je jen údaj podepisujícího.'
        } catch { info.problem ??= 'Přiložené časové razítko se nepodařilo ověřit.' }
      }
    }
    if (info.time) {
      const t = new Date(info.time)
      info.certValidAtTime = t >= cms.cert.notBefore.value && t <= cms.cert.notAfter.value
    }
    return info
  } catch (e) {
    return fail('unsupported', e instanceof Unsupported ? e.message : 'Podpis se nepodařilo přečíst.')
  }
}
