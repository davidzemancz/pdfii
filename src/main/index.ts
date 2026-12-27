import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, protocol, shell } from 'electron'
import type { CertInfo, Command, LogoChoice, OpenedPdf, Result, SignRequest, UiState } from '../shared.ts'
import { createCertStore, SigningCancelled, type StoredCert } from './certstore/index.ts'
import { describeError, UserError } from './errors.ts'
import { createFolders } from './folders.ts'
import { createLogoStore } from './logo.ts'
import { setMenu, shareItems, type MenuActions } from './menu.ts'
import { allowsSigning, parseCert } from './pdf/cms.ts'
import { readName } from './pdf/names.ts'
import { signPdf } from './pdf/sign.ts'
import { inspectPdf, type Inspection } from './pdf/verify.ts'
import { isWritable, renameFile, saveFile } from './save.ts'
import { createSettings } from './settings.ts'
import { shareFile } from './share.ts'
import { createUpdater, RELEASES } from './update.ts'

// Nastavení zůstává ve složce s původním názvem aplikace.
app.setPath('userData', join(app.getPath('appData'), 'pdfii'))

// Bez této obsluhy by Electron ukázal anglické okno s výpisem kódu.
process.on('uncaughtException', (e) => {
  dialog.showErrorBox('Něco se nepovedlo', describeError(e, 'Zkuste to znovu. Pokud to nepomůže, aplikaci ukončete a znovu otevřete.'))
})

const resources = app.isPackaged ? process.resourcesPath : app.getAppPath()
const native = join(resources, 'native')
const assets = join(resources, 'assets')
const store = createCertStore(native, join(assets, 'ca'))
const settings = createSettings(app.getPath('userData'))
const folders = createFolders(settings)
const logos = createLogoStore(assets, app.getPath('userData'), settings)
const rendererDir = join(__dirname, 'renderer')

/** Odkaz na úvodní stránce; jiné adresy okno neotevře. */
const AUTHOR = 'https://github.com/davidzemancz'
const OPEN_FAILED = 'Dokument se nepodařilo otevřít.'
const FOLDERS_FAILED = 'Seznam složek se nepodařilo uložit.'

let window: BrowserWindow | undefined
let loaded = false
let signing = false
let sharing = false // podržené Ctrl+C by jinak spouštělo jedno kopírování přes druhé
let signingCerts: StoredCert[] = []
let current: { path: string; bytes: Uint8Array } | undefined
let pendingPath = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => a.toLowerCase().endsWith('.pdf'))

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

/** Doplní důvěru v certifikáty a připraví dokument pro okno. */
async function present(path: string, bytes: Uint8Array, { signatures, allowed }: Inspection): Promise<OpenedPdf> {
  const requests = signatures.flatMap((s) => [s.certs, s.timestampCerts ?? []].map((certs) => ({ certs, time: s.time })))
  const trust = await store.checkTrust(requests).catch(() => [])
  return {
    name: basename(path), bytes, allowed,
    signatures: signatures.map(({ certs, timestampCerts, ...s }, i) => ({ ...s, trusted: trust[2 * i], timestampTrusted: trust[2 * i + 1] })),
  }
}

async function open(path: string): Promise<OpenedPdf> {
  const bytes = new Uint8Array(await readFile(path))
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw new UserError('Soubor není PDF.')
  let opened: OpenedPdf
  try {
    opened = await present(path, bytes, await inspectPdf(bytes))
  } catch (e) {
    opened = { name: basename(path), bytes, allowed: 'none', signatures: [], problem: describeError(e, 'Podpisy v dokumentu se nepodařilo přečíst.') }
  }
  current = { path, bytes }
  remember(path)
  return opened
}

function remember(path: string) {
  app.addRecentDocument(path)
  folders.remember(path)
}

/** `failure` je hláška pro chyby, které vlastní text pro uživatele nemají. */
async function attempt<T>(failure: string, work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (e) {
    return { ok: false, error: describeError(e, failure), cancelled: e instanceof SigningCancelled }
  }
}

function describeCert({ id, cert: raw }: StoredCert): CertInfo {
  const cert = parseCert(raw)
  const now = new Date()
  return {
    id, ...readName(cert.subject), issuer: readName(cert.issuer).name,
    notAfter: cert.notAfter.value.toISOString(),
    usable: now >= cert.notBefore.value && now <= cert.notAfter.value,
  }
}

async function listCerts(): Promise<CertInfo[]> {
  signingCerts = (await store.list()).filter((c) => allowsSigning(parseCert(c.cert)))
  return signingCerts.map(describeCert).sort((a, b) => Number(b.usable) - Number(a.usable) || b.notAfter.localeCompare(a.notAfter))
}

/** Kam uložit podepsaný dokument. Jen pro čtení bývají třeba přílohy otevřené z pošty. */
async function chooseTarget(path: string, copy: boolean): Promise<string | undefined> {
  const writable = await isWritable(path)
  if (!copy && writable) return path
  const name = copy ? `${basename(path, extname(path))}-podepsano.pdf` : basename(path)
  const { canceled, filePath } = await dialog.showSaveDialog(window!, {
    title: 'Uložit podepsaný dokument',
    defaultPath: join(writable ? dirname(path) : app.getPath('documents'), name),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  return canceled || !filePath ? undefined : filePath
}

/** Otevřený dokument; během práce s ním se může otevřít jiný. */
function openDocument() {
  if (!current) throw new UserError('Není otevřený žádný dokument.')
  return current
}

async function sign(request: SignRequest): Promise<OpenedPdf | null> {
  const document = openDocument()
  const { path, bytes } = document
  const chosen = signingCerts.find((c) => c.id === request.certId)
  if (!chosen) throw new UserError('Certifikát už není dostupný. Zrušte podepisování a začněte znovu.')
  if (!describeCert(chosen).usable) throw new UserError('Certifikát právě neplatí. Vyberte jiný.')

  const target = await chooseTarget(path, request.copy)
  if (!target) return null

  const signed = await signPdf(bytes, {
    cert: chosen.cert, chain: chosen.chain, place: request.place,
    font: new Uint8Array(await readFile(join(assets, 'NotoSans-Regular.ttf'))),
    logo: request.place && await logos.read(),
    sign: (data) => store.sign(chosen, data),
  })
  const inspection = await inspectPdf(signed)
  const mine = inspection.signatures.at(-1)
  if (mine?.integrity !== 'ok' || !mine.coversWholeFile) throw new UserError('Kontrola hotového podpisu selhala, dokument nebyl uložen.')
  await saveFile(target, signed, document)
  current = { path: target, bytes: signed }
  remember(target)
  return present(target, signed, inspection)
}

/** Přejmenuje otevřený soubor na disku a vrátí jeho nový název. */
async function rename(name: string): Promise<string> {
  const document = openDocument()
  document.path = await renameFile(document.path, name)
  remember(document.path)
  return basename(document.path)
}

/** Dialog začíná v zadané složce, jinak v té, ze které se naposledy vybíralo. */
async function pickFile(setting: 'pdfFolder' | 'imageFolder', name: string, extensions: string[], folder = settings.read()[setting]): Promise<string | undefined> {
  const { filePaths: [path] } = await dialog.showOpenDialog(window!, {
    properties: ['openFile'], filters: [{ name, extensions }], defaultPath: folder,
  })
  if (path) settings.remember({ [setting]: dirname(path) })
  return path
}

ipcMain.handle('open-dialog', (_e, folder?: string) => attempt(OPEN_FAILED, async () => {
  if (folder && !await stat(folder).then((s) => s.isDirectory(), () => false)) {
    folders.forget(folder)
    throw new UserError(`Složka ${folder} není dostupná.`)
  }
  const path = await pickFile('pdfFolder', 'PDF', ['pdf'], folder)
  return path ? open(path) : null
}))
ipcMain.handle('open-path', (_e, path: string) => attempt(OPEN_FAILED, () => open(path)))
ipcMain.handle('rename', (_e, name: string) => attempt('Soubor se nepodařilo přejmenovat.', () => rename(name)))
ipcMain.handle('folders', (_e, toggle?: string) => attempt(FOLDERS_FAILED, async () => {
  if (toggle) folders.togglePin(toggle)
  return folders.list()
}))
ipcMain.handle('add-folder', () => attempt(FOLDERS_FAILED, async () => {
  const { filePaths: [folder] } = await dialog.showOpenDialog(window!, {
    properties: ['openDirectory'], buttonLabel: 'Přidat', defaultPath: settings.read().pdfFolder,
  })
  if (folder) folders.pin(folder)
  return folders.list()
}))
ipcMain.handle('certificates', () => attempt('Certifikáty se nepodařilo načíst.', listCerts))
ipcMain.handle('sign', async (_e, request: SignRequest) => {
  signing = true
  const result = await attempt('Dokument se nepodařilo podepsat.', () => sign(request))
  signing = false
  setImmediate(openPending) // až po odeslání výsledku
  return result
})

ipcMain.handle('logo', (_e, choice?: LogoChoice | 'pick') => attempt('Logo se nepodařilo načíst.', async () => {
  if (choice === 'pick') {
    const path = await pickFile('imageFolder', 'Obrázky', ['png', 'jpg', 'jpeg'])
    if (path) await logos.importImage(path)
  } else if (choice) logos.choose(choice)
  return logos.info()
}))

const updater = createUpdater({
  version: app.getVersion(), packaged: app.isPackaged, dir: join(app.getPath('userData'), 'update'), native, settings, fetch: (url) => net.fetch(url),
  offerDownload: async (version) => {
    const options = {
      message: `Je k dispozici nová verze ${version}`,
      detail: `Aplikace se nemohla aktualizovat sama. Stáhněte novou verzi a ${process.platform === 'darwin' ? 'přesuňte ji do složky Aplikace' : 'spusťte instalátor'}.`,
      buttons: ['Stáhnout', 'Později'], defaultId: 0, cancelId: 1,
    }
    const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
    if (response === 0) void shell.openExternal(`${RELEASES}/latest`)
  },
  onReady: announceUpdate,
})
/** Nová verze může být připravená dřív než okno, proto se volá i po jeho načtení. */
function announceUpdate() {
  if (loaded && updater.readyVersion()) window?.webContents.send('update', updater.readyVersion())
}
ipcMain.on('restart', () => {
  if (signing) return
  updater.restartAfterInstall()
  app.quit()
})

const actions: MenuActions = {
  autoUpdate: updater.enabled,
  setAutoUpdate: updater.setEnabled,
  theme: () => settings.read().theme ?? 'system',
  setTheme: (theme) => {
    settings.update({ theme })
    nativeTheme.themeSource = theme
  },
  command: (command: Command) => window?.webContents.send('command', command),
  share: async (target) => {
    if (!current || sharing) return
    const { path } = current
    sharing = true
    const result = await attempt('Dokument se nepodařilo sdílet.', () => shareFile(native, target, path))
    sharing = false
    const text = result.ok ? result.value : result.error
    if (text) window?.webContents.send('notice', text, result.ok)
  },
}
ipcMain.on('share-menu', () => { if (current) Menu.buildFromTemplate(shareItems(actions.share)).popup({ window }) })
ipcMain.on('close', () => { current = undefined })
ipcMain.on('copy-file', () => actions.share('copy'))
ipcMain.on('state', (_e, state: UiState) => setMenu(state, actions))

/** Soubor od systému počká, dokud se okno nenačte nebo neskončí podepisování. */
async function openFromSystem(path: string) {
  if (!window || !loaded || signing) {
    pendingPath = path
    if (!window && app.isReady()) createWindow()
    return
  }
  window.webContents.send('opened', await attempt(OPEN_FAILED, () => open(path)))
}

function openPending() {
  const path = pendingPath
  pendingPath = undefined
  if (path) void openFromSystem(path)
}

/** Barva okna, než se načte stránka; stejná jako --bg ve style.css. */
const background = () => (nativeTheme.shouldUseDarkColors ? '#1d1f23' : '#f4f5f7')
nativeTheme.on('updated', () => window?.setBackgroundColor(background()))

function createWindow() {
  window = new BrowserWindow({
    width: 1200, height: 860, minWidth: 760, minHeight: 500, title: app.name, backgroundColor: background(),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === AUTHOR) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (e) => e.preventDefault())
  window.webContents.on('did-finish-load', () => {
    loaded = true
    openPending()
    announceUpdate()
  })
  window.on('closed', () => { window = undefined; current = undefined; loaded = false })
  void window.loadURL('app://pdfii/index.html')
}

app.on('open-file', (e, path) => { e.preventDefault(); void openFromSystem(path) })
app.on('window-all-closed', () => app.quit())
app.on('quit', updater.install)
void app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    const file = resolve(rendererDir, `.${decodeURIComponent(new URL(request.url).pathname)}`)
    if (!file.startsWith(rendererDir + sep)) return new Response(null, { status: 403 })
    return net.fetch(pathToFileURL(file).href)
  })
  nativeTheme.themeSource = actions.theme()
  setMenu({ document: false, canSign: false, busy: false }, actions)
  if (!app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), 'build', 'icon.png'))
  createWindow()
  void updater.check()
})
