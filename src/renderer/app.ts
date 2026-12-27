import * as pdfjs from 'pdfjs-dist'
import type { Api, CertInfo, LogoChoice, LogoInfo, OpenedPdf, Placement, Result, Signature } from '../shared.ts'
import { findMatches, readText, type Match, type PageText } from './search.ts'

declare const pdfii: Api
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', location.href).href

const STAMP = { width: 200, height: 60 } // velikost podpisu po kliknutí, v bodech PDF
const MIN_STAMP = { width: 60, height: 20 }
const THUMB = { width: 110, height: 160 }

const viewer = $('viewer')
const pagesEl = $('pages')
const thumbsEl = $('thumbs')
let opened: OpenedPdf | undefined
let task: pdfjs.PDFDocumentLoadingTask | undefined
let scale = 1
/** `spans` jsou úseky textu ve vrstvě `text`, ve stejném pořadí jako v pdf.js. `content` je text strany připravený pro hledání. */
interface View { el: HTMLElement; page: pdfjs.PDFPageProxy; viewport: pdfjs.PageViewport; rendering?: pdfjs.RenderTask; text?: HTMLElement; spans?: HTMLElement[]; content?: PageText }
let views: View[] = []
let thumbs: View[] = []
let observer: IntersectionObserver | undefined
let thumbObserver: IntersectionObserver | undefined
let shownPage = -1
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

let toast: ReturnType<typeof setInterval> | undefined

/** Chyba zůstane, dokud ji uživatel nezavře. Oznámení zmizí samo, ale ne když je zrovna v jiné aplikaci. */
function notify(text: string, info = false) {
  clearInterval(toast)
  if (info) toast = setInterval(() => { if (document.hasFocus()) notify('') }, 5000)
  $('message').hidden = !text
  $('message').classList.toggle('info', info)
  $('message').querySelector('span')!.textContent = text
}
$('message').querySelector('button')!.onclick = () => notify('')

const formatTime = (iso: string) => new Date(iso).toLocaleString('cs-CZ', { dateStyle: 'long', timeStyle: 'medium' })
const formatDate = (iso: string) => new Date(iso).toLocaleDateString('cs-CZ')
const formatSize = (bytes: number) => (bytes < 1e6
  ? `${Math.ceil(bytes / 1e3).toLocaleString('cs-CZ')} kB`
  : `${(bytes / 1e6).toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} MB`)
const mac = navigator.platform.startsWith('Mac')

// --- Zobrazení ---------------------------------------------------------------

/** Odstraní stránky. Výsledek počká, až pdf.js uvolní původní dokument. */
function clearPages() {
  observer?.disconnect()
  thumbObserver?.disconnect()
  observer = thumbObserver = undefined // i odpojené by držely strany zavřeného dokumentu v paměti
  ;[...views, ...thumbs].forEach(release)
  views = []
  thumbs = []
  hits = []
  searchRun++
  shownPage = -1
  pagesEl.replaceChildren()
  thumbsEl.replaceChildren()
  return task?.destroy()
}

/** Zobrazí dokument a vrátí ho. Když se mezitím otevřel jiný, nevrátí nic. */
async function render(bytes: Uint8Array, keepScale = false): Promise<pdfjs.PDFDocumentProxy | undefined> {
  await clearPages()
  const base = new URL('.', location.href).href
  // pdf.js si data přesune do workeru, proto kopie.
  const loading = pdfjs.getDocument({
    data: bytes.slice(), cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`, iccUrl: `${base}iccs/`,
  })
  task = loading
  let pdf: pdfjs.PDFDocumentProxy
  let pages: pdfjs.PDFPageProxy[]
  try {
    pdf = await loading.promise
    pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)))
  } catch (e) {
    if (task !== loading) return undefined
    thumbsEl.hidden = $('page-count').hidden = true
    throw e
  }
  if (task !== loading) return undefined
  showThumbs(pages) // před výpočtem měřítka, zabírá místo
  if (!keepScale) scale = clamp(fitScale(pages), 0.25, 1.6)
  views = pages.map((page) => ({ page, el: el('div', '', 'page'), viewport: page.getViewport({ scale }) }))
  pagesEl.append(...views.map((v) => v.el))
  $('page-count').hidden = false
  layout()
  if (!$('find-bar').hidden) void search(false)
  return pdf
}

function setSize({ el, viewport }: View) {
  el.style.width = `${viewport.width}px`
  el.style.height = `${viewport.height}px`
}

/** Náhledy vlevo. U jediné strany by jen zabíraly místo. */
function showThumbs(pages: pdfjs.PDFPageProxy[]) {
  thumbsEl.hidden = pages.length < 2
  if (thumbsEl.hidden) return
  thumbs = pages.map((page, i) => {
    const { width, height } = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(THUMB.width / width, THUMB.height / height) })
    const view: View = { page, viewport, el: el('div', '', 'page') }
    setSize(view)
    const button = el('button')
    button.setAttribute('aria-label', `Strana ${i + 1}`)
    button.append(view.el, String(i + 1))
    button.onclick = () => views[i]?.el.scrollIntoView({ block: 'start' })
    thumbsEl.append(button)
    return view
  })
  thumbObserver = watch(thumbs, thumbsEl)
}

/** Pořadí strany v dané výšce okna, pod koncem dokumentu poslední. */
function pageAt(y: number): number {
  const found = views.findIndex((v) => v.el.getBoundingClientRect().bottom >= y)
  return found < 0 ? views.length - 1 : found
}

/** Ukáže, která strana je uprostřed okna. */
function showPage() {
  if (!views.length) return
  const page = pageAt(viewer.getBoundingClientRect().top + viewer.clientHeight / 2)
  if (page === shownPage) return
  shownPage = page
  $('page-count').textContent = `Strana ${page + 1} z ${views.length}`
  thumbsEl.querySelector('[aria-current]')?.removeAttribute('aria-current')
  const button = thumbs[page]?.el.parentElement
  button?.setAttribute('aria-current', 'page')
  button?.scrollIntoView({ block: 'nearest' })
}
viewer.addEventListener('scroll', showPage)

const fitScale = (pages: pdfjs.PDFPageProxy[]) =>
  (viewer.clientWidth - 40) / Math.max(...pages.map((p) => p.getViewport({ scale: 1 }).width))

/** Nastaví velikost stránek, hotová plátna se zatím jen roztáhnou. */
function resizePages() {
  $('zoom-value').textContent = `${Math.round(scale * 100)} %`
  for (const v of views) {
    v.viewport = v.page.getViewport({ scale })
    setSize(v)
    v.el.style.setProperty('--total-scale-factor', String(scale * v.viewport.userUnit)) // velikost textové vrstvy
  }
  showStamp()
}

function layout() {
  pagesEl.classList.remove('zooming')
  resizePages()
  observer?.disconnect()
  if (jumping) highlight() // během zoomu se na skrytý text posunout nešlo
  observer = watch(views, viewer, (view) => {
    showText(view).catch((e) => console.error('Text strany:', e)) // strana je vidět i bez něj
  })
  showPage()
}

/** Kreslí strany, které jsou v dohledu nebo kousek od něj, ostatní uvolňuje. Po nakreslení strany zavolá `drawn`. */
function watch(list: View[], root: HTMLElement, drawn?: (view: View) => void): IntersectionObserver {
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const view = list.find((v) => v.el === e.target)
      if (!view) continue
      if (e.isIntersecting) void draw(view, drawn)
      else release(view)
    }
  }, { root, rootMargin: '600px' })
  for (const v of list) observer.observe(v.el)
  return observer
}

async function draw(view: View, drawn?: (view: View) => void) {
  view.rendering?.cancel()
  const canvas = document.createElement('canvas')
  const viewport = view.viewport.clone({ scale: view.viewport.scale * devicePixelRatio })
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
  drawn?.(view)
}

/** Přes stranu položí průhledný text, aby šel označit a zvýraznit. Při změně měřítka se přizpůsobí sám. */
async function showText(view: View) {
  if (view.text) return
  const container = view.text = el('div', '', 'textLayer')
  view.el.querySelector('canvas')!.after(container)
  const layer = new pdfjs.TextLayer({ textContentSource: await view.page.getTextContent(), container, viewport: view.viewport })
  await layer.render()
  if (view.text !== container) return // strana mezitím zmizela z dohledu
  view.spans = layer.textDivs
  highlight()
}

/** Stránka mimo dohled: plátno A4 má na jemném displeji kolem 20 MB. */
function release(view: View) {
  view.rendering?.cancel()
  view.rendering = undefined
  const canvas = view.el.querySelector('canvas')
  if (canvas) { canvas.width = canvas.height = 0; canvas.remove() }
  // Označený text musí jít zkopírovat, i když strana odjede z dohledu.
  if (view.text && !getSelection()?.containsNode(view.text, true)) {
    view.text.remove()
    view.text = view.spans = undefined
  }
  view.page.cleanup()
}

let redraw: ReturnType<typeof setTimeout> | undefined

/** Změní měřítko tak, aby bod dokumentu na daném místě okna zůstal, kde je. */
function zoomTo(next: number, clientX?: number, clientY?: number) {
  if (!views.length || drag) return
  const box = viewer.getBoundingClientRect()
  const x = clientX ?? box.left + viewer.clientWidth / 2
  const y = clientY ?? box.top + viewer.clientHeight / 2
  const anchor = views[pageAt(y)].el
  const before = anchor.getBoundingClientRect()
  scale = clamp(next, 0.25, 4)
  pagesEl.classList.add('zooming') // přepočet textu by při každém pohybu brzdil, vrátí se v layout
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
  showName()
  $('info').hidden = true
  $('revision').hidden = true
  listSignatures()
  updateControls()
  const pdf = await render(opened.bytes).catch((e) => {
    notify(e?.name === 'PasswordException' ? 'Dokument je chráněný heslem a nelze ho zobrazit.' : 'Dokument se nepodařilo zobrazit.')
    return undefined
  })
  await showInfo(result.value, pdf)
  return true
}

/** Zavře dokument a vrátí se na úvodní stránku. */
$('close').onclick = () => {
  stopSigning()
  opened = undefined
  void clearPages()
  task = undefined // nedokončené načítání už nic neohlásí
  notify('')
  document.title = 'PDF'
  for (const id of ['file', 'rename', 'page-count', 'thumbs', 'revision']) $(id).hidden = true
  closeSearch() // až po skrytí názvu, přesun kurzoru by potvrdil rozepsané přejmenování
  updateControls()
  pdfii.close()
  void showFolders()
}

// --- Název souboru -----------------------------------------------------------

const fileName = $<HTMLButtonElement>('file')
const nameInput = $<HTMLInputElement>('rename')

function showName() {
  fileName.textContent = opened!.name
  document.title = `${opened!.name} – PDF`
  fileName.hidden = false
  nameInput.hidden = true
}

async function rename() {
  if (nameInput.hidden || busy) return
  const name = nameInput.value.trim()
  const renamed = opened!
  if (!name || name === renamed.name) { showName(); return }
  busy = true // podpis by se uložil pod starým názvem
  updateControls()
  const result = await pdfii.rename(name)
  busy = false
  updateControls()
  if (!result.ok) { notify(result.error); nameInput.focus(); return }
  renamed.name = result.value
  if (opened !== renamed) return // mezitím se otevřel jiný dokument
  notify('')
  showName()
}
fileName.onclick = () => {
  const { name } = opened!
  nameInput.value = name
  fileName.hidden = true
  nameInput.hidden = false
  nameInput.focus()
  nameInput.setSelectionRange(0, name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length) // bez přípony
}
nameInput.onblur = () => { if (document.hasFocus()) void rename() } // přepnutí do jiné aplikace úpravu neukončí
nameInput.onkeydown = (e) => {
  if (e.key === 'Enter') void rename()
  else if (e.key === 'Escape') { e.stopPropagation(); showName() }
}

/** Přizpůsobí ovládací prvky tomu, zda je otevřený dokument a co se s ním děje. */
function updateControls() {
  for (const id of ['close', 'zoom', 'side', 'sizer']) $(id).hidden = !opened
  $('empty').hidden = !!opened
  const canSign = !!opened && opened.allowed !== 'none' && !signing && !busy && !!$('revision').hidden
  $<HTMLButtonElement>('sign').disabled = !canSign
  $<HTMLButtonElement>('share').disabled = !opened || busy
  $<HTMLButtonElement>('find').disabled = !opened
  const state = { document: !!opened, canSign, busy }
  if (JSON.stringify(state) !== sentState) pdfii.setState(state) // každá změna sestaví nabídku znovu
  sentState = JSON.stringify(state)
  $<HTMLButtonElement>('open').disabled = busy
  $<HTMLButtonElement>('close').disabled = busy
  fileName.disabled = busy
  $<HTMLButtonElement>('restart').disabled = busy
  $<HTMLButtonElement>('cancel').disabled = busy
  $<HTMLButtonElement>('confirm').disabled = busy || !selectedCert()?.usable || (visible() && !placed)
}

$('open').onclick = async () => { await show(await pdfii.openDialog()) }
$('share').onclick = () => pdfii.shareMenu()
// Kopírování bez označeného textu vloží do schránky celý soubor.
document.addEventListener('copy', (e) => {
  if (!opened || busy || document.activeElement?.matches('input:not([type=checkbox])') || String(getSelection())) return
  e.preventDefault()
  pdfii.copyFile()
})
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

// --- Hledání -----------------------------------------------------------------

const query = $<HTMLInputElement>('query')
let hits: (Match & { page: number })[] = []
let active = 0 // pořadí právě ukázaného výskytu
let jumping = false // až bude hotový text strany, posune se na výskyt
let searchRun = 0

/** Prohledá celý dokument, začne výskytem na zobrazené straně nebo za ní. */
async function search(jump = true) {
  const run = ++searchRun
  const wanted = query.value.trim()
  const found: typeof hits = []
  let hasText = false
  if (wanted) $('found').textContent = 'Hledám'
  for (const [page, view] of wanted ? views.entries() : []) {
    if (!view.content) {
      const content = await view.page.getTextContent().catch(() => undefined) // vadná strana nezastaví hledání v ostatních
      view.content = readText((content?.items ?? []).filter((item) => 'str' in item))
      if (run !== searchRun) return // mezitím začalo jiné hledání nebo dokument zmizel
    }
    hasText ||= !!view.content.text
    for (const match of findMatches(view.content, wanted)) found.push({ ...match, page })
  }
  hits = found
  active = Math.max(0, hits.findIndex((hit) => hit.page >= shownPage))
  $('found').textContent = !wanted ? '' : hasText ? 'Nenalezeno' : 'V dokumentu není text, zřejmě je naskenovaný'
  $<HTMLButtonElement>('previous').disabled = $<HTMLButtonElement>('next').disabled = !hits.length
  showHit(jump)
}

function showHit(jump = true) {
  const hit = hits[active]
  jumping = jump && !!hit
  if (hit) $('found').textContent = `${active + 1} z ${hits.length}`
  if (jumping && !views[hit.page].spans) views[hit.page].el.scrollIntoView({ block: 'center' }) // text se teprve připraví
  highlight()
}

/** Zvýrazní výskyty na stranách, které už mají text. */
function highlight() {
  const [others, current] = [new Highlight(), new Highlight()]
  hits.forEach(({ page, start, end }, i) => {
    const { spans } = views[page]
    const [from, to] = [spans?.[start.item]?.firstChild, spans?.[end.item]?.firstChild]
    if (!from || !to) return
    const range = new Range()
    range.setStart(from, start.offset)
    range.setEnd(to, end.offset)
    ;(i === active ? current : others).add(range)
    if (i !== active || !jumping || pagesEl.classList.contains('zooming')) return
    jumping = false
    spans![start.item].scrollIntoView({ block: 'center', inline: 'nearest' })
  })
  CSS.highlights.set('hits', others)
  CSS.highlights.set('active-hit', current)
}

function step(by: number) {
  if (!hits.length) return
  active = (active + by + hits.length) % hits.length
  showHit()
}

function closeSearch() {
  searchRun++
  hits = []
  highlight()
  $('find-bar').hidden = true
  viewer.focus()
}

$('find').onclick = () => {
  $('find-bar').hidden = false
  query.focus()
  query.select()
  void search()
}
query.oninput = () => search()
$('find-bar').onkeydown = (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); closeSearch() }
  else if (e.key === 'Enter' && e.target === query) step(e.shiftKey ? -1 : 1)
}
$('previous').onclick = () => step(-1)
$('next').onclick = () => step(1)
$('find-close').onclick = closeSearch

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
      updateControls()
      await render(opened!.bytes.slice(0, s.revisionLength), true).catch(() => notify('Podepsanou verzi se nepodařilo zobrazit.'))
    }
    card.append(old)
  }
  return card
}
$('revision').querySelector('button')!.onclick = async () => {
  $('revision').hidden = true
  updateControls()
  await render(opened!.bytes, true)
}

// --- Vlastnosti dokumentu ----------------------------------------------------

/** Bez `pdf`, třeba u zaheslovaného nebo poškozeného dokumentu, ukáže jen velikost. */
async function showInfo(shown: OpenedPdf, pdf?: pdfjs.PDFDocumentProxy) {
  const data = await pdf?.getMetadata().catch(() => undefined)
  if (opened !== shown) return // mezitím se zavřel nebo se otevřel jiný
  const info = (data?.info ?? {}) as Record<string, string | undefined>
  // Novější dokumenty mívají údaje jen v XMP.
  const fromXmp = (key: string): string => [data?.metadata?.get(key) ?? ''].flat().join(', ')
  const read = (key: string, xmp: string) => (info[key] || fromXmp(xmp)).trim()
  const time = (key: string, xmp: string) => {
    const date = pdfjs.PDFDateString.toDateObject(info[key] ?? '') ?? new Date(fromXmp(xmp).trim())
    return Number.isNaN(date.getTime()) ? '' : formatTime(date.toISOString())
  }
  const rows = [
    ['Název', read('Title', 'dc:title')],
    ['Autor', read('Author', 'dc:creator')],
    ['Předmět', read('Subject', 'dc:description')],
    ['Klíčová slova', read('Keywords', 'pdf:keywords')],
    ['Vytvořeno', time('CreationDate', 'xmp:createdate')],
    ['Upraveno', time('ModDate', 'xmp:modifydate')],
    ['Aplikace', read('Creator', 'xmp:creatortool')],
    ['Tvůrce PDF', read('Producer', 'pdf:producer')],
    ['Verze PDF', info.PDFFormatVersion],
    ['Počet stran', pdf && String(pdf.numPages)],
    ['Velikost', formatSize(shown.bytes.length)],
  ]
  $('info').querySelector('dl')!.replaceChildren(...rows.flatMap(([label, value]) => (value ? [el('dt', label), el('dd', value)] : [])))
  $('info').hidden = false
}

// --- Podepisování ------------------------------------------------------------

const certSelect = $<HTMLSelectElement>('cert')
const selectedCert = () => certs.find((c) => c.id === certSelect.value)
const rememberCert = () => localStorage.setItem('cert', certSelect.value)
const visible = () => $<HTMLInputElement>('visible').checked

$('sign').onclick = async () => {
  const result = await pdfii.certificates()
  if (!result.ok) { notify(result.error); return }
  certs = result.value
  if (!certs.length) {
    notify(`V počítači není žádný certifikát, kterým jde podepisovat. Otevřete soubor s certifikátem (.p12 nebo .pfx) a naimportujte ho ${mac ? 'do Klíčenky' : 'pro aktuálního uživatele do úložiště Osobní'}.`)
    return
  }
  certSelect.replaceChildren(...certs.map((c) => {
    const o = el('option', `${c.name} (${c.usable ? 'do' : 'neplatný,'} ${formatDate(c.notAfter)})`)
    o.value = c.id
    o.disabled = !c.usable
    return o
  }))
  // Když naposledy vybraný certifikát chybí nebo neplatí, zůstane vybraný první platný.
  const last = certs.find((c) => c.usable && c.id === localStorage.getItem('cert'))
  if (last) certSelect.value = last.id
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
  updateControls()
}
certSelect.onchange = () => { rememberCert(); updateForm() }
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
  rememberCert() // i ten, který byl vybraný rovnou
  busy = true
  $('confirm').textContent = 'Podepisuji'
  // Klíčenka se ptá zvlášť na klíč a zvlášť na program; „Povolit“ platí jen jednou.
  if (mac) $('save-info').textContent = 'Pokud se Klíčenka ptá na heslo, zvolte v obou oknech „Vždy povolit“. Příště už se ptát nebude.'
  updateControls()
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
