// Předání souboru jiné aplikaci. Nic se neodesílá samo, příjemce vybírá uživatel.
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { shell } from 'electron'
import { powershell } from './powershell.ts'

export type ShareTarget = 'whatsapp' | 'email'
const run = promisify(execFile)
const mac = process.platform === 'darwin'

const windows = (dir: string, command: 'copy' | 'outlook', path: string) =>
  run(...powershell(join(dir, 'win', 'share.ps1'), command, path), { windowsHide: true, timeout: 30_000 })

/** Vloží do schránky soubor, ne jeho text. */
async function copyFile(dir: string, path: string) {
  if (mac) await run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'set the clipboard to POSIX file (item 1 of argv)', '-e', 'end run', path])
  else await windows(dir, 'copy', path)
}

/** Vrátí pokyn pro uživatele, pokud musí soubor vložit sám. */
export async function shareFile(dir: string, target: ShareTarget, path: string): Promise<string | undefined> {
  const paste = mac ? '⌘V' : 'Ctrl+V'
  if (target === 'whatsapp') {
    // WhatsApp neumí soubor převzít přímo.
    await copyFile(dir, path)
    await shell.openExternal('whatsapp://').catch(() => { throw new Error('WhatsApp se nepodařilo otevřít. Je nainstalovaný?') })
    return `Dokument je ve schránce. Ve WhatsAppu vyberte konverzaci a vložte ho pomocí ${paste}.`
  }
  if (mac) {
    // Outlook i Mail z předaného souboru založí novou zprávu s přílohou.
    await run('/usr/bin/open', ['-b', 'com.microsoft.Outlook', path]).catch(() => run('/usr/bin/open', ['-b', 'com.apple.mail', path]))
    return undefined
  }
  try {
    await windows(dir, 'outlook', path)
    return undefined
  } catch {
    // Nový Outlook pro Windows přílohu z příkazové řádky nepřijímá.
    await copyFile(dir, path)
    await shell.openExternal('mailto:')
    return `Dokument je ve schránce. Do zprávy ho vložte pomocí ${paste}.`
  }
}
