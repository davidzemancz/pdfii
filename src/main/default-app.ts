// Výchozí aplikace pro PDF. Na macOS změnu potvrzuje uživatel, Windows ji dovolí jen v Nastavení.
import { execFile } from 'node:child_process'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from './errors.ts'
import { runPowershell } from './powershell.ts'
import { isWritable } from './save.ts'

const run = promisify(execFile)
const mac = process.platform === 'darwin'
/** Na macOS celý balíček .app, na Windows program. */
const self = mac ? dirname(dirname(dirname(process.execPath))) : process.execPath

const isTrue = ({ stdout, stderr }: { stdout: string; stderr: string }) => {
  if (stderr) console.error('Výchozí aplikace:', stderr)
  return stdout.trim().toLowerCase() === 'true'
}

/** `native` je složka s pomocnými programy. */
export const isDefaultApp = async (native: string, app = self): Promise<boolean> => isTrue(await (mac
  ? run(join(native, 'bin', 'defaultapp'), ['get', app])
  : runPowershell(native, 'defaultapp', app)))

/** Z obrazu disku nebo z karantény macOS by nastavení po odpojení přestalo platit. Na rozdíl od externího disku se do nich nedá zapisovat. */
export const isTemporary = async (app: string) => app.includes('/AppTranslocation/') || (app.startsWith('/Volumes/') && !await isWritable(app))

/** Stránka aplikace v Nastavení podle názvu z build/installer.nsh. Windows 10 umí jen společný seznam. */
export const settingsUrl = (version: string) =>
  `ms-settings:defaultapps${Number(version.split('.')[2]) >= 22000 ? '?registeredAppUser=PDF' : ''}`

/** Vrátí zprávu pro uživatele. */
export async function makeDefaultApp(native: string, openExternal: (url: string) => Promise<void>, app = self): Promise<string> {
  if (!mac) {
    await openExternal(settingsUrl(release()))
    return 'Výchozí aplikaci dovolí Windows změnit jen v Nastavení. Vyberte tam u přípony .pdf aplikaci PDF.'
  }
  if (await isTemporary(app)) throw new UserError('Nejdřív přesuňte aplikaci do složky Aplikace a otevřete ji odtamtud.')
  if (!isTrue(await run(join(native, 'bin', 'defaultapp'), ['set', app]))) throw new UserError('Výchozí aplikace pro PDF zůstala beze změny.')
  return 'Dokumenty PDF teď otevírá tato aplikace.'
}
