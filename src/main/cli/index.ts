// Příkazová řádka aplikace. Běží jako Node.js bez okna (viz bin/), Electron tu proto není k dispozici.
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createCertStore, SigningCancelled } from '../certstore/index.ts'
import { describeError } from '../errors.ts'
import { createLogoStore } from '../logo.ts'
import { createSettings } from '../settings.ts'
import { createSigning } from '../signing.ts'
import { runCommand } from './commands.ts'
import { confirmDialog } from './confirm.ts'

const root = dirname(__dirname)
const resources = basename(root) === 'app.asar' ? dirname(root) : root
const native = join(resources, 'native')
const assets = join(resources, 'assets')
// Stejná složka jako app.getPath('userData') v okně aplikace, kvůli zvolenému logu.
const appData = process.platform === 'win32' ? process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming') : join(homedir(), 'Library', 'Application Support')
const userData = join(appData, 'pdfii')

const store = createCertStore(native, join(assets, 'ca'))
const signing = createSigning(assets, store, createLogoStore(assets, userData, createSettings(userData)))

// describeError sem zapisuje technické podrobnosti; v terminálu stačí jeden řádek bez výpisu kódu.
console.error = (_text: string, e?: Error) => { process.stderr.write(`Podrobnosti: ${(e?.cause as Error | undefined)?.message ?? e?.message}\n`) }

runCommand(process.argv.slice(2), { signing, confirm: (lines) => confirmDialog(native, lines) }).then(
  (output) => { process.stdout.write(`${typeof output === 'string' ? output : JSON.stringify(output, null, 2)}\n`) },
  (e) => {
    process.stderr.write(`${describeError(e, 'Příkaz se nepodařilo provést.')}\n`)
    process.exitCode = e instanceof SigningCancelled ? 2 : 1
  },
)
