// Atrapy pomocných programů, aby testy neotevíraly dialogy a nesahaly na Klíčenku. Jsou to spustitelné skripty, na Windows proto nefungují.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const noScripts = { skip: process.platform === 'win32' && 'atrapy jsou skripty pro macOS a Linux' }

/** Program v Node.js; `body` má k dispozici `args` a `input()`. Vrátí jeho cestu. */
export function program(path: string, body: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `#!${process.execPath}\nconst args = process.argv.slice(2)\nconst input = () => require('node:fs').readFileSync(0, 'utf8')\n${body}`)
  chmodSync(path, 0o755)
  return path
}

/** Provede `work`, jako by běželo na Windows, s atrapou powershell.exe. */
export async function onWindows<T>(dir: string, body: string, work: () => Promise<T>): Promise<T> {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const { SystemRoot } = process.env
  program(join(dir, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), body)
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  process.env.SystemRoot = dir
  try {
    return await work()
  } finally {
    Object.defineProperty(process, 'platform', platform)
    if (SystemRoot === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = SystemRoot
  }
}
