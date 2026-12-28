// Aktualizace z GitHub Releases. Instalátory nejsou podepsané vývojářským certifikátem,
// proto pravost nové verze zaručuje podpis seznamu souborů naším klíčem (scripts/release.mjs).
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { createReadStream, createWriteStream, renameSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { isDeepStrictEqual, promisify } from 'node:util'
import type { UpdateState } from '../shared.ts'
import { powershell } from './powershell.ts'
import { exists, isWritable } from './save.ts'
import type { SettingsStore } from './settings.ts'

export const REPOSITORY = 'https://github.com/davidzemancz/pdfii'
export const RELEASES = `${REPOSITORY}/releases`
export const PUBLIC_KEY = 'MCowBQYDK2VwAyEAqrclGAQntjrOJGRDZci/RHelqA6X8yZxp+NS06sZ+U8='

interface UpdateFile { name: string; sha256: string }
/** Klíčem ve `files` je systém a architektura, třeba darwin-arm64. */
interface Manifest { version: string; files: Record<string, UpdateFile> }
type Fetch = (url: string) => Promise<Response>
const run = promisify(execFile)
const mac = process.platform === 'darwin'
/** Spuštěná aplikace: na macOS celý balíček .app, na Windows program. */
const self = mac ? dirname(dirname(dirname(process.execPath))) : process.execPath
const cleanupFailed = (e: unknown) => console.error('Úklid po aktualizaci:', e)

/** Vytvoří obsah update.json. */
export function signManifest(manifest: Manifest, privateKey: KeyObject): string {
  const payload = JSON.stringify(manifest)
  return JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') })
}

/** Přečte obsah update.json, pokud ho podepsal držitel klíče. */
export function readManifest(text: string, publicKey = PUBLIC_KEY): Manifest {
  const { payload, signature } = JSON.parse(text) as { payload: string; signature: string }
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
  if (!verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) throw new Error('Podpis aktualizace nesouhlasí.')
  return JSON.parse(payload)
}

/** Verze mají vždy tvar 1.2.3, hlídá to scripts/release.mjs. */
export const isNewer = (version: string, than: string) => version.localeCompare(than, 'en', { numeric: true }) > 0

async function matches(path: string, sha256: string): Promise<boolean> {
  const hash = createHash('sha256')
  try { await pipeline(createReadStream(path), hash) } catch { return false } // ještě není stažený
  return hash.digest('hex') === sha256
}

async function get(url: string, fetch: Fetch): Promise<Response> {
  const response = await fetch(url)
  if (!response.ok || !response.body) throw new Error(`Aktualizaci se nepodařilo stáhnout (${response.status}).`)
  return response
}

/** Stáhne soubor do složky. Už stažený použije znovu, s jiným otiskem ho odmítne. Procenta nehlásí, když server neuvede velikost. */
export async function download(url: string, dir: string, file: UpdateFile, fetch: Fetch, onProgress: (percent?: number) => void = () => {}): Promise<string> {
  const path = join(dir, basename(file.name))
  if (await matches(path, file.sha256)) return path
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const partial = `${path}.part`
  const { body, headers } = await get(url, fetch)
  const size = Number(headers.get('content-length'))
  let received = 0
  const report = () => onProgress(size ? Math.min(100, Math.floor((received / size) * 100)) : undefined)
  report()
  const counter = new Transform({ transform(chunk: Buffer, _encoding, done) { received += chunk.length; report(); done(null, chunk) } })
  await pipeline(Readable.fromWeb(body as ReadableStream), counter, createWriteStream(partial))
  if (!await matches(partial, file.sha256)) {
    await rm(partial, { force: true })
    throw new Error('Stažená aktualizace je poškozená.')
  }
  await rename(partial, path)
  return path
}

/** Rozbalí novou verzi vedle aplikace, aby ji pak šlo vyměnit pouhým přejmenováním. Verzi, kterou tento macOS nespustí, odmítne. */
async function unpack(zip: string, app: string): Promise<string> {
  const staging = stagingDir(app)
  await mkdir(staging)
  await run('/usr/bin/ditto', ['-x', '-k', zip, staging])
  const fresh = join(staging, OLD_NAME)
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh])
  const [needed, system] = await Promise.all([
    run('/usr/bin/plutil', ['-extract', 'LSMinimumSystemVersion', 'raw', join(fresh, 'Contents', 'Info.plist')]),
    run('/usr/bin/sw_vers', ['-productVersion']),
  ]).then((results) => results.map(({ stdout }) => stdout.trim()))
  if (isNewer(needed, system)) throw new Error(`Nová verze potřebuje macOS ${needed}, tady je ${system}.`)
  return fresh
}
// Verze 0.1.0 se jmenovala pdfii. Pod tímto názvem hledá aplikaci v balíčku aktualizace, a proto tam zůstává.
const OLD_NAME = 'pdfii.app'
const stagingDir = (app: string) => join(dirname(app), '.pdfii-update')

/** Vymění aplikaci za novou. Když to nejde, vrátí na místo původní. */
export function swap(app: string, fresh: string) {
  const old = join(dirname(fresh), 'old.app')
  renameSync(app, old)
  try {
    renameSync(fresh, app)
  } catch (e) {
    renameSync(old, app)
    throw e
  }
  // rm z Node.js v Electronu neumí smazat složku s archivem asar. Co zbude, smaže příští spuštění.
  spawn('/bin/rm', ['-rf', dirname(fresh)], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

/** Aktualizace nechává aplikaci její název souboru; ten původní se tu změní na současný. Vrátí výslednou cestu. */
export function renameOld(app: string): string {
  if (basename(app) !== OLD_NAME) return app
  const renamed = join(dirname(app), 'PDF.app')
  try {
    renameSync(app, renamed)
    return renamed
  } catch (e) { // třeba už tam jedna je
    console.error('Přejmenování:', e)
    return app
  }
}

/** Otevře aplikaci, až skončí proces `pid`. */
function openAfterExit(app: string, pid: number) {
  const script = 'while /bin/kill -0 "$1" 2>/dev/null; do /bin/sleep 0.1; done; exec /usr/bin/open "$2"'
  spawn('/bin/sh', ['-c', script, 'sh', String(pid), app], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

/**
 * Spustí skript, který počká na konec procesu `pid`, nainstaluje novou verzi programu `app` a na přání ji spustí. Průběh ukazuje okno instalátoru.
 * Chybu ohlásí, jen když se skript nespustí. Jak instalace dopadla, se pozná až při příštím spuštění podle `failureMark`.
 */
export function installOnWindows(native: string, installer: string, app: string, pid: number, restart: boolean) {
  const [command, args, options] = powershell(join(native, 'win', 'update.ps1'), installer, String(pid), app, ...(restart ? ['-Restart'] : []))
  execFileSync(command, args, { ...options, stdio: 'ignore', timeout: 30_000 }) // skript se hned vrátí, čeká na pozadí
}

/** Soubor, který po neúspěšné instalaci vytvoří update.ps1. */
const failureMark = (installer: string) => `${installer}.failed`

interface UpdaterOptions {
  version: string
  /** Při vývoji by se místo aplikace vyměnil Electron v node_modules. */
  packaged: boolean
  /** Složka pro stažené soubory. */
  dir: string
  native: string
  settings: SettingsStore
  fetch: Fetch
  /** Jen pro testy: jiný klíč a jiná aplikace než ta spuštěná. Na macOS je to balíček .app, na Windows program. */
  publicKey?: string
  app?: string
  /** Nabídne ruční stažení, když se aplikace nemůže vyměnit sama nebo se to u této verze už jednou nepovedlo. */
  offerDownload(version: string): void
  /** Stahování nebo příprava nové verze pokročily. Bez hodnoty se žádná nestahuje ani nečeká na instalaci. */
  onChange(state?: UpdateState): void
}

/** Novou verzi stáhne na pozadí při `check`, nainstaluje ji až `install` při ukončení aplikace. */
export function createUpdater({ version, packaged, dir, native, settings, fetch, publicKey, app = self, offerDownload, onChange }: UpdaterOptions) {
  let on = settings.read().autoUpdate ?? true
  let checked = false
  let checking = false
  let restart = false
  let ready: { version: string; install: () => void } | undefined
  let state: UpdateState | undefined

  function setState(next?: UpdateState) {
    if (isDeepStrictEqual(next, state)) return
    state = next
    onChange(state)
  }

  // rm z Node.js v Electronu neumí smazat složku s archivem asar.
  const removeStaging = async () => { if (mac) await run('/bin/rm', ['-rf', stagingDir(app)]) }

  async function prepare() {
    const writable = !mac || await isWritable(app)
    if (writable) await removeStaging()

    const latest = readManifest(await (await get(`${RELEASES}/latest/download/update.json`, fetch)).text(), publicKey)
    const file = latest.files[`${process.platform}-${process.arch}`]
    if (!file || !isNewer(latest.version, version)) return rm(dir, { recursive: true, force: true })
    const failed = settings.read().failedUpdate === latest.version || await exists(failureMark(join(dir, basename(file.name))))
    // Spuštěná z obrazu disku nebo z karantény macOS ji vyměnit nejde, nebo se to minule nepovedlo.
    if (!writable || failed) return offerDownload(latest.version)

    const path = await download(`${RELEASES}/download/v${latest.version}/${file.name}`, dir, file, fetch,
      (percent) => { if (on) setState({ version: latest.version, ready: false, percent }) })
    const fresh = mac ? await unpack(path, app) : undefined
    if (!on) return // mezitím je uživatel vypnul, uklidí check
    ready = { version: latest.version, install: () => (fresh ? swap(app, fresh) : installOnWindows(native, path, app, process.pid, restart)) }
    setState({ version: latest.version, ready: true })
  }

  /** Zahodí připravenou verzi i stažené soubory. Rozběhnutou přípravu nechá doběhnout, uklidí se po ní. */
  async function discard() {
    ready = undefined
    setState(undefined)
    if (checking || !packaged) return
    checked = false
    await Promise.all([removeStaging(), rm(dir, { recursive: true, force: true })])
  }

  async function check() {
    if (!packaged || checked || !on) return
    checked = checking = true
    try {
      await prepare()
    } catch (e) {
      checked = false // třeba bez připojení; zkusí se to při příštím spuštění
      setState(undefined)
      console.error('Aktualizace:', e)
      await removeStaging().catch(() => {})
    }
    checking = false
    if (!on) await discard().catch(cleanupFailed)
  }

  return {
    enabled: () => on,
    check,
    /** Zapnutí novou verzi hned vyhledá, vypnutí zahodí i tu, která už čeká na instalaci. */
    setEnabled(enabled: boolean) {
      settings.update({ autoUpdate: enabled })
      on = enabled
      if (on) void check()
      else void discard().catch(cleanupFailed)
    },
    /** Po ukončení se nová verze nainstaluje a hned spustí. */
    restartAfterInstall() { restart = true },
    /** Volá se při ukončení aplikace. Když Windows vypíná uživatel, Electron ho neohlásí a verze počká na příště. */
    install() {
      if (ready) {
        try {
          ready.install()
        } catch (e) {
          console.error('Aktualizace:', e)
          settings.remember({ failedUpdate: ready.version })
        }
      }
      if (!mac || !packaged) return
      const current = renameOld(app)
      if (restart) openAfterExit(current, process.pid)
    },
  }
}
