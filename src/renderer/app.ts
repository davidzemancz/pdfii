import * as pdfjs from 'pdfjs-dist'
import { MIN_STAMP, STAMP, type Api, type CertInfo, type LogoChoice, type LogoInfo, type OpenedPdf, type Signature, type SignForm, type TabView } from '../shared.ts'
import { formatDate, formatTime, infoRows } from './format.ts'
import { adjust, canvasRatio, clamp, toBox, toPlacement, type Box } from './placement.ts'
import { findMatches, readText, type Match, type PageText } from './search.ts'
import { signatureChecks, signatureTitle } from './signature-status.ts'

declare const pdfii: Api
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', location.href).href

const THUMB = { width: 110, height: 160 }

const viewer = $('viewer')
/**
 * Strana dokumentu; vadná nemá `page`. `spans` jsou úseky textu ve vrstvě `text`, ve stejném pořadí jako v pdf.js.
 * `content` je text strany připravený pro hledání.
 */
interface View { el: HTMLElement; page?: pdfjs.PDFPageProxy; viewport: pdfjs.PageViewport; rendering?: pdfjs.RenderTask; text?: HTMLElement; spans?: HTMLElement[]; content?: PageText }

/** Otevřený dokument a všechno, co si jeho karta pamatuje, když je zobrazená jiná. */
interface Tab {
  id: number
  pdf: OpenedPdf
  /** Obsah se načte, až se karta zobrazí. */
  stale: boolean
  /** Podepsat jde jen dokument, který uživatel celý vidí: `partial` má vadnou stranu, `failed` se nezobrazil vůbec. */
  state: 'loading' | 'shown' | 'partial' | 'failed'
  box: HTMLElement
  label: HTMLButtonElement
  close: HTMLButtonElement
  pages: HTMLElement
  thumbsEl: HTMLElement
  task?: pdfjs.PDFDocumentLoadingTask
  /** Změní se s každým vymazáním stránek; starší načítání tím přestane platit. */
  run: number
  views: View[]
  thumbs: View[]
  observer?: IntersectionObserver
  thumbObserver?: IntersectionObserver
  shownPage: number
  /** Nula znamená, že se dokument při zobrazení přizpůsobí šířce okna. */
  scale: number
  scroll: { left: number; top: number }
  /** Strana s novým podpisem, kterou má karta po načtení ukázat. */
  target?: number
  /** Popis zobrazené starší verze. */
  revision?: string
  info?: HTMLElement[]
  form?: SignForm
  busy?: 'sign' | 'rename'
}
let tabs: Tab[] = []
let tab: Tab | undefined // zobrazená karta, bez ní je vidět úvodní stránka
let windowCount = 1
let certs: CertInfo[] = []
let logo: LogoInfo | undefined
let sentState = ''
let drag: AbortController | undefined // probíhající kreslení nebo úprava místa podpisu

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.textContent = text
  e.className = className
  return e
}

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

const mac = navigator.platform.startsWith('Mac')

// --- Zobrazení ---------------------------------------------------------------

/** Odstraní stránky karty. Výsledek počká, až pdf.js uvolní původní dokument. */
function clearPages(t: Tab) {
  t.run++
  hidePages(t)
  t.views = []
  t.thumbs = []
  t.shownPage = -1
  t.pages.replaceChildren()
  t.thumbsEl.replaceChildren()
  if (t === tab) resetHits()
  const { task } = t
  t.task = undefined
  return task?.destroy()
}

/** Uvolní nakreslené strany, dokument zůstane načtený. */
function hidePages(t: Tab) {
  t.observer?.disconnect()
  t.thumbObserver?.disconnect()
  t.observer = t.thumbObserver = undefined // i odpojené by držely strany zavřeného dokumentu v paměti
  ;[...t.views, ...t.thumbs].forEach(release)
}

/** Strana A4 místo vadné, aby ostatní zůstaly na svých místech. */
const viewportOf = (page: pdfjs.PDFPageProxy | undefined, scale: number) =>
  page?.getViewport({ scale }) ?? { width: 595 * scale, height: 842 * scale, scale, userUnit: 1 } as pdfjs.PageViewport

/** Načte dokument do karty a vrátí ho. Když se karta mezitím zavřela nebo načítá něco jiného, nevrátí nic. */
async function render(t: Tab, bytes: Uint8Array): Promise<pdfjs.PDFDocumentProxy | undefined> {
  const cleared = clearPages(t)
  const { run } = t
  t.state = 'loading'
  await cleared
  if (run !== t.run) return undefined
  const base = new URL('.', location.href).href
  // pdf.js si data přesune do workeru, proto kopie.
  const loading = pdfjs.getDocument({
    data: bytes.slice(), cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`, iccUrl: `${base}iccs/`,
  })
  t.task = loading
  let pdf: pdfjs.PDFDocumentProxy
  let pages: (pdfjs.PDFPageProxy | undefined)[]
  try {
    pdf = await loading.promise
    const results = await Promise.allSettled(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)))
    pages = results.map((result) => (result.status === 'fulfilled' ? result.value : undefined))
    if (!pages.some(Boolean)) throw new Error('Žádnou stranu nejde načíst.')
  } catch (e) {
    if (run !== t.run) return undefined
    t.state = 'failed'
    if (t === tab) $('page-count').hidden = true
    throw e
  }
  if (run !== t.run) return undefined
  createThumbs(t, pages)
  t.views = pages.map((page, i) => {
    const box = el('div', page ? '' : 'Tuto stranu se nepodařilo načíst.', page ? 'page' : 'page missing')
    box.setAttribute('role', 'group')
    box.setAttribute('aria-label', `Strana ${i + 1}`)
    return { page, el: box, viewport: viewportOf(page, t.scale || 1) }
  })
  t.pages.append(...t.views.map((v) => v.el))
  t.state = pages.every(Boolean) ? 'shown' : 'partial'
  if (t === tab) { showPages(t); updateForm() }
  return pdf
}

/** Ukáže načtené strany v místě, kde je uživatel naposledy viděl. */
function showPages(t: Tab) {
  t.thumbsEl.hidden = !t.thumbs.length // před výpočtem měřítka, zabírá místo
  if (!t.views.length) return
  t.scale ||= clamp(fitScale(t.views), 0.25, 1.6)
  $('page-count').hidden = false
  layout()
  t.thumbObserver = watch(t.thumbs, t.thumbsEl)
  if (t.target === undefined) viewer.scrollTo(t.scroll)
  else t.views[t.target]?.el.scrollIntoView({ block: 'center' })
  t.target = undefined
  t.shownPage = -1 // náhled zobrazené strany se má znovu posunout do dohledu
  showPage()
  if (!$('find-bar').hidden) void search(false)
}

function setSize({ el, viewport }: View) {
  el.style.width = `${viewport.width}px`
  el.style.height = `${viewport.height}px`
}

/** Náhledy vlevo. U jediné strany by jen zabíraly místo. */
function createThumbs(t: Tab, pages: (pdfjs.PDFPageProxy | undefined)[]) {
  if (pages.length < 2) return
  t.thumbs = pages.map((page, i) => {
    const { width, height } = viewportOf(page, 1)
    const viewport = viewportOf(page, Math.min(THUMB.width / width, THUMB.height / height))
    const view: View = { page, viewport, el: el('div', '', 'page') }
    setSize(view)
    const button = el('button')
    button.setAttribute('aria-label', `Strana ${i + 1}`)
    button.tabIndex = i ? -1 : 0 // klávesou Tab se jde jen na jeden náhled, mezi ostatními šipkami
    button.append(view.el, String(i + 1))
    button.onclick = () => t.views[i]?.el.scrollIntoView({ block: 'start' })
    t.thumbsEl.append(button)
    return view
  })
}

/** Šipky mezi náhledy přecházejí a rovnou stranu ukážou. */
function moveThumb(t: Tab, e: KeyboardEvent) {
  const buttons = [...t.thumbsEl.children] as HTMLElement[]
  const at = buttons.indexOf(document.activeElement as HTMLElement)
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[e.key]
  if (at < 0 || next === undefined || !buttons[next]) return
  e.preventDefault()
  buttons[next].focus()
  buttons[next].click()
}

/** Pořadí strany v dané výšce okna, pod koncem dokumentu poslední. */
function pageAt(views: View[], y: number): number {
  const found = views.findIndex((v) => v.el.getBoundingClientRect().bottom >= y)
  return found < 0 ? views.length - 1 : found
}

/** Ukáže, která strana je uprostřed okna. */
function showPage() {
  if (!tab?.views.length) return
  const page = pageAt(tab.views, viewer.getBoundingClientRect().top + viewer.clientHeight / 2)
  if (page === tab.shownPage) return
  tab.shownPage = page
  $('page-count').textContent = `Strana ${page + 1} z ${tab.views.length}`
  const previous = tab.thumbsEl.querySelector<HTMLElement>('[aria-current]') ?? tab.thumbsEl.querySelector('button')
  previous?.removeAttribute('aria-current')
  if (previous) previous.tabIndex = -1
  const button = tab.thumbs[page]?.el.parentElement
  button?.setAttribute('aria-current', 'page')
  if (button) button.tabIndex = 0
  button?.scrollIntoView({ block: 'nearest' })
}
viewer.addEventListener('scroll', showPage)

const fitScale = (views: View[]) =>
  (viewer.clientWidth - 40) / Math.max(...views.map((v) => viewportOf(v.page, 1).width))

/** Nastaví velikost stránek, hotová plátna se zatím jen roztáhnou. */
function resizePages({ views, scale }: Tab) {
  for (const v of views) {
    v.viewport = viewportOf(v.page, scale)
    setSize(v)
    v.el.style.setProperty('--total-scale-factor', String(scale * v.viewport.userUnit)) // velikost textové vrstvy
  }
  showStamp()
}

/** Ukončí zvětšování: vrátí textovou vrstvu a nechá viditelné strany nakreslit ostře. Volá se i po načtení stran. */
function layout() {
  if (!tab) return
  tab.pages.classList.remove('zooming')
  resizePages(tab)
  tab.observer?.disconnect()
  if (jumping) highlight() // během zoomu se na skrytý text posunout nešlo
  tab.observer = watch(tab.views, viewer, (view) => {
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
  if (!view.page) return
  view.rendering?.cancel()
  const canvas = document.createElement('canvas')
  const viewport = view.viewport.clone({ scale: view.viewport.scale * canvasRatio(view.viewport, devicePixelRatio) })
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
  if (view.text || !view.page) return
  const container = view.text = el('div', '', 'textLayer')
  view.el.querySelector('canvas')!.after(container)
  const layer = new pdfjs.TextLayer({ textContentSource: await view.page.getTextContent(), container, viewport: view.viewport })
  await layer.render()
  if (view.text !== container) return // strana mezitím zmizela z dohledu
  view.spans = layer.textDivs
  highlight()
}

/** Stránka mimo dohled: plátno A4 má na jemném displeji kolem 20 MB, při velkém zvětšení i přes 100 MB. */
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
  view.page?.cleanup()
}

let redraw: ReturnType<typeof setTimeout> | undefined

/** Změní měřítko tak, aby bod dokumentu na daném místě okna zůstal, kde je. */
function zoomTo(next: number, clientX?: number, clientY?: number) {
  if (!tab?.views.length || drag) return
  const box = viewer.getBoundingClientRect()
  const x = clientX ?? box.left + viewer.clientWidth / 2
  const y = clientY ?? box.top + viewer.clientHeight / 2
  const anchor = tab.views[pageAt(tab.views, y)].el
  const before = anchor.getBoundingClientRect()
  tab.scale = clamp(next, 0.25, 4)
  tab.pages.classList.add('zooming') // přepočet textu by při každém pohybu brzdil, vrátí se v layout
  resizePages(tab)
  const after = anchor.getBoundingClientRect()
  viewer.scrollLeft += after.left + ((x - before.left) / before.width) * after.width - x
  viewer.scrollTop += after.top + ((y - before.top) / before.height) * after.height - y
  // Ostré překreslení až po skončení gesta.
  clearTimeout(redraw)
  redraw = setTimeout(layout, 120)
}
const zoom = (factor: number) => { if (tab) zoomTo(tab.scale * factor) }

// Roztažení prstů na touchpadu hlásí Chromium jako kolečko s klávesou Ctrl.
viewer.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !tab) return
  e.preventDefault()
  zoomTo(tab.scale * Math.exp(-clamp(e.deltaY, -25, 25) * 0.01), e.clientX, e.clientY)
}, { passive: false })

// --- Karty -------------------------------------------------------------------

/** Stav karty s dokumentem, který ještě nebyl vidět. */
const unread = (pdf: OpenedPdf) => ({ pdf, stale: true, state: 'loading' as const, scale: 0, scroll: { left: 0, top: 0 } })

function createTab(id: number, pdf: OpenedPdf, index = tabs.length): Tab {
  const [label, close] = [el('button', '', 'tab-name'), el('button', '×', 'tab-close')]
  const [pages, thumbsEl] = [el('div'), el('nav')]
  pages.id = 'pages' // v okně jsou vždy jen stránky zobrazené karty
  thumbsEl.id = 'thumbs'
  thumbsEl.setAttribute('aria-label', 'Strany')
  thumbsEl.onkeydown = (e) => moveThumb(t, e)
  const box = el('div', '', 'tab')
  const t: Tab = { ...unread(pdf), id, box, label, close, pages, thumbsEl, run: 0, views: [], thumbs: [], shownPage: -1 }
  box.append(label, close)
  box.onauxclick = (e) => { if (e.button === 1) closeTab(t) }
  label.onclick = () => activate(t)
  close.onclick = () => closeTab(t)
  box.onpointerdown = (e) => { if (e.button === 0 && !t.busy && e.target !== close) startTabDrag(t, e) }
  insertTab(t, tabs[index])
  return t
}

/** Zařadí kartu před `next`, jinak na konec. Kartu, která už v okně je, přesune. */
function insertTab(t: Tab, next?: Tab) {
  tabs = tabs.filter((other) => other !== t)
  tabs.splice(next ? tabs.indexOf(next) : tabs.length, 0, t)
  $('tabs').insertBefore(t.box, next?.box ?? null)
}

/** Dá kartě nový obsah dokumentu. Načte se, až se karta zobrazí. */
function replacePdf(t: Tab, pdf: OpenedPdf) {
  if (t === tab) drag?.abort()
  Object.assign(t, { ...unread(pdf), target: undefined, revision: undefined, info: undefined, form: undefined })
}

/** Zapamatuje si, které místo dokumentu je právě vidět. */
function saveScroll() {
  if (tab && !tab.stale) tab.scroll = { left: viewer.scrollLeft, top: viewer.scrollTop }
}

/** Zobrazí kartu, bez ní úvodní stránku. */
function activate(next?: Tab) {
  if (next && next === tab && !next.stale) return
  if (tab) {
    drag?.abort()
    saveScroll()
    tab.pages.remove()
    tab.thumbsEl.remove()
    hidePages(tab)
  }
  tab = next
  clearTimeout(redraw)
  resetHits()
  $('page-count').hidden = true
  if (tab) {
    viewer.before(tab.thumbsEl)
    viewer.append(tab.pages)
  }
  showName()
  listSignatures()
  showInfo()
  updateForm()
  if (!tab) {
    closeSearch() // až po skrytí názvu, přesun kurzoru by potvrdil rozepsané přejmenování
    void showFolders()
    return
  }
  viewer.focus({ focusVisible: false }) // klávesy hned posouvají dokument
  tab.box.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (tab.stale) void load(tab)
  else showPages(tab)
}

function activateNext(by: number) {
  if (tab) activate(tabs[(tabs.indexOf(tab) + by + tabs.length) % tabs.length])
}

function closeTab(t: Tab) {
  if (t.busy) return // podpis nebo přejmenování musí nejdřív doběhnout
  removeTab(t)
  pdfii.close(t.id)
}

function removeTab(t: Tab) {
  const index = tabs.indexOf(t)
  tabs = tabs.filter((other) => other !== t)
  t.box.remove()
  if (!tabs.length) notify('') // jinak se může týkat jiné karty
  if (t === tab) activate(tabs[index] ?? tabs[index - 1])
  else updateControls()
  void clearPages(t)
}
$('close').onclick = () => { if (tab) closeTab(tab) }
$('tabs').onwheel = (e) => { $('tabs').scrollLeft += e.deltaY } // obyčejná myš do strany posouvat neumí

async function load(t: Tab) {
  const { pdf } = t
  t.stale = false
  t.thumbsEl.hidden = true
  const rendering = render(t, pdf.bytes)
  const { run } = t
  updateControls() // dokud se nenačte, podepsat nejde
  const loaded = await rendering.catch((e) => {
    const failure = el('p', e?.name === 'PasswordException' ? 'Dokument je chráněný heslem a nelze ho zobrazit.' : 'Dokument se nepodařilo zobrazit.')
    failure.id = 'failure'
    t.pages.append(failure)
    updateForm()
    return undefined
  })
  if (run !== t.run) return // mezitím se zobrazila jiná verze, bez té by zbyla z vlastností jen velikost
  const info = await readInfo(pdf, loaded)
  if (t.pdf !== pdf) return // mezitím se podepsal nebo se načetla jeho nová verze
  t.info = info
  if (t === tab) showInfo()
}

pdfii.onOpened((result) => {
  if (!result.ok) { notify(result.error); return }
  const { id, pdf, view, index, background } = result.value
  const known = tabs.find((t) => t.id === id)
  if (known && pdf) replacePdf(known, pdf)
  const opened = known ?? (pdf && createTab(id, pdf, index ?? ghostIndex()))
  ghost.remove()
  if (!opened) return
  if (view) void restoreView(opened, view)
  if (background && tab && tab !== opened) updateControls()
  else activate(opened)
})

// Karty jde tažením přerovnat, přesunout do jiného okna nebo vytáhnout do nového. Polohu kurzoru sleduje
// hlavní proces, protože okna o sobě navzájem nevědí. Okno, kde tažení začalo, jen ohlásí začátek a konec.
function startTabDrag(t: Tab, down: PointerEvent) {
  const controller = new AbortController()
  const on = <K extends keyof WindowEventMap>(type: K, handler: (e: WindowEventMap[K]) => void) =>
    window.addEventListener(type, handler, { signal: controller.signal, capture: true })
  const index = tabs.indexOf(t)
  let dragging = false
  const finish = (cancelled: boolean) => {
    controller.abort()
    if (!dragging) return
    if (cancelled && tabs.includes(t)) insertTab(t, tabs.filter((other) => other !== t)[index])
    pdfii.endTabDrag(cancelled)
  }
  on('pointermove', (e) => {
    if (dragging || Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return
    dragging = true
    document.body.setPointerCapture(down.pointerId) // i mimo okno a po odebrání karty
    if (t === tab) saveScroll()
    const { left } = t.box.getBoundingClientRect()
    const { scale, scroll, form } = t
    pdfii.dragTab({
      id: t.id, name: t.pdf.name, index, grab: { x: down.clientX - left, y: down.clientY },
      view: t.revision ? { scale } : { scale, scroll, form }, // jiné okno ukáže současnou verzi, ne tu starší
    })
  })
  on('pointerup', () => finish(false))
  on('pointercancel', () => finish(true))
  on('keydown', (e) => {
    if (e.key !== 'Escape' || !dragging) return
    e.stopPropagation()
    finish(true)
  })
}

const ghost = el('div', '', 'tab ghost') // karta z jiného okna, dokud ji uživatel nepustí
const ghostIndex = () => (ghost.isConnected ? [...$('tabs').children].indexOf(ghost) : undefined)

pdfii.onTabOver(({ id, name, x }) => {
  const own = tabs.find((t) => t.id === id)
  const others = tabs.filter((t) => t !== own)
  const next = others.find(({ box }) => { const { left, width } = box.getBoundingClientRect(); return x < left + width / 2 })
  if (!own) {
    ghost.textContent = name
    $('tabs').insertBefore(ghost, next?.box ?? null)
  } else if (tabs[tabs.indexOf(own) + 1] !== next) insertTab(own, next)
})
pdfii.onTabLeave(() => ghost.remove())

pdfii.onRelease((id) => {
  const t = tabs.find((other) => other.id === id)
  if (t) removeTab(t)
})

/** Vrátí kartě z jiného okna její zobrazení. Měřítko a posun hned, než se zobrazí; rozepsaný podpis až po načtení certifikátů. */
async function restoreView(t: Tab, { scale, scroll, form }: TabView) {
  t.scale = scale
  if (scroll) t.scroll = scroll
  if (!form || !await prepareSigning() || t.busy || t.revision) return
  t.form ??= form
  updateForm()
}

pdfii.onWindows((count) => {
  windowCount = count
  updateControls()
})

// --- Název souboru -----------------------------------------------------------

const fileName = $<HTMLButtonElement>('file')
const nameInput = $<HTMLInputElement>('rename')

function showName() {
  fileName.textContent = tab?.pdf.name ?? ''
  document.title = tab ? `${tab.pdf.name} – PDF` : 'PDF'
  fileName.hidden = !tab
  nameInput.hidden = true
}

async function rename() {
  if (nameInput.hidden || !tab || tab.busy) return
  const t = tab
  const name = nameInput.value.trim()
  if (!name || name === t.pdf.name) { showName(); return }
  t.busy = 'rename' // podpis by se uložil pod starým názvem
  updateControls()
  const result = await pdfii.rename(t.id, name)
  t.busy = undefined
  if (result.ok) t.pdf.name = result.value
  updateControls()
  if (!result.ok) {
    notify(result.error)
    if (t === tab) nameInput.focus()
  } else if (t === tab) {
    notify('')
    showName()
  }
}
fileName.onclick = () => {
  const { name } = tab!.pdf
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

/** Přizpůsobí ovládací prvky tomu, které dokumenty jsou otevřené a co se s nimi děje. */
function updateControls() {
  $('tabs').hidden = !tabs.length || (tabs.length < 2 && windowCount < 2) // jediná karta jde přetáhnout do jiného okna
  for (const t of tabs) {
    if (t.label.textContent !== t.pdf.name) t.label.textContent = t.pdf.name
    t.label.title = `${t.pdf.name}\n${t.pdf.folder}`
    t.close.setAttribute('aria-label', `Zavřít ${t.pdf.name}`)
    t.close.disabled = !!t.busy
    if (t === tab) t.label.setAttribute('aria-current', 'page')
    else t.label.removeAttribute('aria-current')
  }
  const busy = !!tab?.busy
  for (const id of ['close', 'side', 'sizer']) $(id).hidden = !tab
  $('empty').hidden = !!tab
  $('revision').hidden = !tab?.revision
  $('revision').querySelector('span')!.textContent = tab?.revision ?? ''
  const canSign = !!tab && tab.pdf.allowed !== 'none' && !tab.pdf.problem && tab.state === 'shown' && !tab.form && !busy && !tab.revision && !preparing
  $<HTMLButtonElement>('sign').disabled = !canSign
  $('sign').title = tab?.state === 'partial' ? 'Podepsat jde jen dokument, který se celý zobrazil.' : ''
  $('sign').lastChild!.textContent = preparing ? 'Načítám certifikáty' : 'Podepsat'
  $<HTMLButtonElement>('share').disabled = !tab || busy
  $<HTMLButtonElement>('find').disabled = !tab
  const state = { document: tab?.id, several: tabs.length > 1, canSign, busy }
  if (JSON.stringify(state) !== sentState) pdfii.setState(state) // každá změna sestaví nabídku znovu
  sentState = JSON.stringify(state)
  $<HTMLButtonElement>('close').disabled = busy
  fileName.disabled = busy
  $<HTMLButtonElement>('restart').disabled = tabs.some((t) => t.busy)
  $<HTMLButtonElement>('cancel').disabled = busy
  $<HTMLButtonElement>('confirm').disabled = tabs.some((t) => t.busy) || !selectedCert()?.usable || tab?.state !== 'shown' || (visible() && !tab?.form?.placed)
}

async function openDialog(folder?: string) {
  notify('')
  const result = await pdfii.openDialog(folder)
  if (!result.ok) notify(result.error)
}
$('open').onclick = () => openDialog()
$('share').onclick = () => pdfii.shareMenu()
// Kopírování bez označeného textu vloží do schránky celý soubor.
document.addEventListener('copy', (e) => {
  if (!tab || tab.busy || document.activeElement?.matches('input:not([type=checkbox])') || String(getSelection())) return
  e.preventDefault()
  pdfii.copyFile()
})
pdfii.onNotice(notify)
pdfii.onUpdate((update) => {
  $('update').hidden = !update?.ready
  $('downloading').hidden = !update || update.ready
  if (!update) return
  const { version, percent } = update
  $('update').querySelector('span')!.textContent = `Je připravená nová verze ${version}. Nainstaluje se po ukončení aplikace.`
  $('downloading').textContent = `Stahuje se nová verze ${version}${percent === undefined ? '' : `, ${percent}\u00a0%`}`
})
pdfii.onDefaultApp((isDefault) => { $('make-default').hidden = isDefault })
$('make-default').onclick = () => pdfii.makeDefault()
$('restart').onclick = () => pdfii.restart()
$('later').onclick = () => { $('update').hidden = true }
pdfii.onCommand((command) => {
  if (command === 'next-tab') activateNext(1)
  else if (command === 'previous-tab') activateNext(-1)
  else if (command === 'zoom-in') zoom(1.2)
  else if (command === 'zoom-out') zoom(1 / 1.2)
  else if (command === 'zoom-fit') { if (tab?.views.length) zoomTo(fitScale(tab.views)) }
  else $(command).click() // ostatní povely mají své tlačítko
})
$('choose').onclick = () => $('open').click()
document.addEventListener('dragover', (e) => { e.preventDefault(); viewer.classList.add('drop') })
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) viewer.classList.remove('drop') })
document.addEventListener('drop', (e) => {
  e.preventDefault()
  viewer.classList.remove('drop')
  const files = [...e.dataTransfer?.files ?? []]
  if (files.length) { notify(''); pdfii.openFiles(files) }
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && tab?.form && !tab.busy) stopSigning(tab)
})

// --- Hledání -----------------------------------------------------------------

const query = $<HTMLInputElement>('query')
let hits: (Match & { page: number })[] = []
let active = 0 // pořadí právě ukázaného výskytu
let jumping = false // až bude hotový text strany, posune se na výskyt
let searchRun = 0

/** Zapomene výskyty; patřily ke stránkám, které už nejsou vidět. */
function resetHits() {
  searchRun++
  hits = []
  $('found').textContent = ''
  $<HTMLButtonElement>('previous').disabled = $<HTMLButtonElement>('next').disabled = true
  highlight()
}

/** Prohledá celý dokument, začne výskytem na zobrazené straně nebo za ní. */
async function search(jump = true) {
  const run = ++searchRun
  const wanted = query.value.trim()
  const { views, shownPage } = tab ?? { views: [], shownPage: -1 }
  const found: typeof hits = []
  let hasText = false
  if (wanted) $('found').textContent = 'Hledám'
  for (const [page, view] of wanted ? views.entries() : []) {
    if (!view.content) {
      const content = await view.page?.getTextContent().catch(() => undefined) // vadná strana nezastaví hledání v ostatních
      view.content = readText((content?.items ?? []).filter((item) => 'str' in item))
      if (run !== searchRun) return // mezitím začalo jiné hledání nebo dokument zmizel
    }
    hasText ||= !!view.content.text
    for (const match of findMatches(view.content, wanted)) found.push({ ...match, page })
  }
  hits = found
  active = Math.max(0, hits.findIndex((hit) => hit.page >= shownPage))
  $('found').textContent = !wanted || !views.length ? '' : hasText ? 'Nenalezeno' : 'V dokumentu není text, zřejmě je naskenovaný'
  $<HTMLButtonElement>('previous').disabled = $<HTMLButtonElement>('next').disabled = !hits.length
  showHit(jump)
}

function showHit(jump = true) {
  const hit = hits[active]
  const views = tab?.views ?? []
  jumping = jump && !!hit
  if (hit) $('found').textContent = `${active + 1} z ${hits.length}`
  if (jumping && !views[hit.page].spans) views[hit.page].el.scrollIntoView({ block: 'center' }) // text se teprve připraví
  highlight()
}

/** Zvýrazní výskyty na stranách, které už mají text. Na ten právě hledaný se i posune, jakmile je kam (`jumping`). */
function highlight() {
  const [others, current] = [new Highlight(), new Highlight()]
  hits.forEach(({ page, start, end }, i) => {
    const spans = tab?.views[page].spans
    const [from, to] = [spans?.[start.item]?.firstChild, spans?.[end.item]?.firstChild]
    if (!from || !to) return
    const range = new Range()
    range.setStart(from, start.offset)
    range.setEnd(to, end.offset)
    ;(i === active ? current : others).add(range)
    if (i !== active || !jumping || tab?.pages.classList.contains('zooming')) return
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
  resetHits()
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
    await openDialog(folder)
    if (!tab) void showFolders() // nedostupná složka ze seznamu zmizí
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
  if (!tab) return
  const { problem, allowed, signatures } = tab.pdf
  if (problem) { box.append(el('p', problem, 'muted')); return }
  if (allowed === 'none') box.append(el('p', 'Autor dokument uzamkl, další podpis už přidat nelze.', 'muted'))
  if (!signatures.length) { box.append(el('p', 'Dokument zatím nikdo elektronicky nepodepsal.', 'muted')); return }
  box.append(...signatures.map(signatureCard))
  box.append(el('p', 'Odvolání certifikátů se nekontroluje.', 'muted'))
}

function signatureCard(s: Signature): HTMLElement {
  const card = el('article', '', 'sig')
  const { title, claim } = signatureTitle(s)
  card.append(el('h3', title))
  if (claim) card.append(el('div', claim, 'muted'))
  if (s.signer?.organization && s.signer.organization !== s.signer.name) card.append(el('div', s.signer.organization))
  if (s.time) card.append(s.issuer ? el('div', formatTime(s.time)) : el('div', `Uvedený čas: ${formatTime(s.time)}`, 'muted'))
  if (s.issuer) card.append(el('div', `Vydavatel certifikátu: ${s.issuer.name}`, 'muted'))

  const checks = el('ul')
  checks.append(...signatureChecks(s).map(({ level, text }) => el('li', text, level)))
  card.append(checks)

  if (s.page !== undefined) {
    const go = el('button', `Přejít na stranu ${s.page + 1}`, 'link')
    go.onclick = () => tab?.views[s.page!]?.el.scrollIntoView({ block: 'center' })
    card.append(go)
  }
  if (s.integrity === 'ok' && !s.coversWholeFile && s.revisionLength) {
    const old = el('button', 'Zobrazit podepsanou verzi', 'link')
    old.style.display = 'block'
    old.onclick = async () => {
      if (!tab || tab.busy) return
      tab.revision = `Podepsaná verze: ${s.signer?.name ?? 'neznámý podepisující'}`
      tab.scroll = { left: 0, top: 0 }
      stopSigning(tab)
      await render(tab, tab.pdf.bytes.slice(0, s.revisionLength)).catch(() => notify('Podepsanou verzi se nepodařilo zobrazit.'))
    }
    card.append(old)
  }
  return card
}
$('revision').querySelector('button')!.onclick = async () => {
  if (!tab) return
  tab.revision = undefined
  tab.scroll = { left: 0, top: 0 }
  updateControls()
  await load(tab)
}

// --- Vlastnosti dokumentu ----------------------------------------------------

/** Bez `pdf`, třeba u zaheslovaného nebo poškozeného dokumentu, vrátí jen velikost. */
async function readInfo({ bytes }: OpenedPdf, pdf?: pdfjs.PDFDocumentProxy): Promise<HTMLElement[]> {
  const data = await pdf?.getMetadata().catch(() => undefined)
  const rows = infoRows(bytes.length, {
    info: data?.info as Record<string, unknown> | undefined, xmp: (key) => data?.metadata?.get(key),
    parseDate: (value) => pdfjs.PDFDateString.toDateObject(value), pages: pdf?.numPages,
  })
  return rows.flatMap(([label, value]) => [el('dt', label), el('dd', value)])
}

function showInfo() {
  $('info').hidden = !tab?.info
  $('info').querySelector('dl')!.replaceChildren(...tab?.info ?? [])
}

// --- Podepisování ------------------------------------------------------------

const certSelect = $<HTMLSelectElement>('cert')
const selectedCert = () => certs.find((c) => c.id === certSelect.value)
const rememberCert = () => localStorage.setItem('cert', certSelect.value)
const visible = () => !!tab?.form?.visible
let preparing = false // čeká se na seznam certifikátů, systém na něj může potřebovat i několik sekund

/** Načte certifikáty a logo do formuláře. Když není čím podepsat, řekne to a vrátí false. */
async function prepareSigning(): Promise<boolean> {
  const result = await pdfii.certificates()
  if (!result.ok) { notify(result.error); return false }
  certs = result.value
  if (!certs.length) {
    notify(`V počítači není žádný certifikát, kterým jde podepisovat. Otevřete soubor s certifikátem (.p12 nebo .pfx) a naimportujte ho ${mac ? 'do Klíčenky' : 'pro aktuálního uživatele do úložiště Osobní'}.`)
    return false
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
  await loadLogo()
  return true
}

$('sign').onclick = async () => {
  const t = tab!
  if (preparing) return
  preparing = true
  updateControls()
  const ready = await prepareSigning()
  preparing = false
  updateControls()
  if (!ready || t.stale || t.busy || t.revision || t.state !== 'shown') return // mezitím se s dokumentem začalo dít něco jiného
  t.form ??= { visible: t.pdf.allowed !== 'invisible', copy: false }
  updateForm()
  if (t !== tab) return
  $('side').scrollTop = 0
  certSelect.focus({ preventScroll: true })
}

/** Ukáže rozepsané podepisování zobrazené karty. */
function updateForm() {
  const cert = selectedCert()
  const form = tab?.form
  const locked = tab?.pdf.allowed === 'invisible'
  const waiting = tabs.some((t) => t !== tab && t.busy === 'sign')
  $('sign-form').hidden = !form
  $<HTMLInputElement>('visible').checked = visible()
  $<HTMLInputElement>('visible').disabled = locked
  $<HTMLInputElement>('copy').checked = !!form?.copy
  $('cert-info').textContent = cert ? [cert.organization, `Vydavatel: ${cert.issuer}`].filter(Boolean).join(' · ') : 'Žádný certifikát právě neplatí.'
  $('hint').textContent = !visible()
    ? locked ? 'Autor dokument uzamkl, přidat lze jen neviditelný podpis.' : 'Neviditelný podpis bude součástí dokumentu, ale na žádné straně se neukáže.'
    : form?.placed ? `Podpis bude na straně ${form.placed.page + 1}. Tažením ho přesunete, za okraje změníte jeho velikost.` : 'Klikněte do dokumentu na místo podpisu, nebo ho vyznačte tažením.'
  stampName.textContent = cert?.name ?? 'Podpis'
  $('logo-row').hidden = !visible()
  $('place').hidden = !visible() || !!form?.placed
  // Klíčenka se ptá zvlášť na klíč a zvlášť na program; „Povolit“ platí jen jednou.
  $('save-info').textContent = tab?.busy === 'sign' && mac ? 'Pokud se Klíčenka ptá na heslo, zvolte v obou oknech „Vždy povolit“. Příště už se ptát nebude.'
    : waiting ? 'Podepsat půjde, až se dokončí podpis v jiné kartě.'
    : form?.copy ? 'Název a umístění kopie zvolíte při uložení.' : 'Podepsaný dokument nahradí původní.'
  $('confirm').textContent = tab?.busy === 'sign' ? 'Podepisuji' : 'Podepsat a uložit'
  tab?.pages.classList.toggle('placing', visible())
  showStamp()
  updateControls()
}
certSelect.onchange = () => { rememberCert(); updateForm() }
for (const id of ['visible', 'copy'] as const) {
  $(id).onchange = () => {
    if (tab?.form) tab.form[id] = $<HTMLInputElement>(id).checked
    updateForm()
  }
}

function stopSigning(t: Tab) {
  if (t === tab) drag?.abort()
  t.form = undefined
  updateForm()
}
$('cancel').onclick = () => { if (tab) stopSigning(tab) }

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

function placeStamp({ el: page }: View, { x, y, width, height }: Box) {
  Object.assign(stamp.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
  if (stamp.parentElement !== page) page.append(stamp)
}

/** Místo podpisu v bodech obrazovky. */
function stampBox(): Box | undefined {
  const placed = tab?.form?.placed
  const v = placed && tab?.views[placed.page]?.viewport
  return placed && v && toBox(placed, v)
}

function showStamp() {
  const box = stampBox()
  if (visible() && box) placeStamp(tab!.views[tab!.form!.placed!.page], box)
  else stamp.remove()
}

/** Uloží místo podpisu zadané v bodech obrazovky. */
function setPlace(page: number, box: Box) {
  if (!tab?.form) return
  tab.form.placed = toPlacement(page, box, tab.views[page].viewport)
  updateForm()
}

/** Umístí podpis bez myši: obvyklá velikost dole uprostřed zobrazené strany, šipkami ho jde posunout. */
$('place').onclick = () => {
  if (!tab?.form || !tab.views.length || tab.busy) return
  const page = Math.max(0, tab.shownPage)
  const { width, height, scale } = tab.views[page].viewport
  const size = { width: STAMP.width * scale, height: STAMP.height * scale }
  setPlace(page, { x: (width - size.width) / 2, y: height - size.height - 40 * scale, ...size })
  stamp.scrollIntoView({ block: 'nearest' })
  stamp.focus({ preventScroll: true })
}

/** Tažení mimo podpis kreslí nové místo, kliknutí vloží obvyklou velikost. Hotový podpis se tažením přesouvá, za úchyty mění velikost. */
viewer.addEventListener('pointerdown', (down) => {
  if (!tab || !visible() || tab.busy || drag || down.button !== 0) return
  const { views, scale } = tab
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
  on('pointermove', (e) => placeStamp(views[page], boxAt(e)))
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
  const placed = tab?.form?.placed
  if (!tab || !placed || !box || tab.busy || drag) return
  const step = 5 * tab.scale
  const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] ?? [0, 0]
  if (dx || dy) setPlace(placed.page, adjust(box, e.shiftKey ? 'se' : 'move', dx, dy, tab.views[placed.page].viewport))
  else if (e.key === 'Delete' || e.key === 'Backspace') { tab.form!.placed = undefined; updateForm() }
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
  const t = tab
  if (!t?.form || tabs.some((other) => other.busy)) return
  const { visible, copy, placed } = t.form
  rememberCert() // i ten, který byl vybraný rovnou
  t.busy = 'sign'
  updateForm()
  const result = await pdfii.sign(t.id, { version: t.pdf.version, certId: certSelect.value, place: visible ? placed : undefined, copy })
  t.busy = undefined
  if (result.ok && result.value) {
    // Mezitím mohla přibýt nebo se zobrazit jiná karta, podpis ale patří té, kde vznikl.
    const { scale } = t
    if (t === tab) saveScroll()
    const { scroll } = t
    replacePdf(t, result.value)
    Object.assign(t, { scale, scroll }) // dokument vypadá stejně, uživatel zůstane, kde byl
    t.target = result.value.signatures.at(-1)?.page // na neviditelný podpis se posouvat nemá kam
    if (t === tab) activate(t)
    notify(`Dokument je podepsaný a uložený jako ${t.pdf.name}.`, true)
  } else if (!result.ok && !result.cancelled) notify(t === tab ? result.error : `${t.pdf.name}: ${result.error}`)
  updateForm()
}

// --- Šířka panelu ------------------------------------------------------------

const sizer = $('sizer')
function resizeSide(width: number) {
  const [min, max] = [240, Math.round(innerWidth * 0.6)]
  const now = Math.round(clamp(width, min, max))
  $('side').style.width = `${now}px`
  for (const [name, value] of Object.entries({ min, max, now })) sizer.setAttribute(`aria-value${name}`, String(value))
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
