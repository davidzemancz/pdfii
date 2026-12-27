// Čtení a podepisování dokumentů; společné pro okno aplikace a příkazovou řádku.
import { readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { CertInfo, Placement, Report } from '../shared.ts'
import type { CertStore, StoredCert } from './certstore/index.ts'
import { UserError } from './errors.ts'
import type { LogoStore } from './logo.ts'
import { allowsSigning, parseCert } from './pdf/cms.ts'
import { readName } from './pdf/names.ts'
import { signPdf } from './pdf/sign.ts'
import { inspectPdf, type Inspection } from './pdf/verify.ts'
import { saveFile } from './save.ts'

/** Soubor na disku a jeho obsah v okamžiku otevření. */
export interface PdfFile { path: string; bytes: Uint8Array }
/** Kam uložit podepsaný dokument. */
export interface Target { path: string; replace: boolean }
/** Certifikát z úložiště a jeho popis pro uživatele. */
export interface ListedCert extends StoredCert { info: CertInfo }
export type Signing = ReturnType<typeof createSigning>

export async function readPdf(path: string): Promise<PdfFile> {
  const bytes = new Uint8Array(await readFile(path))
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw new UserError(`Soubor ${basename(path)} není PDF.`)
  return { path, bytes }
}

/** Název podepsané kopie. */
export const copyName = (path: string) => `${basename(path, extname(path))}-podepsano.pdf`

function describeCert({ id, cert: raw }: StoredCert): CertInfo {
  const cert = parseCert(raw)
  const now = new Date()
  return {
    id, ...readName(cert.subject), issuer: readName(cert.issuer).name,
    notAfter: cert.notAfter.value.toISOString(),
    usable: now >= cert.notBefore.value && now <= cert.notAfter.value,
  }
}

export function createSigning(assets: string, store: CertStore, logos: Pick<LogoStore, 'read'>) {
  /** Doplní k podpisům důvěru v jejich certifikáty. */
  async function withTrust({ signatures, allowed }: Inspection): Promise<Report> {
    const requests = signatures.flatMap((s) => [s.certs, s.timestampCerts ?? []].map((certs) => ({ certs, time: s.time })))
    const trust = await store.checkTrust(requests).catch(() => [])
    return { allowed, signatures: signatures.map(({ certs, timestampCerts, ...s }, i) => ({ ...s, trusted: trust[2 * i], timestampTrusted: trust[2 * i + 1] })) }
  }

  return {
    /** Certifikáty, kterými jde podepisovat. První jsou platné, z nich ty s nejdelší platností. */
    async listCerts(): Promise<ListedCert[]> {
      return (await store.list()).filter((c) => allowsSigning(parseCert(c.cert))).map((c) => ({ ...c, info: describeCert(c) }))
        .sort(({ info: a }, { info: b }) => Number(b.usable) - Number(a.usable) || b.notAfter.localeCompare(a.notAfter))
    },
    /** Přečte podpisy v dokumentu a posoudí jejich důvěryhodnost. */
    inspect: async (bytes: Uint8Array): Promise<Report> => withTrust(await inspectPdf(bytes)),
    /** Podepíše dokument, hotový podpis zkontroluje a teprve potom uloží. Existující soubor přepíše, jen když s tím uživatel souhlasil (`replace`). */
    async sign(document: PdfFile, chosen: StoredCert, place: Placement | undefined, target: Target): Promise<PdfFile & { report: Report }> {
      if (!describeCert(chosen).usable) throw new UserError('Certifikát právě neplatí. Vyberte jiný.')
      const bytes = await signPdf(document.bytes, {
        cert: chosen.cert, chain: chosen.chain, place,
        font: new Uint8Array(await readFile(join(assets, 'NotoSans-Regular.ttf'))),
        logo: place && await logos.read(),
        sign: (data) => store.sign(chosen, data),
      })
      const inspection = await inspectPdf(bytes)
      const mine = inspection.signatures.at(-1)
      if (mine?.integrity !== 'ok' || !mine.coversWholeFile) throw new UserError('Kontrola hotového podpisu selhala, dokument nebyl uložen.')
      await saveFile(target.path, bytes, document, target.replace)
      return { path: target.path, bytes, report: await withTrust(inspection) }
    },
  }
}
