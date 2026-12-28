import { constants, createHash, verify as verifySignature, X509Certificate } from 'node:crypto'
import * as asn1js from 'asn1js'
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, type PDFContext, type PDFObject } from 'pdf-lib'
import * as pkijs from 'pkijs'
import { describeError, UserError } from '../errors.ts'
import { changesAfter, type LaterChanges } from './changes.ts'
import { allowsSigning, parseCert, toArrayBuffer } from './cms.ts'
import { listFields, locksDocument, readAllowed, text, type AllowedSignature, type Field } from './fields.ts'
import { loadPdf } from './incremental.ts'
import { readName, type Subject } from './names.ts'
import { pageTree } from './pages.ts'
import { Xref } from './xref.ts'

export interface SignatureInfo {
  field: string
  kind: 'signature' | 'timestamp'
  /** Bez `issuer` je to jen jméno, které si do souboru mohl napsat kdokoli. */
  signer?: Subject
  issuer?: Subject
  /** ISO čas; `timeSource` říká, komu je třeba věřit. Jestli je důvěryhodný i vydavatel razítka, se tu ještě neví. */
  time?: string
  timeSource?: 'signer' | 'timestamp'
  /** Čas, který uvedl podepisující; platí, když se časové razítko neosvědčí. */
  claimedTime?: string
  integrity: 'ok' | 'broken' | 'unsupported'
  /** Proč podpis neplatí nebo nejde ověřit. U neporušeného podpisu upozornění na to, co je na něm nezvyklé. */
  problem?: string
  /** Podpis pokrývá celý soubor, nic za něj nebylo připojeno. */
  coversWholeFile: boolean
  /** Co se v dokumentu změnilo potom, jen u neporušeného podpisu, který nepokrývá celý soubor. */
  laterChanges?: LaterChanges
  /** Podpis zakázal další změny, a přesto nějaké přibyly. */
  lockBroken?: boolean
  /** Délka podepsané verze souboru. */
  revisionLength?: number
  certValidAtTime?: boolean
  /** Certifikát mezitím vypršel. */
  certExpired?: boolean
  /** Strana, na které je podpis vidět. */
  page?: number
  /** První je certifikát podepisujícího. */
  certs: Uint8Array[]
  /** Certifikáty autority časového razítka, pokud z něj pochází `time`. */
  timestampCerts?: Uint8Array[]
}

export interface Inspection { signatures: SignatureInfo[]; allowed: AllowedSignature }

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
/** Účely, ke kterým se certifikát dokládá jinde než u dokumentů: servery, klienti, programy, časová razítka a OCSP. */
const OTHER_PURPOSES = [1, 2, 3, 8, 9].map((n) => `1.3.6.1.5.5.7.3.${n}`)

function hashName(oid: string): string {
  const h = HASHES[oid]
  if (!h) throw new UserError(`Používá algoritmus, který aplikace nezná (${oid}).`)
  return h
}
const hash = (name: string, data: Uint8Array) => createHash(name).update(data).digest()
const bytesOf = (o: asn1js.OctetString) => Buffer.from(o.getValue())

interface Cms {
  ok: boolean
  /** Proč `ok` není, když to jde říct přesněji. */
  problem?: string
  content?: Buffer; digest?: Buffer; digestHash: string
  signature: Buffer; signer: pkijs.SignerInfo; cert: pkijs.Certificate; certs: Buffer[]
  /** Podepsané údaje určují certifikát podepisujícího. */
  boundToCert: boolean
  /** Používá SHA-1 nebo krátký klíč RSA, které už jde s dost velkým úsilím obejít. */
  weak: boolean
}

function attribute(attrs: pkijs.SignedAndUnsignedAttributes | undefined, type: string): any {
  return attrs?.attributes.find((a) => a.type === type)?.values[0]
}

/**
 * Porovná certifikát s otiskem v podepsaných atributech (signingCertificate). Obálka sama podepsaná není, takže jinak by v ní
 * šlo certifikát vyměnit za jiný se stejným klíčem. Když otisk chybí, nevrátí nic.
 */
function matchesCert(attrs: pkijs.SignedAndUnsignedAttributes | undefined, der: Buffer): boolean | undefined {
  const [v1, v2] = ['1.2.840.113549.1.9.16.2.12', '1.2.840.113549.1.9.16.2.47'].map((type) => attribute(attrs, type))
  if (!v1 && !v2) return undefined
  const first: asn1js.AsnType[] = (v2 ?? v1).valueBlock.value[0]?.valueBlock.value[0]?.valueBlock.value ?? []
  const digest = first.find((v) => v instanceof asn1js.OctetString)
  const algorithm = v2 && first[0] instanceof asn1js.Sequence ? String((first[0].valueBlock.value[0] as asn1js.ObjectIdentifier).valueBlock) : undefined
  return !!digest && hash(algorithm ? hashName(algorithm) : v2 ? 'sha256' : 'sha1', der).equals(bytesOf(digest))
}

/**
 * Ověří podpis nad atributy obálky. Shodu otisku s dokumentem kontroluje volající. Jen když obálka podepsané atributy nemá,
 * kryje podpis přímo obsah: ten uvnitř, nebo `detached`.
 */
function openCms(data: Uint8Array, detached?: Uint8Array): Cms {
  const { content: schema } = pkijs.ContentInfo.fromBER(toArrayBuffer(data))
  const sd = new pkijs.SignedData({ schema })
  const signer = sd.signerInfos[0]
  if (!signer) throw new UserError('Chybí v něm údaje o podepisujícím.')
  const certs = (sd.certificates ?? []).filter((c) => c instanceof pkijs.Certificate)
  const cert = certs.find((c) => {
    if (signer.sid instanceof pkijs.IssuerAndSerialNumber) {
      return c.issuer.isEqual(signer.sid.issuer) && c.serialNumber.isEqual(signer.sid.serialNumber)
    }
    const ski = c.extensions?.find((e) => e.extnID === '2.5.29.14')?.parsedValue
    const wanted = signer.sid?.valueBlock?.valueHexView ?? signer.sid?.valueBlock?.value?.[0]?.valueBlock?.valueHexView
    return ski && wanted && Buffer.compare(bytesOf(ski), Buffer.from(wanted)) === 0
  })
  if (!cert) throw new UserError('Chybí v něm certifikát podepisujícího.')

  const digestHash = hashName(signer.digestAlgorithm.algorithmId)
  const content = sd.encapContentInfo.eContent ? bytesOf(sd.encapContentInfo.eContent) : undefined
  const digestAttr = attribute(signer.signedAttrs, '1.2.840.113549.1.9.4')
  const digest = digestAttr ? bytesOf(digestAttr) : undefined
  if (signer.signedAttrs && !digest) throw new UserError('Chybí v něm otisk dokumentu.')
  if (signer.signedAttrs && String(attribute(signer.signedAttrs, '1.2.840.113549.1.9.3')?.valueBlock) !== sd.encapContentInfo.eContentType) throw new UserError('Neodpovídá druhu podepsaných dat.')
  const signed = signer.signedAttrs ? Buffer.from(signer.signedAttrs.encodedValue) : content ?? detached
  if (!signed) throw new UserError('Chybí v něm podepsaná data.')

  const signature = bytesOf(signer.signature)
  // Certifikáty tak, jak v obálce opravdu jsou; po novém sestavení by jejich otisk nemusel souhlasit.
  const raw = (schema.valueBlock.value as asn1js.AsnType[]).find((v) => v.idBlock.tagClass === 3 && v.idBlock.tagNumber === 0) as asn1js.Constructed | undefined
  const originals = (raw?.valueBlock.value ?? []).map((v) => Buffer.from(v.valueBeforeDecodeView))
  const encode = (c: pkijs.Certificate) => originals[sd.certificates!.indexOf(c)] ?? Buffer.from(c.toSchema().toBER())
  const der = encode(cert)
  const key = new X509Certificate(der).publicKey
  const alg = signer.signatureAlgorithm.algorithmId
  let signatureHash = SIGNATURE_HASHES[alg] ?? digestHash
  let ok: boolean
  if (alg === RSA_PSS) {
    const p = new pkijs.RSASSAPSSParams({ schema: signer.signatureAlgorithm.algorithmParams })
    signatureHash = hashName(p.hashAlgorithm.algorithmId)
    ok = verifySignature(signatureHash, signed, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: p.saltLength }, signature)
  } else {
    ok = verifySignature(signatureHash, signed, key, signature)
  }
  // Obsah uvnitř obálky musí odpovídat podepsanému otisku.
  if (content && digest) ok &&= hash(digestHash, content).equals(digest)
  const bound = matchesCert(signer.signedAttrs, der)
  return {
    ok: ok && bound !== false, problem: bound === false ? 'Přiložený certifikát není ten, kterým se podepisovalo.' : undefined,
    content, digest, digestHash, signature, signer, cert, certs: [der, ...certs.filter((c) => c !== cert).map(encode)],
    boundToCert: !!bound, weak: [digestHash, signatureHash].includes('sha1') || (key.asymmetricKeyDetails?.modulusLength ?? Infinity) < 2048,
  }
}

/** Ověří token RFC 3161 a vrátí jeho čas, pokud patří k `data`. */
function openTimestamp(token: Uint8Array, data: Uint8Array): { ok: boolean; time: Date; cms: Cms } {
  const cms = openCms(token)
  if (!cms.content) throw new UserError('Časové razítko je prázdné.')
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
  info.timestampCerts = ts.cms.certs
}

export function parsePdfDate(s: string | undefined): Date | undefined {
  const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:(Z)|([+-])(\d\d)'?(\d\d)?)?/.exec(s ?? '')
  if (!m) return undefined
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', , sign, oh, om = '00'] = m
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}${sign ? `${sign}${oh}:${om}` : 'Z'}`)
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** Zda certifikát v daném okamžiku platil. */
export function validAt(cert: Uint8Array, time: string): boolean {
  const { notBefore, notAfter } = parseCert(cert)
  const t = new Date(time)
  return t >= notBefore.value && t <= notAfter.value
}

export async function inspectPdf(bytes: Uint8Array): Promise<Inspection> {
  const doc = await loadPdf(bytes)
  let pages: PDFDict[] = []
  try { ({ pages } = pageTree(doc)) } catch { /* poškozený strom stránek nebrání kontrole podpisů */ }
  const signatures: SignatureInfo[] = []
  const file: OpenFile = { bytes, context: doc.context, parsed: new Map() }
  const unreadable = (field: string, problem: string): SignatureInfo => ({ field, kind: 'signature', integrity: 'broken', problem, coversWholeFile: false, certs: [] })
  for (const field of listFields(doc)) {
    if (field.type !== 'Sig') continue
    if (field.damaged) signatures.push(unreadable(field.name, 'V dokumentu z něj zbylo jen prázdné pole.'))
    else if (field.value) {
      const info = inspectSignature(file, field.value, field.name)
      const page = isVisible(field) ? pages.findIndex((p) => {
        const annots = p.lookup(PDFName.of('Annots'))
        return annots instanceof PDFArray && annots.asArray().some((a) => a === field.ref || a === field.dict)
      }) : -1
      if (page >= 0) info.page = page
      signatures.push(info)
    }
  }
  // Po poškozeném podpisu by jinak zbylo hlášení, že dokument nikdo nepodepsal.
  if (!signatures.length && Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes('/ByteRange')) {
    signatures.push(unreadable('', 'V souboru je podpis, který nepatří k žádnému podpisovému poli.'))
  }
  signatures.sort((a, b) => (a.revisionLength ?? 0) - (b.revisionLength ?? 0))
  // Časové razítko a údaje pro pozdější ověření smějí přibýt i do uzamčeného dokumentu.
  signatures.forEach((s, i) => {
    if (s.lockBroken) s.lockBroken = s.laterChanges === 'content' || (s.laterChanges === 'signatures' && signatures.slice(i + 1).some((later) => later.kind === 'signature'))
    if (!s.lockBroken) delete s.lockBroken
  })
  return { signatures, allowed: readAllowed(doc) }
}

interface OpenFile { bytes: Uint8Array; context: PDFContext; parsed: Map<number, PDFObject> }

function isVisible({ dict }: Field): boolean {
  const rect = dict.lookup(PDFName.of('Rect'))
  const [x1, y1, x2, y2] = rect instanceof PDFArray ? rect.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : []
  return x1 !== x2 && y1 !== y2
}

const byteRange = (dict: PDFDict): number[] => {
  const array = dict.lookup(PDFName.of('ByteRange'))
  return array instanceof PDFArray ? array.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : []
}

/**
 * Najde podpis, jehož obálka leží v nepodepsané mezeře `a` až `b`, v posledním zápisu podepsané verze. Otisk totiž neříká,
 * kde mezera původně byla. Kdo ji přesune, posune i část dokumentu a prohlížeč pak může ukázat něco, co nikdo nepodepsal.
 * Podpis nalezený tady má svoje skutečné umístění uvedené v podepsaných bajtech, takže přesunutou mezeru prozradí.
 */
function findSigned({ bytes, context, parsed }: OpenFile, range: number[]): PDFDict | undefined {
  const [, a, b, c] = range
  const xref = new Xref(bytes.subarray(0, b + c), context, parsed)
  let found: { num: number; offset: number } | undefined
  for (const [num, entry] of xref.sections[0].entries) {
    if (entry !== 'free' && 'offset' in entry && entry.offset < a && entry.offset > (found?.offset ?? -1)) found = { num, offset: entry.offset }
  }
  const object = found && xref.object(found.num)
  const own = object instanceof PDFDict ? object.get(PDFName.of('V')) : undefined
  const dict = own instanceof PDFDict ? own : object // podpis zapsaný přímo v poli
  const before = Buffer.from(bytes.subarray(Math.max(0, a - 40), a)).toString('latin1')
  return dict instanceof PDFDict && String(byteRange(dict)) === String(range)
    && dict.get(PDFName.of('Contents')) instanceof PDFHexString && /\/Contents\s*$/.test(before) ? dict : undefined
}

function inspectSignature(opened: OpenFile, value: PDFDict, field: string): SignatureInfo {
  const { bytes: file } = opened
  const info: SignatureInfo = { field, kind: 'signature', integrity: 'unsupported', coversWholeFile: false, certs: [] }
  const readClaims = (dict: PDFDict) => {
    const claimed = parsePdfDate(text(dict, 'M'))?.toISOString()
    Object.assign(info, { time: claimed, timeSource: claimed && 'signer', claimedTime: claimed })
  }
  readClaims(value)
  const claimedName = text(value, 'Name')
  if (claimedName) info.signer = { name: claimedName }

  const fail = (integrity: 'broken' | 'unsupported', problem: string) => Object.assign(info, { integrity, problem })
  const warn = (problem: string) => { info.problem = [info.problem, problem].filter(Boolean).join(' ') }
  try {
    const r = byteRange(value)
    const [start, a, b, c] = r
    if (r.length !== 4 || start !== 0 || !r.every((n) => Number.isInteger(n) && n >= 0) || b <= a || b + c > file.length) {
      return fail('broken', 'Nejde určit, kterou část dokumentu chrání.')
    }
    // Nepodepsaná mezera smí obsahovat jen samotný podpis, jinak by v ní šlo něco schovat.
    const gap = Buffer.from(file.subarray(a, b)).toString('latin1')
    if (!/^<[0-9a-fA-F\s]*>$/.test(gap)) return fail('broken', 'V nepodepsané části dokumentu jsou cizí data.')
    info.revisionLength = b + c
    info.coversWholeFile = b + c === file.length
    const data = Buffer.concat([file.subarray(0, a), file.subarray(b, b + c)])
    const contents = Buffer.from(gap.replace(/[<>\s]/g, ''), 'hex')
    let signed: PDFDict | undefined
    try { signed = findSigned(opened, r) } catch (e) { console.error('Umístění podpisu:', e) }
    if (signed) readClaims(signed) // údaje ve `value` mohl někdo přepsat na konci souboru
    const subFilter = String((signed ?? value).lookup(PDFName.of('SubFilter')) ?? '')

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
    } else return fail('unsupported', `Aplikace nepodporuje jeho formát (${subFilter.slice(1) || 'neuvedený'}).`)

    info.signer = readName(cms.cert.subject)
    info.issuer = readName(cms.cert.issuer)
    info.certs = cms.certs
    if (!ok) return fail('broken', cms.problem ?? 'Obsah nebo podpis byl po podepsání změněn.')
    if (!signed) return fail('unsupported', 'Je v dokumentu uložený nezvyklým způsobem, takže nejde určit, co přesně podepisující viděl.')
    if (subFilter === '/ETSI.CAdES.detached' && !cms.boundToCert) return fail('unsupported', 'Neurčuje certifikát podepisujícího, jak to jeho formát vyžaduje.')
    info.integrity = 'ok'
    if (!info.coversWholeFile) info.laterChanges = changesAfter(file, b + c, opened.context, opened.parsed)
    if (locksDocument(signed)) info.lockBroken = true // zpřesní se, až budou známé i pozdější podpisy
    if (cms.weak || subFilter === '/adbe.pkcs7.sha1') warn('Používá zastaralý algoritmus, takže neporušenost není jistá.')

    if (info.kind === 'signature') {
      const usage = cms.cert.extensions?.find((e) => e.extnID === '2.5.29.37')?.parsedValue as pkijs.ExtKeyUsage | undefined
      if (!allowsSigning(cms.cert) || usage?.keyPurposes.every((p) => OTHER_PURPOSES.includes(p))) warn('Certifikát není určený k podepisování dokumentů.')
      const signingTime = attribute(cms.signer.signedAttrs, '1.2.840.113549.1.9.5')
      if (!info.time && signingTime?.toDate) {
        const time = signingTime.toDate().toISOString()
        Object.assign(info, { time, timeSource: 'signer', claimedTime: time })
      }
      const token = attribute(cms.signer.unsignedAttrs, '1.2.840.113549.1.9.16.2.14')
      if (token) {
        try {
          const ts = openTimestamp(new Uint8Array(token.toBER()), cms.signature)
          if (ts.ok) useTimestamp(info, ts)
          else warn('Přiložené časové razítko k podpisu nepatří, čas je z počítače podepisujícího.')
        } catch { warn('Přiložené časové razítko se nepodařilo ověřit.') }
      }
    }
    if (info.time) info.certValidAtTime = validAt(cms.certs[0], info.time)
    if (cms.cert.notAfter.value < new Date()) info.certExpired = true
    return info
  } catch (e) {
    return fail('unsupported', describeError(e, 'Nepodařilo se ho přečíst.'))
  }
}
