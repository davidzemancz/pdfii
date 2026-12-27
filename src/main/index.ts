import { readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, net, protocol } from 'electron'
import type { CertInfo, OpenedPdf, Result, SignRequest } from '../shared.ts'
import { createCertStore, SigningCancelled, type StoredCert } from './certstore/index.ts'
import { allowsSigning, parseCert } from './pdf/cms.ts'
import { PdfError } from './pdf/incremental.ts'
import { readName } from './pdf/names.ts'
import { signPdf } from './pdf/sign.ts'
import { inspectPdf, type Inspection } from './pdf/verify.ts'

const resources = app.isPackaged ? process.resourcesPath : app.getAppPath()
const store = createCertStore(join(resources, 'native'))
const rendererDir = join(__dirname, 'renderer')

let window: BrowserWindow | undefined
let loaded = false
let signing = false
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
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw new PdfError('Soubor není PDF.')
  let opened: OpenedPdf
  try {
    opened = await present(path, bytes, await inspectPdf(bytes))
  } catch (e) {
    const problem = e instanceof PdfError ? e.message : 'Podpisy v dokumentu se nepodařilo přečíst.'
    opened = { name: basename(path), bytes, allowed: 'none', signatures: [], problem }
  }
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

const samePath = async (a: string, b: string) => {
  const real = (p: string) => realpath(p).catch(() => resolve(p))
  const [x, y] = await Promise.all([real(a), real(b)])
  return x.toLowerCase() === y.toLowerCase()
}

async function sign(request: SignRequest): Promise<OpenedPdf | null> {
  if (!current) throw new PdfError('Není otevřený žádný dokument.')
  const { path, bytes } = current
  const chosen = signingCerts.find((c) => c.id === request.certId)
  if (!chosen) throw new PdfError('Certifikát už v úložišti není.')
  if (!describeCert(chosen).usable) throw new PdfError('Certifikát právě neplatí.')

  const { canceled, filePath } = await dialog.showSaveDialog(window!, {
    title: 'Uložit podepsaný dokument',
    defaultPath: join(dirname(path), `${basename(path, extname(path))}-podepsano.pdf`),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  if (canceled || !filePath) return null
  if (await samePath(filePath, path)) throw new PdfError('Podepsaný dokument uložte pod jiným názvem, originál se nepřepisuje.')

  const signed = await signPdf(bytes, {
    cert: chosen.cert, chain: chosen.chain, place: request.place,
    font: new Uint8Array(await readFile(join(resources, 'assets', 'NotoSans-Regular.ttf'))),
    sign: (data) => store.sign(chosen, data),
  })
  const inspection = await inspectPdf(signed)
  const mine = inspection.signatures.at(-1)
  if (mine?.integrity !== 'ok' || !mine.coversWholeFile) throw new PdfError('Kontrola hotového podpisu selhala, soubor nebyl uložen.')
  await writeFile(filePath, signed)
  current = { path: filePath, bytes: signed }
  return present(filePath, signed, inspection)
}

ipcMain.handle('open-dialog', () => attempt(async () => {
  const { filePaths } = await dialog.showOpenDialog(window!, { properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
  return filePaths[0] ? open(filePaths[0]) : null
}))
ipcMain.handle('open-path', (_e, path: string) => attempt(() => open(path)))
ipcMain.handle('certificates', () => attempt(listCerts))
ipcMain.handle('sign', async (_e, request: SignRequest) => {
  signing = true
  const result = await attempt(() => sign(request))
  signing = false
  setImmediate(openPending) // až po odeslání výsledku
  return result
})

/** Soubor od systému počká, dokud se okno nenačte nebo neskončí podepisování. */
async function openFromSystem(path: string) {
  if (!window || !loaded || signing) {
    pendingPath = path
    if (!window && app.isReady()) createWindow()
    return
  }
  window.webContents.send('opened', await attempt(() => open(path)))
}

function openPending() {
  const path = pendingPath
  pendingPath = undefined
  if (path) void openFromSystem(path)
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
    openPending()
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
