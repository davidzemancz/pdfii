import { join } from 'node:path'

/** Program a argumenty pro spuštění skriptu ve Windows PowerShell 5.1. */
export const powershell = (script: string, ...args: string[]): [string, string[]] => [
  join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
]
