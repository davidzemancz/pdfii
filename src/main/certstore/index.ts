import { spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCMSECDSASignature } from 'pkijs'
import { failWith, UserError } from '../errors.ts'
import { toArrayBuffer } from '../pdf/cms.ts'
import { powershell } from '../powershell.ts'

/** `id` je otisk SHA-1 malými písmeny, `chain` jsou vydavatelé od nejbližšího ke kořenu, bez samotného certifikátu. */
export interface StoredCert { id: string; cert: Uint8Array; chain: Uint8Array[] }
/** Posuzuje se první certifikát, ostatní pomáhají najít cestu ke kořenu. `time` je čas ISO, bez něj platí současnost. */
export interface TrustRequest { certs: Uint8Array[]; time?: string }
/** Podpis zrušil sám uživatel: okno pak nehlásí nic a příkazová řádka skončí s kódem 2. Na skutečné chyby se proto nehodí. */
export class SigningCancelled extends UserError {}
export type CertStore = ReturnType<typeof createCertStore>

const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))
const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64')

/** Rozhraní k systémovému úložišti; `dir` je složka s pomocnými programy, `caDir` s certifikáty autorit, které systém nezná. */
export function createCertStore(dir: string, caDir: string) {
  const authorities = readdirSync(caDir).filter((f) => f.endsWith('.cer')).map((f) => new X509Certificate(readFileSync(join(caDir, f))))
  const isRoot = (c: X509Certificate) => c.checkIssued(c)
  const raw = (c: X509Certificate) => new Uint8Array(c.raw)

  /** Doplní vydavatele, které systém v řetězu nenašel, aby byly součástí podpisu. */
  function completeChain(cert: Uint8Array, chain: Uint8Array[]): Uint8Array[] {
    const full = [...chain]
    let last = new X509Certificate(chain.at(-1) ?? cert)
    while (!isRoot(last)) {
      const issuer = authorities.find((a) => last.checkIssued(a) && last.verify(a.publicKey))
      if (!issuer) break
      full.push(raw(issuer))
      last = issuer
    }
    return full
  }

  function run(args: string[], input = '', timeout = 30_000): Promise<string> {
    const [file, fileArgs, options] = process.platform === 'win32' ? powershell(join(dir, 'win', 'certstore.ps1'), ...args) : [join(dir, 'bin', 'certstore'), args, {}]
    return new Promise((resolve, reject) => {
      const child = spawn(file, fileArgs, { ...options, timeout })
      let out = ''
      let err = ''
      child.stdout.setEncoding('utf8').on('data', (d) => { out += d })
      child.stderr.setEncoding('utf8').on('data', (d) => { err += d })
      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) resolve(out)
        else if (code === 2) reject(new SigningCancelled('Podepisování bylo zrušeno.'))
        else reject(new Error(err.trim() || 'Systémové úložiště certifikátů neodpovídá.'))
      })
      child.stdin.on('error', () => { /* proces skončil dřív, výsledek řeší close */ })
      child.stdin.end(input)
    })
  }

  return {
    async list(): Promise<StoredCert[]> {
      return (JSON.parse(await run(['list'])) as { id: string; cert: string; chain: string[] }[])
        .map((c) => ({ id: c.id, cert: b64(c.cert), chain: completeChain(b64(c.cert), c.chain.map(b64)) }))
    },
    /** Vrátí podpis SHA-256: RSA PKCS#1 v1.5, nebo ECDSA v DER. Na PIN se čeká až 5 minut. */
    async sign({ id, cert }: StoredCert, data: Uint8Array): Promise<Uint8Array> {
      const signature = b64(await run(['sign', id], toB64(data), 300_000)
        .catch(failWith('Systém podpis nevytvořil. Zkontrolujte, že je certifikát stále v počítači, případně že je připojený token nebo čipová karta, a zkuste to znovu.')))
      const fromDotNet = process.platform === 'win32' && new X509Certificate(cert).publicKey.asymmetricKeyType === 'ec'
      return fromDotNet ? p1363ToDer(signature) : signature
    },
    /** Jeden proces pro všechny dotazy. `undefined` znamená, že systém důvěru neposoudil. */
    async checkTrust(requests: TrustRequest[]): Promise<(boolean | undefined)[]> {
      if (!requests.length) return []
      const encoded = (roots: boolean) => authorities.filter((a) => isRoot(a) === roots).map((a) => toB64(raw(a)))
      const intermediates = encoded(false)
      const input = {
        roots: encoded(true),
        // První je posuzovaný certifikát, ostatní jen pomáhají sestavit řetěz.
        requests: requests.map((r) => ({ certs: r.certs.length ? [...r.certs.map(toB64), ...intermediates] : [], time: r.time ? Date.parse(r.time) / 1000 : undefined })),
      }
      const answers: (boolean | null)[] = JSON.parse(await run(['trust'], JSON.stringify(input)))
      return answers.map((a) => a ?? undefined)
    },
  }
}

/** .NET vrací ECDSA jako r||s, CMS vyžaduje SEQUENCE { r, s }. */
export const p1363ToDer = (signature: Uint8Array) => new Uint8Array(createCMSECDSASignature(toArrayBuffer(signature)))
