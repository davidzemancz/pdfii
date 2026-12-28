// Celý průběh aktualizace bez sítě a bez Electronu: s vlastním klíčem a s falešnou aplikací v dočasné složce.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import type { UpdateState } from '../src/shared.ts'
import { createSettings } from '../src/main/settings.ts'
import { createUpdater, signManifest } from '../src/main/update.ts'
import { noScripts, onWindows } from './programs.ts'
import { inTemp } from './temp.ts'

const mac = { skip: process.platform !== 'darwin' }
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const NEW = '0.6.0'

/** Balíček s novou verzí pro macOS, `minimum` je nejstarší systém, na kterém běží. */
function packMac(dir: string, minimum: string): string {
  const contents = join(dir, 'pdfii.app', 'Contents')
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  copyFileSync('/usr/bin/true', join(contents, 'MacOS', 'PDF'))
  const entries = { CFBundleExecutable: 'PDF', CFBundleIdentifier: 'test.pdfii', CFBundlePackageType: 'APPL', CFBundleShortVersionString: NEW, LSMinimumSystemVersion: minimum }
  writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${Object.entries(entries).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join('')}</dict></plist>`)
  execFileSync('/usr/bin/codesign', ['-f', '-s', '-', join(dir, 'pdfii.app')], { stdio: 'ignore' })
  const zip = join(dir, `PDF-${NEW}-update.zip`)
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(dir, 'pdfii.app'), zip])
  return zip
}

/** Nainstalovaná aplikace `name` a server, který nabízí `file`. Každé `start` je jedno spuštění aplikace. */
function install(root: string, file: string, name = 'PDF.app') {
  const apps = join(root, 'Aplikace')
  const app = join(apps, name)
  mkdirSync(join(app, 'Contents'), { recursive: true })
  writeFileSync(join(app, 'puvodni'), '')
  const dir = join(root, 'data', 'update')
  const settings = createSettings(join(root, 'data'))
  const manifest = (version: string) => signManifest({ version, files: { [`${process.platform}-${process.arch}`]: { name: basename(file), sha256: createHash('sha256').update(readFileSync(file)).digest('hex') } } }, privateKey)
  const server = { version: NEW, online: true, requests: [] as string[] }
  const fetch = async (url: string) => {
    server.requests.push(basename(url))
    if (!server.online) throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
    return new Response(url.endsWith('update.json') ? manifest(server.version) : new Uint8Array(readFileSync(file)))
  }
  return {
    apps, app, dir, settings, server,
    start(options: { packaged?: boolean } = {}) {
      const states: (UpdateState | undefined)[] = []
      const offers: string[] = []
      const updater = createUpdater({
        version: '0.5.0', packaged: true, dir, native: '/native', settings, fetch, app, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        offerDownload: (version) => { offers.push(version) }, onChange: (state) => { states.push(state) }, ...options,
      })
      return { ...updater, states, offers }
    },
  }
}

const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) await setTimeout(20); assert.ok(done()) }
const folder = (dir: string, name: string) => { const path = join(dir, name); mkdirSync(path); return path }

test('nová verze se stáhne, po ukončení nahradí starou a starý název souboru se změní', mac, inTemp(async (root) => {
  const { apps, start } = install(root, packMac(folder(root, 'balicek'), '11.0'), 'pdfii.app')
  const first = start()
  await first.check()
  assert.deepEqual(first.states.at(-1), { version: NEW, ready: true })
  assert.ok(existsSync(join(apps, 'pdfii.app', 'puvodni')), 'do ukončení běží původní verze')
  first.install()
  await until(() => readdirSync(apps).join() === 'PDF.app')
  assert.match(readFileSync(join(apps, 'PDF.app', 'Contents', 'Info.plist'), 'utf8'), /0\.6\.0/)
}))

test('když se výměna nepovede, zůstane původní a příště se nabídne ruční stažení', { skip: mac.skip || process.getuid?.() === 0 }, inTemp(async (root) => {
  const { apps, app, settings, server, start } = install(root, packMac(folder(root, 'balicek'), '11.0'))
  const first = start()
  await first.check()
  chmodSync(apps, 0o555)
  first.install()
  chmodSync(apps, 0o755)
  assert.ok(existsSync(join(app, 'puvodni')))
  assert.equal(settings.read().failedUpdate, NEW)
  server.requests.length = 0
  const second = start()
  await second.check()
  assert.deepEqual([second.offers, second.states, server.requests], [[NEW], [], ['update.json']])
}))

test('verze, kterou tento macOS nespustí, se nenainstaluje', mac, inTemp(async (root) => {
  const { apps, app, start } = install(root, packMac(folder(root, 'balicek'), '99.0'))
  const updater = start()
  await updater.check()
  updater.install()
  assert.equal(updater.states.at(-1), undefined)
  assert.ok(existsSync(join(app, 'puvodni')))
  assert.deepEqual(readdirSync(apps), ['PDF.app'], 'rozbalená verze se uklidí')
}))

/** Na čem u nich nezáleží na systému, to si vystačí s obyčejným souborem místo balíčku. */
const plain = (root: string) => { const file = join(root, `PDF-${NEW}-x64.exe`); writeFileSync(file, 'instalátor'); return file }

test('bez připojení se nic nestane a zkusit to jde znovu; aktuální, vyvíjená ani vypnutá aplikace nic nestahuje', inTemp(async (root) => {
  const { apps, server, settings, start } = install(root, plain(root))
  const offline = start()
  server.online = false
  await offline.check()
  await offline.check()
  assert.deepEqual([server.requests.length, offline.states, offline.offers], [2, [], []])
  server.online = true
  server.version = '0.5.0'
  server.requests.length = 0
  await start().check()
  assert.deepEqual(server.requests, ['update.json'])
  await start({ packaged: false }).check()
  settings.update({ autoUpdate: false })
  await start().check()
  assert.equal(server.requests.length, 1)
  assert.deepEqual(readdirSync(apps), ['PDF.app'])
}))

test('vypnutí aktualizací zahodí i připravenou verzi', mac, inTemp(async (root) => {
  const { apps, app, dir, settings, start } = install(root, packMac(folder(root, 'balicek'), '11.0'))
  const updater = start()
  await updater.check()
  assert.ok(existsSync(dir))
  updater.setEnabled(false)
  assert.equal(updater.states.at(-1), undefined)
  assert.equal(settings.read().autoUpdate, false)
  await until(() => !existsSync(dir) && readdirSync(apps).length === 1)
  updater.install()
  assert.ok(existsSync(join(app, 'puvodni')))
}))

test('vypnutí během stahování po sobě nic nenechá', mac, inTemp(async (root) => {
  const { apps, dir, start } = install(root, packMac(folder(root, 'balicek'), '11.0'))
  const updater = start()
  const checking = updater.check()
  updater.setEnabled(false)
  await checking
  assert.ok(!updater.states.some((state) => state?.ready))
  assert.deepEqual([existsSync(dir), readdirSync(apps)], [false, ['PDF.app']])
}))

/** Větev pro Windows; místo PowerShellu se zapíše, s čím by se spustil. */
const windows = (work: (parts: { log: () => string[][]; file: string; updates: typeof createUpdater; root: string }) => Promise<void>) => inTemp(async (root) => {
  const log = join(root, 'log')
  writeFileSync(log, '')
  await onWindows(root, `require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args.slice(4)) + '\\n')`, async () => {
    const { createUpdater: updates } = await import('../src/main/update.ts?windows' as string) as { createUpdater: typeof createUpdater }
    await work({ root, file: plain(root), updates, log: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) })
  })
})

test('Windows: skript dostane instalátor, proces i cestu k aplikaci a neúspěch se příště pozná', noScripts, windows(async ({ root, file, log, updates }) => {
  const settings = createSettings(join(root, 'data'))
  const dir = join(root, 'data', 'update')
  const manifest = signManifest({ version: NEW, files: { [`win32-${process.arch}`]: { name: basename(file), sha256: createHash('sha256').update(readFileSync(file)).digest('hex') } } }, privateKey)
  const offers: string[] = []
  const start = () => updates({
    version: '0.5.0', packaged: true, dir, native: '/native', settings, app: 'C:\\Program Files\\PDF.exe', publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    fetch: async (url) => new Response(url.endsWith('update.json') ? manifest : new Uint8Array(readFileSync(file))), offerDownload: (version) => { offers.push(version) }, onChange() {},
  })
  const installer = join(dir, basename(file))
  const first = start()
  await first.check()
  first.install()
  const second = start()
  await second.check()
  second.restartAfterInstall()
  second.install()
  const expected = ['/native/win/update.ps1', installer, String(process.pid), 'C:\\Program Files\\PDF.exe']
  assert.deepEqual(log(), [expected, [...expected, '-Restart']])
  assert.deepEqual(offers, [])

  writeFileSync(`${installer}.failed`, 'Instalátor skončil s kódem 2.') // zapíše update.ps1
  const third = start()
  await third.check()
  third.install()
  assert.deepEqual([offers, log().length], [[NEW], 2])
}))
