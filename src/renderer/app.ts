import * as pdfjs from 'pdfjs-dist'
import type { Api, CertInfo, LogoChoice, LogoInfo, OpenedPdf, Placement, Result, Signature } from '../shared.ts'

declare const pdfii: Api
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', location.href).href

const STAMP = { width: 200, height: 60 } // velikost podpisu po kliknutí, v bodech PDF
const MIN_STAMP = { width: 60, height: 20 }

const viewer = $('viewer')
const pagesEl = $('pages')
let opened: OpenedPdf | undefined
let task: pdfjs.PDFDocumentLoadingTask | undefined
let scale = 1
interface View { el: HTMLElement; page: pdfjs.PDFPageProxy; viewport: pdfjs.PageViewport; rendering?: pdfjs.RenderTask }
let views: View[] = []
let observer: IntersectionObserver | undefined
let certs: CertInfo[] = []
let placed: Placement | undefined
let logo: LogoInfo | undefined
let signing = false
let busy = false
let sentState = ''
let drag: AbortController | undefined // probíhající kreslení nebo úprava místa podpisu

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.textContent = text
  e.className = className
  return e
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))

function notify(text: string, info = false) {
  $('message').hidden = !text
  $('message').classList.toggle('info', info)
  $('message').querySelector('span')!.textContent = text
}
$('message').querySelector('button')!.onclick = () => notify('')

const formatTime = (iso: string) => new Date(iso).toLocaleString('cs-CZ', { dateStyle: 'long', timeStyle: 'medium' })
const formatDate = (iso: string) => new Date(iso).toLocaleDateString('cs-CZ')

// --- Zobrazení ---------------------------------------------------------------

async function render(bytes: Uint8Array, keepScale = false) {
  observer?.disconnect()
  views.forEach(release)
  await task?.destroy()
  pagesEl.replaceChildren()
  views = []
  const base = new URL('.', location.href).href
  // pdf.js si data přesune do workeru, proto kopie.
  const loading = pdfjs.getDocument({
    data: bytes.slice(), cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`, iccUrl: `${base}iccs/`,
  })
  task = loading
  let pages: pdfjs.PDFPageProxy[] = []
  try {
    const pdf = await loading.promise
    pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)))
  } catch (e) {
    if (task === loading) throw e
  }
  if (task !== loading) return // mezitím se otevřel jiný dokument
  if (!keepScale) scale = clamp(fitScale(pages), 0.25, 1.6)
  views = pages.map((page) => ({ page, el: el('div', '', 'page'), viewport: page.getViewport({ scale }) }))
  pagesEl.append(...views.map((v) => v.el))
  layout()
}

const fitScale = (pages: pdfjs.PDFPageProxy[]) =>
  (viewer.clientWidth - 40) / Math.max(...pages.map((p) => p.getViewport({ scale: 1 }).width))

/** Nastaví velikost stránek, hotová plátna se zatím jen roztáhnou. */
function resizePages() {
  $('zoom-value').textContent = `${Math.round(scale * 100)} %`
  for (const v of views) {
    v.viewport = v.page.getViewport({ scale })
    v.el.style.width = `${v.viewport.width}px`
    v.el.style.height = `${v.viewport.height}px`
  }
  showStamp()
}

function layout() {
  resizePages()
  observer?.disconnect()
  observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const view = views.find((v) => v.el === e.target)
      if (!view) continue
      if (e.isIntersecting) void draw(view)
      else release(view)
    }
  }, { root: viewer, rootMargin: '600px' })
  for (const v of views) observer.observe(v.el)
}

async function draw(view: View) {
  view.rendering?.cancel()
  const canvas = document.createElement('canvas')
  const viewport = view.page.getViewport({ scale: scale * devicePixelRatio })
  canvas.width = Math.floor(viewport.width)
  canvas.height = Math.floor(viewport.height)
  const rendering = view.page.render({ canvas, viewport })
  view.rendering = rendering
  const failed = await rendering.promise.then(() => false, () => true)
  if (view.rendering !== rendering) return // zrušeno nebo nahrazeno novějším
  view.rendering = undefined
  if (failed) { notify('Stranu se nepodařilo zobrazit.'); return }
  view.el.querySelector('canvas')?.remove()
  view.el.prepend(canvas)
}

/** Stránka mimo dohled: plátno A4 má na jemném displeji kolem 20 MB. */
function release(view: View) {
  view.rendering?.cancel()
  view.rendering = undefined
  const canvas = view.el.querySelector('canvas')
  if (canvas) { canvas.width = canvas.height = 0; canvas.remove() }
  view.page.cleanup()
}

let redraw: ReturnType<typeof setTimeout> | undefined

/** Změní měřítko tak, aby bod dokumentu na daném místě okna zůstal, kde je. */
function zoomTo(next: number, clientX?: number, clientY?: number) {
  if (!views.length || drag) return
  const box = viewer.getBoundingClientRect()
  const x = clientX ?? box.left + viewer.clientWidth / 2
  const y = clientY ?? box.top + viewer.clientHeight / 2
  const { el: anchor } = views.find((v) => v.el.getBoundingClientRect().bottom >= y) ?? views.at(-1)!
  const before = anchor.getBoundingClientRect()
  scale = clamp(next, 0.25, 4)
  resizePages()
  const after = anchor.getBoundingClientRect()
  viewer.scrollLeft += after.left + ((x - before.left) / before.width) * after.width - x
  viewer.scrollTop += after.top + ((y - before.top) / before.height) * after.height - y
  // Ostré překreslení až po skončení gesta.
  clearTimeout(redraw)
  redraw = setTimeout(layout, 120)
}
const zoom = (factor: number) => zoomTo(scale * factor)

// Roztažení prstů na touchpadu hlásí Chromium jako kolečko s klávesou Ctrl.
viewer.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return
  e.preventDefault()
  zoomTo(scale * Math.exp(-clamp(e.deltaY, -25, 25) * 0.01), e.clientX, e.clientY)
}, { passive: false })
$('zoom-in').onclick = () => zoom(1.2)
$('zoom-out').onclick = () => zoom(1 / 1.2)

// --- Otevření ----------------------------------------------------------------

async function show(result: Result<OpenedPdf | null>): Promise<boolean> {
  if (!result.ok) { if (!result.cancelled) notify(result.error); return false }
  if (!result.value) return false
  notify('')
  stopSigning()
  opened = result.value
  $('name').textContent = opened.name
  document.title = `${opened.name} – PDF`
  $('empty').hidden = true
  $('revision').hidden = true
  $('side').hidden = false
  $('sizer').hidden = false
  $('zoom').hidden = false
  listSignatures()
  updateButtons()
  await render(opened.bytes).catch((e) => {
    notify(e?.name === 'PasswordException' ? 'Dokument je chráněný heslem a nelze ho zobrazit.' : 'Dokument se nepodařilo zobrazit.')
  })
  return true
}

function updateButtons() {
  const canSign = !!opened && opened.allowed !== 'none' && !signing && !busy && !!$('revision').hidden
  $<HTMLButtonElement>('sign').disabled = !canSign
  $<HTMLButtonElement>('share').disabled = !opened || busy
  const state = { document: !!opened, canSign, busy }
  if (JSON.stringify(state) !== sentState) pdfii.setState(state) // každá změna sestaví nabídku znovu
  sentState = JSON.stringify(state)
  $<HTMLButtonElement>('open').disabled = busy
  $<HTMLButtonElement>('restart').disabled = busy
  $<HTMLButtonElement>('cancel').disabled = busy
  $<HTMLButtonElement>('confirm').disabled = busy || !selectedCert()?.usable || (visible() && !placed)
}

$('open').onclick = async () => { await show(await pdfii.openDialog()) }
$('share').onclick = () => pdfii.shareMenu()
pdfii.onNotice(notify)
pdfii.onUpdate((version) => {
  $('update').hidden = false
  $('update').querySelector('span')!.textContent = `Je připravená nová verze ${version}. Nainstaluje se po ukončení aplikace.`
})
$('restart').onclick = () => pdfii.restart()
$('later').onclick = () => { $('update').hidden = true }
pdfii.onCommand((command) => {
  if (command !== 'zoom-fit') $(command).click() // ostatní povely mají své tlačítko
  else if (views.length) zoomTo(fitScale(views.map((v) => v.page)))
})
$('choose').onclick = () => $('open').click()
pdfii.onOpened((r) => { void show(r) })
document.addEventListener('dragover', (e) => { e.preventDefault(); viewer.classList.add('drop') })
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) viewer.classList.remove('drop') })
document.addEventListener('drop', async (e) => {
  e.preventDefault()
  viewer.classList.remove('drop')
  const file = e.dataTransfer?.files[0]
  if (file && !busy) await show(await pdfii.openFile(file))
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && signing && !busy) stopSigning()
})

// --- Složky na úvodní stránce ------------------------------------------------

async function showFolders(change = pdfii.folders()) {
  const result = await change
  if (!result.ok) { notify(result.error); return }
  $('recent').hidden = !result.value.recent.length
  for (const list of ['pinned', 'recent'] as const) {
    const folders = result.value[list]
    $(list).querySelector('ul')!.replaceChildren(...folders.map((folder) => folderRow(folder, list === 'pinned')))
  }
}

function folderRow(folder: string, pinned: boolean): Node {
  const row = $<HTMLTemplateElement>('folder').content.cloneNode(true) as DocumentFragment
  const name = folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder
  const [link, path] = row.querySelectorAll('span')
  link.textContent = name
  path.textContent = path.title = folder
  row.querySelector<HTMLButtonElement>('.folder')!.onclick = async () => {
    if (!await show(await pdfii.openDialog(folder))) void showFolders() // nedostupná složka ze seznamu zmizí
  }
  const pin = row.querySelector<HTMLButtonElement>('.pin')!
  pin.title = pinned ? 'Odebrat z oblíbených' : 'Připnout mezi oblíbené'
  pin.setAttribute('aria-label', `${pin.title}: ${name}`)
  pin.onclick = () => showFolders(pdfii.folders(folder))
  return row
}
$('add-folder').onclick = () => showFolders(pdfii.addFolder())
void showFolders()

// --- Podpisy v dokumentu -----------------------------------------------------

function listSignatures() {
  const box = $('signatures')
  box.replaceChildren()
  if (!opened) return
  if (opened.problem) { box.append(el('p', opened.problem, 'muted')); return }
  if (opened.allowed === 'none') box.append(el('p', 'Autor dokument uzamkl, další podpis už přidat nelze.', 'muted'))
  if (!opened.signatures.length) { box.append(el('p', 'Dokument zatím nikdo elektronicky nepodepsal.', 'muted')); return }
  box.append(...opened.signatures.map(signatureCard))
  box.append(el('p', 'Odvolání certifikátů se nekontroluje.', 'muted'))
}

function signatureCard(s: Signature): HTMLElement {
  const card = el('article', '', 'sig')
  card.append(el('h3', s.kind === 'timestamp' ? `Časové razítko: ${s.signer?.name ?? 'neznámé'}` : s.signer?.name ?? 'Neznámý podepisující'))
  if (s.signer?.organization && s.signer.organization !== s.signer.name) card.append(el('div', s.signer.organization))
  if (s.time) card.append(el('div', formatTime(s.time)))
  if (s.issuer) card.append(el('div', `Vydavatel certifikátu: ${s.issuer.name}`, 'muted'))

  const checks = el('ul')
  const add = (level: 'ok' | 'warn' | 'bad', text: string) => checks.append(el('li', text, level))
  if (s.integrity === 'broken') add('bad', `Podpis je porušený. ${s.problem ?? ''}`)
  else if (s.integrity === 'unsupported') add('warn', `Podpis nelze ověřit. ${s.problem ?? ''}`)
  else {
    add('ok', 'Podpis je neporušený, podepsaný obsah se nezměnil')
    if (s.coversWholeFile) add('ok', 'Pokrývá celý dokument')
    else add('warn', 'Po podpisu bylo do dokumentu něco přidáno, třeba další podpis')
    if (s.trusted) add('ok', 'Vydavatel certifikátu je důvěryhodný')
    else add('warn', s.trusted === false ? 'Vydavatel certifikátu není důvěryhodný, totožnost není ověřená' : 'Důvěryhodnost vydavatele certifikátu se nepodařilo zjistit')
    if (s.certValidAtTime === false) add('bad', 'Certifikát v době podpisu neplatil')
    if (s.timeSource === 'timestamp') {
      if (s.timestampTrusted) add('ok', 'Čas potvrzuje časové razítko')
      else add('warn', 'Čas je z časového razítka, ale jeho vydavatel není důvěryhodný')
    }
    else if (s.time) add('warn', 'Čas je z počítače podepisujícího')
    if (s.problem) add('warn', s.problem)
  }
  card.append(checks)

  if (s.page !== undefined) {
    const go = el('button', `Přejít na stranu ${s.page + 1}`, 'link')
    go.onclick = () => views[s.page!]?.el.scrollIntoView({ block: 'center' })
    card.append(go)
  }
  if (s.integrity === 'ok' && !s.coversWholeFile && s.revisionLength) {
    const old = el('button', 'Zobrazit podepsanou verzi', 'link')
    old.style.display = 'block'
    old.onclick = async () => {
      if (busy) return
      stopSigning()
      $('revision').hidden = false
      $('revision').querySelector('span')!.textContent = `Podepsaná verze: ${s.signer?.name ?? 'neznámý podepisující'}`
      updateButtons()
      await render(opened!.bytes.slice(0, s.revisionLength), true).catch(() => notify('Podepsanou verzi se nepodařilo zobrazit.'))
    }
    card.append(old)
  }
  return card
}
$('revision').querySelector('button')!.onclick = async () => {
  $('revision').hidden = true
  updateButtons()
  await render(opened!.bytes, true)
}

// --- Podepisování ------------------------------------------------------------

const certSelect = $<HTMLSelectElement>('cert')
const selectedCert = () => certs.find((c) => c.id === certSelect.value)
const visible = () => $<HTMLInputElement>('visible').checked

$('sign').onclick = async () => {
  const result = await pdfii.certificates()
  if (!result.ok) { notify(result.error); return }
  certs = result.value
  if (!certs.length) { notify('V systému není žádný certifikát se soukromým klíčem. Nejdřív ho naimportujte do Klíčenky (macOS) nebo mezi osobní certifikáty (Windows).'); return }
  certSelect.replaceChildren(...certs.map((c) => {
    const o = el('option', `${c.name} (${c.usable ? 'do' : 'neplatný,'} ${formatDate(c.notAfter)})`)
    o.value = c.id
    o.disabled = !c.usable
    return o
  }))
  const locked = opened!.allowed === 'invisible'
  $<HTMLInputElement>('visible').checked = !locked
  $<HTMLInputElement>('visible').disabled = locked
  await loadLogo()
  signing = true
  $<HTMLInputElement>('copy').checked = false
  $('sign-form').hidden = false
  $('side').scrollTop = 0
  updateForm()
}

function updateForm() {
  const cert = selectedCert()
  $('cert-info').textContent = cert ? [cert.organization, `Vydavatel: ${cert.issuer}`].filter(Boolean).join(' · ') : 'Žádný certifikát právě neplatí.'
  $('hint').textContent = !visible()
    ? opened?.allowed === 'invisible' ? 'Autor dokument uzamkl, přidat lze jen neviditelný podpis.' : 'Neviditelný podpis bude součástí dokumentu, ale na žádné straně se neukáže.'
    : placed ? `Podpis bude na straně ${placed.page + 1}. Tažením ho přesunete, za okraje změníte jeho velikost.` : 'Tažením myší vyznačte v dokumentu místo podpisu.'
  stampName.textContent = cert?.name ?? 'Podpis'
  $('logo-row').hidden = !visible()
  $('save-info').textContent = $<HTMLInputElement>('copy').checked ? 'Název a umístění kopie zvolíte při uložení.' : 'Podepsaný dokument nahradí původní.'
  pagesEl.classList.toggle('placing', signing && visible())
  showStamp()
  updateButtons()
}
certSelect.onchange = updateForm
$('visible').onchange = updateForm
$('copy').onchange = updateForm

function stopSigning() {
  drag?.abort()
  signing = false
  placed = undefined
  $('sign-form').hidden = true
  updateForm()
}
$('cancel').onclick = stopSigning

// Jeden prvek pro celou dobu, při tažení a zoomu se mění jen jeho rozměry.
const stamp = el('div', '', 'stamp')
const stampLogo = el('img')
const stampName = el('span')
const stampBody = el('div', '', 'stamp-body')
stampBody.append(stampLogo, stampName)
stamp.append(stampBody, ...['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'].map((edge) => {
  const handle = el('div', '', `handle ${edge}`)
  handle.dataset.edge = edge
  return handle
}))
stamp.tabIndex = 0
stamp.setAttribute('role', 'group')
stamp.setAttribute('aria-label', 'Místo podpisu. Šipky ho posouvají, se Shiftem mění velikost, Delete ho odstraní.')

interface Box { x: number; y: number; width: number; height: number }

function placeStamp(page: number, { x, y, width, height }: Box) {
  Object.assign(stamp.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
  if (stamp.parentElement !== views[page].el) views[page].el.append(stamp)
}

/** Místo podpisu v bodech obrazovky. */
function stampBox(): Box | undefined {
  const v = placed && views[placed.page]?.viewport
  if (!placed || !v) return undefined
  const [x1, y1] = v.convertToViewportPoint(placed.rect[0], placed.rect[1])
  const [x2, y2] = v.convertToViewportPoint(placed.rect[2], placed.rect[3])
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }
}

function showStamp() {
  const box = stampBox()
  if (signing && visible() && placed && box) placeStamp(placed.page, box)
  else stamp.remove()
}

/** Uloží místo podpisu zadané v bodech obrazovky; vždy zůstane celé na straně. */
function setPlace(page: number, box: Box) {
  const { viewport } = views[page]
  const width = Math.min(viewport.width, box.width)
  const height = Math.min(viewport.height, box.height)
  const x = clamp(box.x, 0, viewport.width - width)
  const y = clamp(box.y, 0, viewport.height - height)
  const [x1, y1] = viewport.convertToPdfPoint(x, y)
  const [x2, y2] = viewport.convertToPdfPoint(x + width, y + height)
  placed = { page, rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)] }
  updateForm()
}

/** Posune strany určené světovými směry (`se` je pravý dolní roh), `move` posune celý obdélník. */
function adjust(box: Box, how: string, dx: number, dy: number, { width, height }: { width: number; height: number }): Box {
  if (how === 'move') return { ...box, x: clamp(box.x + dx, 0, width - box.width), y: clamp(box.y + dy, 0, height - box.height) }
  const minWidth = Math.min(MIN_STAMP.width * scale, box.width)
  const minHeight = Math.min(MIN_STAMP.height * scale, box.height)
  let [left, top, right, bottom] = [box.x, box.y, box.x + box.width, box.y + box.height]
  if (how.includes('w')) left = clamp(left + dx, 0, right - minWidth)
  if (how.includes('e')) right = clamp(right + dx, left + minWidth, width)
  if (how.includes('n')) top = clamp(top + dy, 0, bottom - minHeight)
  if (how.includes('s')) bottom = clamp(bottom + dy, top + minHeight, height)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Tažení mimo podpis kreslí nové místo, kliknutí vloží obvyklou velikost. Hotový podpis se tažením přesouvá, za úchyty mění velikost. */
pagesEl.addEventListener('pointerdown', (down) => {
  if (!signing || !visible() || busy || drag || down.button !== 0) return
  const target = down.target as HTMLElement
  const page = views.findIndex((v) => v.el.contains(target))
  if (page < 0) return
  down.preventDefault()
  const pageEl = views[page].el
  const start = stamp.contains(target) ? stampBox() : undefined
  const how = target.dataset.edge ?? 'move'
  const point = (e: PointerEvent) => {
    const box = pageEl.getBoundingClientRect()
    return [e.clientX - box.left, e.clientY - box.top]
  }
  const [x0, y0] = point(down)
  const boxAt = (e: PointerEvent): Box => {
    const [px, py] = point(e)
    const { viewport } = views[page]
    if (start) return adjust(start, how, px - x0, py - y0, viewport)
    const [x, y] = [clamp(px, 0, viewport.width), clamp(py, 0, viewport.height)]
    return { x: Math.min(x, x0), y: Math.min(y, y0), width: Math.abs(x - x0), height: Math.abs(y - y0) }
  }
  const current = drag = new AbortController()
  current.signal.addEventListener('abort', () => { drag = undefined })
  const on = (type: 'pointermove' | 'pointerup' | 'pointercancel', handler: (e: PointerEvent) => void) =>
    pageEl.addEventListener(type, (e) => { if (e.pointerId === down.pointerId) handler(e) }, { signal: current.signal })
  // Zachycení na uchopeném prvku drží po celou dobu jeho kurzor.
  ;(start ? target : pageEl).setPointerCapture(down.pointerId)
  if (start) stamp.focus({ preventScroll: true })
  on('pointermove', (e) => placeStamp(page, boxAt(e)))
  on('pointercancel', () => { current.abort(); showStamp() })
  on('pointerup', (e) => {
    current.abort()
    let box = boxAt(e)
    if (!start) {
      const click = box.width < 5 && box.height < 5
      const size = click ? STAMP : MIN_STAMP
      if (click) box = { x: x0 - (STAMP.width * scale) / 2, y: y0 - (STAMP.height * scale) / 2, width: 0, height: 0 }
      box.width = Math.max(box.width, size.width * scale)
      box.height = Math.max(box.height, size.height * scale)
    } else if (e.clientX === down.clientX && e.clientY === down.clientY) return
    setPlace(page, box)
  })
})

// Šipky podpis posouvají, se Shiftem mění velikost.
stamp.onkeydown = (e) => {
  const box = stampBox()
  if (!placed || !box || busy || drag) return
  const step = 5 * scale
  const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] ?? [0, 0]
  if (dx || dy) setPlace(placed.page, adjust(box, e.shiftKey ? 'se' : 'move', dx, dy, views[placed.page].viewport))
  else if (e.key === 'Delete' || e.key === 'Backspace') { placed = undefined; updateForm() }
  else return
  e.preventDefault()
}

// --- Logo --------------------------------------------------------------------

const logoSelect = $<HTMLSelectElement>('logo')
async function loadLogo(choice?: LogoChoice | 'pick') {
  const result = await pdfii.logo(choice)
  if (result.ok) logo = result.value
  else notify(result.error)
  $('logo-custom').hidden = !logo?.hasCustom
  logoSelect.value = logo?.choice ?? 'none'
  for (const image of [stampLogo, $<HTMLImageElement>('logo-image')]) {
    image.hidden = !logo?.image
    if (logo?.image) image.src = logo.image
  }
}
logoSelect.onchange = () => loadLogo(logoSelect.value as LogoChoice | 'pick')

$('sign-form').onsubmit = async (e) => {
  e.preventDefault()
  busy = true
  $('confirm').textContent = 'Podepisuji'
  // Klíčenka se ptá zvlášť na klíč a zvlášť na program; „Povolit“ platí jen jednou.
  if (navigator.platform.startsWith('Mac')) $('save-info').textContent = 'Pokud se Klíčenka ptá na heslo, zvolte v obou oknech „Vždy povolit“. Příště už se ptát nebude.'
  updateButtons()
  const result = await pdfii.sign({ certId: certSelect.value, place: visible() ? placed : undefined, copy: $<HTMLInputElement>('copy').checked })
  busy = false
  $('confirm').textContent = 'Podepsat a uložit'
  updateForm()
  if (await show(result) && result.ok && opened === result.value) {
    notify(`Dokument je podepsaný a uložený jako ${opened!.name}.`, true)
    const page = opened!.signatures.at(-1)?.page
    if (page !== undefined) views[page]?.el.scrollIntoView({ block: 'center' })
  }
}

// --- Šířka panelu ------------------------------------------------------------

const sizer = $('sizer')
function resizeSide(width: number) {
  $('side').style.width = `${Math.round(clamp(width, 240, innerWidth * 0.6))}px`
}
resizeSide(Number(localStorage.getItem('sideWidth')) || 320)
sizer.onpointerdown = (e) => { e.preventDefault(); sizer.setPointerCapture(e.pointerId); sizer.classList.add('active') }
sizer.onpointermove = (e) => { if (sizer.hasPointerCapture(e.pointerId)) resizeSide(innerWidth - e.clientX) }
const saveSide = () => localStorage.setItem('sideWidth', String($('side').offsetWidth))
sizer.onlostpointercapture = () => { sizer.classList.remove('active'); saveSide() }
sizer.onkeydown = (e) => {
  const step = { ArrowLeft: 20, ArrowRight: -20 }[e.key]
  if (step) { e.preventDefault(); resizeSide($('side').offsetWidth + step); saveSide() }
}
