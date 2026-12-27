import { basename, dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, protocol, screen, shell, type BrowserWindowConstructorOptions } from 'electron'
import type { Command, DraggedTab, LogoChoice, OpenedPdf, Opening, Report, Result, SignRequest, UiState } from '../shared.ts'
import { createCertStore, SigningCancelled } from './certstore/index.ts'
import { isDefaultApp, makeDefaultApp } from './default-app.ts'
import { createDocuments, type OpenFile } from './documents.ts'
import { describeError, UserError } from './errors.ts'
import { createFolders } from './folders.ts'
import { createLogoStore } from './logo.ts'
import { setMenu, shareItems, type MenuActions } from './menu.ts'
import { exists, isFolder, isWritable, renameFile } from './save.ts'
import { createSettings } from './settings.ts'
import { shareFile } from './share.ts'
import { copyName, createSigning, type ListedCert, type Target } from './signing.ts'
import { createTabDrag } from './tab-drag.ts'
import { createUpdater, RELEASES, REPOSITORY } from './update.ts'
import { createWindows, type AppWindow } from './windows.ts'

// Nastavení zůstává ve složce s původním názvem aplikace.
app.setPath('userData', join(app.getPath('appData'), 'pdfii'))

/** Dokumenty zadané při spuštění, na Windows je tak předává systém. */
const startFiles = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => a.toLowerCase().endsWith('.pdf')).map((a) => resolve(a))
// Další spuštění jen předá soubory už běžícímu oknu. Při vývoji by to místo sestavené verze ukázalo nainstalovanou.
if (app.isPackaged && !app.requestSingleInstanceLock({ files: startFiles })) app.exit()

// Bez této obsluhy by Electron ukázal anglické okno s výpisem kódu.
process.on('uncaughtException', (e) => {
  dialog.showErrorBox('Něco se nepovedlo', describeError(e, 'Zkuste to znovu. Pokud to nepomůže, aplikaci ukončete a znovu otevřete.'))
})

const resources = app.isPackaged ? process.resourcesPath : app.getAppPath()
const native = join(resources, 'native')
const assets = join(resources, 'assets')
const settings = createSettings(app.getPath('userData'))
const folders = createFolders(settings)
const logos = createLogoStore(assets, app.getPath('userData'), settings)
const signing = createSigning(assets, createCertStore(native, join(assets, 'ca')), logos)
const rendererDir = join(__dirname, 'renderer')

const OPEN_FAILED = 'Dokument se nepodařilo otevřít.'
const FOLDERS_FAILED = 'Seznam složek se nepodařilo uložit.'

let sharing = false // podržené Ctrl+C by jinak spouštělo jedno kopírování přes druhé
let choosingDefault = false // systém by se ptal víckrát najednou
let signingCerts: ListedCert[] = []

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

const documents = createDocuments<Report>(async ({ bytes }) => {
  try {
    return await signing.inspect(bytes)
  } catch (e) {
    return { allowed: 'none', signatures: [], problem: describeError(e, 'Podpisy v dokumentu se nepodařilo přečíst.') }
  }
})

/** Připraví dokument pro okno. */
const present = ({ path, bytes, version, report }: OpenFile<Report>): OpenedPdf =>
  ({ version, name: basename(path), folder: dirname(path), bytes, ...report })

async function open(path: string): Promise<Opening> {
  const { id, file } = await documents.open(path)
  remember(path)
  return { id, pdf: file && present(file) }
}

let opening = Promise.resolve()
const waiting: (AppWindow | undefined)[] = [] // požadovaná okna dokumentů, které teprve přijdou na řadu
/** Otevře dokumenty jeden po druhém, aby karty zůstaly v pořadí, a každý hned předá oknu. Už otevřený ukáže tam, kde je. */
function openFiles(paths: string[], wanted?: AppWindow): Promise<void> {
  waiting.push(...paths.map(() => wanted))
  opening = opening.then(async () => {
    for (const path of paths) {
      const result = await attempt(`Soubor ${basename(path)} se nepodařilo otevřít.`, () => open(path))
      waiting.shift()
      const target = wanted && !wanted.window.isDestroyed() ? wanted : windows.active() ?? windows.open()
      const owner = result.ok ? windows.owner(result.value.id) ?? target : target
      if (result.ok) {
        owner.documents.add(result.value.id)
        result.value.background = owner === target && waiting.includes(wanted)
      }
      owner.send('opened', result)
      if (owner !== target) owner.show()
    }
  })
  return opening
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

/** Kam uložit podepsaný dokument. Jen pro čtení bývají třeba přílohy otevřené z pošty. */
async function chooseTarget(parent: AppWindow, path: string, copy: boolean): Promise<Target | undefined> {
  const writable = await isWritable(path)
  if (!copy && writable) return { path, replace: true }
  const name = copy ? copyName(path) : basename(path)
  const { canceled, filePath } = await dialog.showSaveDialog(parent.window, {
    title: 'Uložit podepsaný dokument',
    defaultPath: join(writable ? dirname(path) : app.getPath('documents'), name),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  if (canceled || !filePath) return undefined
  // Na přepsání existujícího souboru se uživatele zeptal už dialog.
  return { path: filePath, replace: await exists(filePath) }
}

async function sign(parent: AppWindow, id: number, request: SignRequest): Promise<OpenedPdf | null> {
  const chosen = signingCerts.find((c) => c.id === request.certId)
  if (!chosen) throw new UserError('Certifikát už není dostupný. Zrušte podepisování a začněte znovu.')

  const signed = await documents.sign(id, request.version, async (document) => {
    const target = await chooseTarget(parent, document.path, request.copy)
    if (!target) return null
    const other = await documents.find(target.path)
    if (other !== undefined && other !== id) throw new UserError(`Soubor ${basename(target.path)} je otevřený v jiné kartě. Zavřete ji, nebo zvolte jiný název.`)
    return signing.sign(document, chosen, request.place, target)
  })
  if (!signed) return null
  remember(signed.path)
  return present(signed)
}

/** Přejmenuje otevřený soubor na disku a vrátí jeho nový název. */
async function rename(id: number, name: string): Promise<string> {
  const path = await renameFile(documents.get(id).path, name)
  documents.rename(id, path)
  remember(path)
  return basename(path)
}

/** Dialog začíná v zadané složce, jinak v té, ze které se naposledy vybíralo. */
async function pickFiles(parent: AppWindow, setting: 'pdfFolder' | 'imageFolder', name: string, extensions: string[], folder = settings.read()[setting]): Promise<string[]> {
  const { filePaths } = await dialog.showOpenDialog(parent.window, {
    properties: setting === 'pdfFolder' ? ['openFile', 'multiSelections'] : ['openFile'], filters: [{ name, extensions }], defaultPath: folder,
  })
  if (filePaths.length) settings.remember({ [setting]: dirname(filePaths[0]) })
  return filePaths
}

ipcMain.handle('open-dialog', (e, folder?: string) => attempt(OPEN_FAILED, async () => {
  const parent = windows.of(e)!
  if (folder && !await isFolder(folder)) {
    folders.forget(folder)
    throw new UserError(`Složka ${folder} není dostupná.`)
  }
  await openFiles(await pickFiles(parent, 'pdfFolder', 'PDF', ['pdf'], folder), parent)
}))
ipcMain.on('open-files', (e, paths: string[]) => openFiles(paths, windows.of(e)))
ipcMain.handle('rename', (_e, id: number, name: string) => attempt('Soubor se nepodařilo přejmenovat.', () => rename(id, name)))
ipcMain.handle('folders', (_e, toggle?: string) => attempt(FOLDERS_FAILED, async () => {
  if (toggle) folders.togglePin(toggle)
  return folders.list()
}))
ipcMain.handle('add-folder', (e) => attempt(FOLDERS_FAILED, async () => {
  const { filePaths: [folder] } = await dialog.showOpenDialog(windows.of(e)!.window, {
    properties: ['openDirectory'], buttonLabel: 'Přidat', defaultPath: settings.read().pdfFolder,
  })
  if (folder) folders.pin(folder)
  return folders.list()
}))
ipcMain.handle('certificates', () => attempt('Certifikáty se nepodařilo načíst.', async () => {
  signingCerts = await signing.listCerts()
  return signingCerts.map((c) => c.info)
}))
ipcMain.handle('sign', (e, id: number, request: SignRequest) => attempt('Dokument se nepodařilo podepsat.', () => sign(windows.of(e)!, id, request)))

ipcMain.handle('logo', (e, choice?: LogoChoice | 'pick') => attempt('Logo se nepodařilo načíst.', async () => {
  if (choice === 'pick') {
    const [path] = await pickFiles(windows.of(e)!, 'imageFolder', 'Obrázky', ['png', 'jpg', 'jpeg'])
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
    const parent = windows.active()?.window
    const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
    if (response === 0) void shell.openExternal(`${RELEASES}/latest`)
  },
  onChange: (state) => windows.broadcast('update', state),
})
ipcMain.on('restart', () => {
  if (documents.isSigning()) return
  updater.restartAfterInstall()
  app.quit()
})

/** Podle toho úvodní stránka nabídne nastavení výchozí aplikace. Když to nejde zjistit, nenabídne ho. */
async function announceDefault() {
  if (!app.isPackaged) return
  try {
    windows.broadcast('default-app', await isDefaultApp(native))
  } catch (e) {
    console.error('Výchozí aplikace:', e)
  }
}

const actions: MenuActions = {
  autoUpdate: updater.enabled,
  setAutoUpdate: updater.setEnabled,
  makeDefault: async () => {
    if (choosingDefault) return
    choosingDefault = true
    const result = await attempt('Výchozí aplikaci se nepodařilo nastavit.', () => makeDefaultApp(native, shell.openExternal))
    choosingDefault = false
    windows.active()?.send('notice', result.ok ? result.value : result.error, result.ok)
    void announceDefault()
    if (process.platform === 'win32') windows.active()?.window.once('focus', announceDefault) // vybírá se až v Nastavení
  },
  theme: () => settings.read().theme ?? 'system',
  setTheme: (theme) => {
    settings.update({ theme })
    nativeTheme.themeSource = theme
  },
  command: (command: Command) => windows.active()?.send('command', command),
  share: async (target) => {
    const shown = windows.active()
    const id = shown?.state.document
    if (!shown || id === undefined || sharing) return
    sharing = true
    const result = await attempt('Dokument se nepodařilo sdílet.', async () => shareFile(native, target, documents.get(id).path))
    sharing = false
    const text = result.ok ? result.value : result.error
    if (text) shown.send('notice', text, result.ok)
  },
}
ipcMain.on('share-menu', (e) => Menu.buildFromTemplate(shareItems(actions.share)).popup({ window: windows.of(e)?.window }))
ipcMain.on('copy-file', () => actions.share('copy'))
ipcMain.on('make-default', () => actions.makeDefault())
ipcMain.on('state', (e, state: UiState) => windows.setState(windows.of(e), state))

// --- Okna a karty ------------------------------------------------------------

const windows = createWindows({
  create: createWindow,
  onActive: (state) => setMenu(state, actions),
  onClosed: (ids) => { for (const id of ids) documents.close(id) },
})

ipcMain.on('close', (e, id: number) => {
  documents.close(id)
  windows.remove(windows.of(e), id)
})

function moveTab({ id, view }: DraggedTab, from: AppWindow, to: AppWindow, index?: number) {
  if (!from.documents.has(id)) return // uživatel ji mezitím zavřel
  const result: Result<Opening> = { ok: true, value: { id, pdf: present(documents.get(id)), view, index } }
  from.send('release', id)
  to.send('opened', result)
  to.documents.add(id)
  windows.remove(from, id)
}

const tabDrag = createTabDrag({
  windows: windows.all, cursor: () => screen.getCursorScreenPoint(), add: windows.add, move: moveTab,
  prepare: (size) => windows.prepare({ ...size, show: false }),
})
ipcMain.on('drag-tab', (e, tab: DraggedTab) => {
  const from = windows.of(e)
  if (from) tabDrag.start(from, tab)
})
ipcMain.on('end-tab-drag', (_e, cancelled: boolean) => tabDrag.end(cancelled))

/** Soubory od systému přibudou jako karty v okně, se kterým uživatel pracoval naposledy. */
function openFromSystem(paths: string[]) {
  windows.active()?.show()
  void openFiles(paths)
}

/** Barva okna, než se načte stránka; stejná jako --bg ve style.css. */
const background = () => (nativeTheme.shouldUseDarkColors ? '#1d1f23' : '#f4f5f7')
nativeTheme.on('updated', () => windows.all().forEach((w) => w.window.setBackgroundColor(background())))

function createWindow(options?: BrowserWindowConstructorOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200, height: 860, ...options, minWidth: 760, minHeight: 500, title: app.name, backgroundColor: background(),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === REPOSITORY) void shell.openExternal(url) // odkaz na úvodní stránce
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (e) => e.preventDefault())
  void window.loadURL('app://pdfii/index.html')
  return window
}

app.on('open-file', (e, path) => { e.preventDefault(); openFromSystem([path]) })
app.on('second-instance', (_e, _argv, _folder, data) => openFromSystem((data as { files: string[] }).files))
app.on('window-all-closed', () => app.quit())
app.on('quit', updater.install)
opening = app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    const file = resolve(rendererDir, `.${decodeURIComponent(new URL(request.url).pathname)}`)
    if (!file.startsWith(rendererDir + sep)) return new Response(null, { status: 403 })
    return net.fetch(pathToFileURL(file).href)
  })
  nativeTheme.themeSource = actions.theme()
  if (!app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), 'build', 'icon.png'))
  windows.open()
  void announceDefault()
  void updater.check()
})
void openFiles(startFiles)
