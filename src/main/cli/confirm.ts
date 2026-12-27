// Dotaz před podpisem z příkazové řádky. Klíč může být v systému povolený natrvalo, příkaz by pak
// podepisoval bez vědomí uživatele. Před programem, který zavolá přímo certstore, dotaz nechrání.
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { failWith } from '../errors.ts'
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

/** Názvy souborů a certifikátů nesmí dialog rozhodit zalomením řádku ani obrácením směru textu. */
export const plain = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')

export function confirmDialog(native: string, lines: string[]): Promise<boolean> {
  const text = lines.map(plain)
  const [program, args] = process.platform === 'win32'
    ? powershell(join(native, 'win', 'confirm.ps1'), TITLE, ...text)
    : ['/usr/bin/osascript', ['-e', SCRIPT, TITLE, text.join('\n')]] as const
  const dialog = promisify(execFile)(program, args, { windowsHide: true })
  // Když příkaz někdo ukončí, nesmí po něm na obrazovce zůstat dotaz, který už nic nedělá.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  const stop = () => { dialog.child.kill(); process.exit(1) }
  for (const signal of signals) process.on(signal, stop)
  return dialog.then(({ stdout }) => stdout.trim() === 'yes')
    .finally(() => { for (const signal of signals) process.off(signal, stop) })
    .catch(failWith('Dotaz na potvrzení se nepodařilo zobrazit, dokument nebyl podepsán.'))
}
