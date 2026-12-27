import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Program a argumenty pro spuštění skriptu ve Windows PowerShell 5.1. */
export const powershell = (script: string, ...args: string[]): [string, string[]] => [
  join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
]

/** Spustí skript `name` ze složky s pomocnými programy a počká na jeho výstup. */
export const runPowershell = (native: string, name: string, ...args: string[]) =>
  run(...powershell(join(native, 'win', `${name}.ps1`), ...args), { windowsHide: true, timeout: 30_000 })
