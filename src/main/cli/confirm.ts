// Dotaz před podpisem z příkazové řádky. Klíč může být v systému povolený natrvalo, příkaz by pak
// podepisoval bez vědomí uživatele. Je to pojistka proti omylu, ne proti programu, který ji chce obejít: ten může
// zavolat přímo certstore nebo podstrčit příkazu vlastní kód. Tam chrání jen dotaz Klíčenky (volba „Povolit“).
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from '../errors.ts'
import { powershell } from '../powershell.ts'

const TITLE = 'Podepsat dokument?'
// Výchozí je zrušení, aby podpis nepotvrdil Enter určený jinému oknu.
const SCRIPT = `on run argv
  activate
  try
    display dialog (item 2 of argv) with title (item 1 of argv) buttons {"Zrušit", "Podepsat"} default button "Zrušit" cancel button "Zrušit" with icon caution
    return "yes"
  on error number -128
    return "no"
  end try
end run`

/** Názvy souborů a certifikátů nesmí dialog rozhodit zalomením řádku, obrácením směru textu ani odsunutím jeho části mezerami. */
export const plain = (text: string) => text.replace(/[\p{C}\p{Z}]+/gu, ' ')

export function confirmDialog(native: string, lines: string[]): Promise<boolean> {
  const text = lines.map(plain)
  const [program, args, options] = process.platform === 'win32'
    ? powershell(join(native, 'win', 'confirm.ps1'), TITLE, ...text)
    : ['/usr/bin/osascript', ['-e', SCRIPT, TITLE, text.join('\n')], {}] as const
  const dialog = promisify(execFile)(program, args, options)
  // Když příkaz někdo ukončí, nesmí po něm na obrazovce zůstat dotaz, který už nic nedělá.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  const stop = () => { dialog.child.kill(); process.exit(1) }
  for (const signal of signals) process.on(signal, stop)
  return dialog.then(({ stdout }) => stdout.trim() === 'yes')
    .finally(() => { for (const signal of signals) process.off(signal, stop) })
    .catch((e: Error & { stderr?: string }) => { // message obsahuje celý příkaz i se zdrojovým kódem skriptu
      throw new UserError('Dotaz na potvrzení se nepodařilo zobrazit, dokument nebyl podepsán.', { cause: new Error(e.stderr?.trim() || 'Program pro dotaz skončil s chybou.') })
    })
}
