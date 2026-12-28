import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** PowerShell 7 v této proměnné předává složky svých modulů a Windows PowerShell 5.1 by z nich žádný nenačetl. Bez ní si doplní vlastní. */
const environment = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'))

/** Program, argumenty a volby pro spuštění skriptu ve Windows PowerShell 5.1. Argument začínající pomlčkou by skript vzal jako název parametru. */
export const powershell = (script: string, ...args: string[]): [string, string[], { windowsHide: true; env: NodeJS.ProcessEnv }] => [
  join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
  { windowsHide: true, env: environment() },
]

/** Spustí skript `name` ze složky s pomocnými programy a počká na jeho výstup. */
export function runPowershell(native: string, name: string, ...args: string[]) {
  const [program, all, options] = powershell(join(native, 'win', `${name}.ps1`), ...args)
  return run(program, all, { ...options, timeout: 30_000 })
}
