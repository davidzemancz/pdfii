import { X509Certificate } from 'node:crypto'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, net, protocol } from 'electron'
import type { CertInfo, OpenedPdf, Result, SignRequest } from '../shared.ts'
import { createCertStore, SigningCancelled } from './certstore/index.ts'
import { parseCert } from './pdf/cms.ts'
import { PdfError } from './pdf/incremental.ts'
import { readName } from './pdf/names.ts'
import { signPdf } from './pdf/sign.ts'
import { inspectPdf } from './pdf/verify.ts'

const resources = app.isPackaged ? process.resourcesPath : app.getAppPath()
const store = createCertStore(join(resources, 'native'))
const rendererDir = join(__dirname, 'renderer')

let window: BrowserWindow | undefined
let loaded = false
let current: { path: string; bytes: Uint8Array } | undefined
let pendingPath = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => a.toLowerCase().endsWith('.pdf'))

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

async function describe(path: string, bytes: Uint8Array): Promise<OpenedPdf> {
  const base = { name: basename(path), bytes }
  try {
    const { signatures, permission } = await inspectPdf(bytes)
    const trust = async (certs: string[] | undefined, time?: string) =>
      certs?.length ? store.checkTrust(certs, time).catch(() => undefined) : undefined
    const withTrust = await Promise.all(signatures.map(async (s) => {
      const [trusted, timestampTrusted] = await Promise.all([trust(s.certs, s.time), trust(s.timestampCerts, s.time)])
      return { ...s, trusted, timestampTrusted }
    }))
    return { ...base, permission, signatures: withTrust }
  } catch (e) {
    return { ...base, signatures: [], problem: e instanceof PdfError ? e.message : 'Podpisy v dokumentu se nepodařilo přečíst.' }
  }
}

async function open(path: string): Promise<OpenedPdf> {
  const bytes = new Uint8Array(await readFile(path))
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw new PdfError('Soubor není PDF.')
  const opened = await describe(path, bytes)
  current = { path, bytes }
  return opened
}

async function attempt<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), cancelled: e instanceof SigningCancelled }
  }
}

function toInfo(id: string, raw: Uint8Array): CertInfo & { canSign: boolean } {
  const cert = parseCert(raw)
  const usage = cert.extensions?.find((e) => e.extnID === '2.5.29.15')?.parsedValue
  const bits: number = usage ? new Uint8Array(usage.valueBlock.valueHexView)[0] : 0xff
  const now = new Date()
  return {
    id, ...readName(cert.subject), issuer: readName(cert.issuer).name,
    notAfter: cert.notAfter.value.toISOString(),
    usable: now >= cert.notBefore.value && now <= cert.notAfter.value,
    canSign: (bits & 0xc0) !== 0, // digitalSignature nebo nonRepudiation
  }
}

const samePath = async (a: string, b: string) => {
  const real = (p: string) => realpath(p).catch(() => resolve(p))
  const [x, y] = await Promise.all([real(a), real(b)])
  return x.toLowerCase() === y.toLowerCase()
}

async function sign(request: SignRequest): Promise<OpenedPdf | null> {
  if (!current) throw new PdfError('Není otevřený žádný dokument.')
  const { path, bytes } = current
  const chosen = (await store.list()).find((c) => c.id === request.certId)
  if (!chosen) throw new PdfError('Certifikát už v úložišti není.')

  const { canceled, filePath } = await dialog.showSaveDialog(window!, {
    title: 'Uložit podepsaný dokument',
    defaultPath: join(dirname(path), `${basename(path, extname(path))}-podepsano.pdf`),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  if (canceled || !filePath) return null
  if (await samePath(filePath, path)) throw new PdfError('Podepsaný dokument uložte pod jiným názvem, originál se nepřepisuje.')

  const isEc = new X509Certificate(chosen.cert).publicKey.asymmetricKeyType === 'ec'
  const signed = await signPdf(bytes, {
    cert: chosen.cert, chain: chosen.chain, place: request.place,
    font: new Uint8Array(await readFile(join(resources, 'assets', 'NotoSans-Regular.ttf'))),
    sign: (data) => store.sign(chosen.id, data, isEc),
  })
  const opened = await describe(filePath, signed)
  const mine = opened.signatures.at(-1)
  if (mine?.integrity !== 'ok' || !mine.coversWholeFile) throw new PdfError('Kontrola hotového podpisu selhala, soubor nebyl uložen.')
  await writeFile(filePath, signed)
  current = { path: filePath, bytes: signed }
  return opened
}

ipcMain.handle('open-dialog', () => attempt(async () => {
  const { filePaths } = await dialog.showOpenDialog(window!, { properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
  return filePaths[0] ? open(filePaths[0]) : null
}))
ipcMain.handle('open-path', (_e, path: string) => attempt(() => open(path)))
ipcMain.handle('certificates', () => attempt(async () => (await store.list())
  .map((c) => toInfo(c.id, c.cert)).filter((c) => c.canSign)
  .sort((a, b) => Number(b.usable) - Number(a.usable) || b.notAfter.localeCompare(a.notAfter))))
ipcMain.handle('sign', (_e, request: SignRequest) => attempt(() => sign(request)))

async function openFromSystem(path: string) {
  if (!window) { pendingPath = path; if (app.isReady()) createWindow(); return }
  if (!loaded) { pendingPath = path; return }
  window.webContents.send('opened', await attempt(() => open(path)))
}

function createWindow() {
  window = new BrowserWindow({
    width: 1200, height: 860, minWidth: 760, minHeight: 500, title: 'pdfii',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (e) => e.preventDefault())
  window.webContents.on('did-finish-load', () => {
    loaded = true
    const path = pendingPath
    pendingPath = undefined
    if (path) void openFromSystem(path)
  })
  window.on('closed', () => { window = undefined; current = undefined; loaded = false })
  void window.loadURL('app://pdfii/index.html')
}

app.on('open-file', (e, path) => { e.preventDefault(); void openFromSystem(path) })
app.on('window-all-closed', () => app.quit())
void app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    const file = resolve(rendererDir, `.${decodeURIComponent(new URL(request.url).pathname)}`)
    if (!file.startsWith(rendererDir + sep)) return new Response(null, { status: 403 })
    return net.fetch(pathToFileURL(file).href)
  })
  createWindow()
})
