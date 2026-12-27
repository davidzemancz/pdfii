import { spawn } from 'node:child_process'
import { join } from 'node:path'

export interface StoredCert { id: string; cert: Uint8Array; chain: Uint8Array[] }
export class SigningCancelled extends Error {}

const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))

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
    async sign(id: string, data: Uint8Array, isEc: boolean): Promise<Uint8Array> {
      const signature = b64(await run(['sign', id], Buffer.from(data).toString('base64'), 300_000))
      return isEc && process.platform === 'win32' ? p1363ToDer(signature) : signature
    },
    async checkTrust(certs: string[], time?: string): Promise<boolean> {
      const request = { certs, time: time ? Date.parse(time) / 1000 : undefined }
      return JSON.parse(await run(['trust'], JSON.stringify(request))).trusted === true
    },
  }
}

/** .NET vrací ECDSA jako r||s, CMS vyžaduje SEQUENCE { r, s }. */
export function p1363ToDer(signature: Uint8Array): Uint8Array {
  const half = signature.length / 2
  const integer = (part: Uint8Array) => {
    let i = 0
    while (i < part.length - 1 && part[i] === 0) i++
    const body = part[i] & 0x80 ? [0, ...part.subarray(i)] : [...part.subarray(i)]
    return [0x02, body.length, ...body]
  }
  const body = [...integer(signature.subarray(0, half)), ...integer(signature.subarray(half))]
  return Uint8Array.from([0x30, ...(body.length > 127 ? [0x81] : []), body.length, ...body])
}
