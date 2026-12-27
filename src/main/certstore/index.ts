import { spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { join } from 'node:path'
import { createCMSECDSASignature } from 'pkijs'
import { toArrayBuffer } from '../pdf/cms.ts'

export interface StoredCert { id: string; cert: Uint8Array; chain: Uint8Array[] }
export interface TrustRequest { certs: Uint8Array[]; time?: string }
export class SigningCancelled extends Error {}

const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))
const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64')

/** Rozhraní k systémovému úložišti; `dir` je složka s pomocnými programy. */
export function createCertStore(dir: string) {
  function run(args: string[], input = '', timeout = 30_000): Promise<string> {
    const [file, prefix] = process.platform === 'win32'
      ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
         ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(dir, 'win', 'certstore.ps1')]]
      : [join(dir, 'bin', 'certstore'), []]
    return new Promise((resolve, reject) => {
      const child = spawn(file, [...prefix, ...args], { windowsHide: true, timeout })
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
        .map((c) => ({ id: c.id, cert: b64(c.cert), chain: c.chain.map(b64) }))
    },
    /** Vrátí podpis SHA-256: RSA PKCS#1 v1.5, nebo ECDSA v DER. Na PIN se čeká až 5 minut. */
    async sign({ id, cert }: StoredCert, data: Uint8Array): Promise<Uint8Array> {
      const signature = b64(await run(['sign', id], toB64(data), 300_000))
      const fromDotNet = process.platform === 'win32' && new X509Certificate(cert).publicKey.asymmetricKeyType === 'ec'
      return fromDotNet ? p1363ToDer(signature) : signature
    },
    /** Jeden proces pro všechny dotazy. `undefined` znamená, že systém důvěru neposoudil. */
    async checkTrust(requests: TrustRequest[]): Promise<(boolean | undefined)[]> {
      if (!requests.length) return []
      const input = requests.map((r) => ({ certs: r.certs.map(toB64), time: r.time ? Date.parse(r.time) / 1000 : undefined }))
      const answers: (boolean | null)[] = JSON.parse(await run(['trust'], JSON.stringify(input)))
      return answers.map((a) => a ?? undefined)
    },
  }
}

/** .NET vrací ECDSA jako r||s, CMS vyžaduje SEQUENCE { r, s }. */
export const p1363ToDer = (signature: Uint8Array) => new Uint8Array(createCMSECDSASignature(toArrayBuffer(signature)))
