import * as pdfjs from 'pdfjs-dist'
import type { Api, CertInfo, OpenedPdf, Placement, Result, Signature } from '../shared.ts'

declare const pdfii: Api
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', location.href).href

const STAMP = { width: 200, height: 60 } // velikost podpisu v bodech PDF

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
let signing = false
let busy = false

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.textContent = text
  e.className = className
  return e
}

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
  if (!keepScale) {
    const width = Math.max(...pages.map((p) => p.getViewport({ scale: 1 }).width))
    scale = Math.min(1.6, Math.max(0.4, (viewer.clientWidth - 40) / width))
  }
  views = pages.map((page) => ({ page, el: el('div', '', 'page'), viewport: page.getViewport({ scale }) }))
  pagesEl.append(...views.map((v) => v.el))
  layout()
}

function layout() {
  observer?.disconnect()
  $('zoom-value').textContent = `${Math.round(scale * 100)} %`
  observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const view = views.find((v) => v.el === e.target)
      if (!view) continue
      if (e.isIntersecting) void draw(view)
      else release(view)
    }
  }, { root: viewer, rootMargin: '600px' })
  for (const v of views) {
    v.viewport = v.page.getViewport({ scale })
    v.el.style.width = `${v.viewport.width}px`
    v.el.style.height = `${v.viewport.height}px`
    observer.observe(v.el)
  }
  showStamp()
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
  if (failed) { notify('Stránku se nepodařilo vykreslit.'); return }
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

function zoom(factor: number) {
  const ratio = viewer.scrollTop / viewer.scrollHeight
  scale = Math.min(4, Math.max(0.25, scale * factor))
  layout()
  viewer.scrollTop = ratio * viewer.scrollHeight
}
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
  document.title = `${opened.name} – pdfii`
  $('empty').hidden = true
  $('revision').hidden = true
  $('side').hidden = false
  $('zoom').hidden = false
  listSignatures()
  updateButtons()
  await render(opened.bytes).catch((e) => {
    notify(e?.name === 'PasswordException' ? 'Dokument je chráněný heslem a nelze ho zobrazit.' : 'Dokument se nepodařilo zobrazit.')
  })
  return true
}

function updateButtons() {
  $<HTMLButtonElement>('sign').disabled = !opened || opened.allowed === 'none' || signing || busy || !$('revision').hidden
  $<HTMLButtonElement>('open').disabled = busy
  $<HTMLButtonElement>('cancel').disabled = busy
  $<HTMLButtonElement>('confirm').disabled = busy || !selectedCert()?.usable || (visible() && !placed)
}

$('open').onclick = async () => { await show(await pdfii.openDialog()) }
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
  if (!(e.metaKey || e.ctrlKey)) { if (e.key === 'Escape' && signing && !busy) stopSigning(); return }
  if (e.key === 'o') { e.preventDefault(); if (!busy) $('open').click() }
  if (!opened) return
  if (e.key === '+' || e.key === '=') { e.preventDefault(); zoom(1.2) }
  if (e.key === '-') { e.preventDefault(); zoom(1 / 1.2) }
})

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
  if (s.issuer) card.append(el('div', `Certifikát vydal: ${s.issuer.name}`, 'muted'))

  const checks = el('ul')
  const add = (level: 'ok' | 'warn' | 'bad', text: string) => checks.append(el('li', text, level))
  if (s.integrity === 'broken') add('bad', `Podpis neplatí. ${s.problem ?? ''}`)
  else if (s.integrity === 'unsupported') add('warn', `Nelze ověřit. ${s.problem ?? ''}`)
  else {
    add('ok', 'Podpis sedí, podepsaný obsah se nezměnil')
    if (s.coversWholeFile) add('ok', 'Pokrývá celý dokument')
    else add('warn', 'Po podpisu bylo do souboru něco přidáno, třeba další podpis')
    if (s.trusted) add('ok', 'Vydavateli certifikátu systém důvěřuje')
    else add('warn', s.trusted === false ? 'Systém vydavatele certifikátu nezná, totožnost není ověřená' : 'Důvěryhodnost vydavatele se nepodařilo zjistit')
    if (s.certValidAtTime === false) add('bad', 'Certifikát v době podpisu neplatil')
    if (s.timeSource === 'timestamp') {
      if (s.timestampTrusted) add('ok', 'Čas potvrzuje časové razítko')
      else add('warn', 'Čas je z časového razítka, ale jeho vydavatel není ověřený')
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
    const old = el('button', 'Zobrazit verzi, která byla podepsána', 'link')
    old.style.display = 'block'
    old.onclick = async () => {
      if (busy) return
      stopSigning()
      $('revision').hidden = false
      $('revision').querySelector('span')!.textContent = `Verze, kterou podepsal(a) ${s.signer?.name ?? 'neznámý podepisující'}`
      updateButtons()
      await render(opened!.bytes.slice(0, s.revisionLength), true).catch(() => notify('Tuto verzi se nepodařilo zobrazit.'))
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
  signing = true
  $('sign-form').hidden = false
  $('side').scrollTop = 0
  updateForm()
}

function updateForm() {
  const cert = selectedCert()
  $('cert-info').textContent = cert ? [cert.organization, `Vydal: ${cert.issuer}`].filter(Boolean).join(' · ') : 'Žádný certifikát právě neplatí.'
  $('hint').textContent = !visible()
    ? opened?.allowed === 'invisible' ? 'Autor dokument uzamkl, přidat lze jen neviditelný podpis.' : 'Podpis bude v souboru, ale na stránce nebude vidět.'
    : placed ? `Podpis bude na straně ${placed.page + 1}. Kliknutím jinam ho přesunete.` : 'Klikněte v dokumentu na místo, kam podpis patří.'
  pagesEl.classList.toggle('placing', signing && visible())
  showStamp()
  updateButtons()
}
certSelect.onchange = updateForm
$('visible').onchange = updateForm

function stopSigning() {
  signing = false
  placed = undefined
  $('sign-form').hidden = true
  updateForm()
}
$('cancel').onclick = stopSigning

/** Obdélník podpisu na obrazovce, vystředěný na kurzor a celý uvnitř stránky. */
function stampAt(e: MouseEvent) {
  const page = views.findIndex((v) => v.el.contains(e.target as Node))
  if (page < 0) return undefined
  const { el: pageEl, viewport } = views[page]
  const box = pageEl.getBoundingClientRect()
  const width = Math.min(STAMP.width * scale, viewport.width)
  const height = Math.min(STAMP.height * scale, viewport.height)
  const x = Math.max(0, Math.min(e.clientX - box.left - width / 2, viewport.width - width))
  const y = Math.max(0, Math.min(e.clientY - box.top - height / 2, viewport.height - height))
  return { page, x, y, width, height }
}

function stampElement(page: number, x: number, y: number, width: number, height: number, ghost: boolean) {
  const s = el('div', 'Podpis', ghost ? 'stamp ghost' : 'stamp')
  Object.assign(s.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
  views[page].el.append(s)
}
const removeStamps = (selector: string) => pagesEl.querySelectorAll(selector).forEach((s) => s.remove())

function showStamp() {
  removeStamps('.stamp')
  if (!signing || !visible() || !placed) return
  const v = views[placed.page]?.viewport
  if (!v) return
  const [x1, y1] = v.convertToViewportPoint(placed.rect[0], placed.rect[1])
  const [x2, y2] = v.convertToViewportPoint(placed.rect[2], placed.rect[3])
  stampElement(placed.page, Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1), false)
}

pagesEl.addEventListener('mousemove', (e) => {
  if (!signing || !visible() || busy) return
  removeStamps('.ghost')
  const s = stampAt(e)
  if (s) stampElement(s.page, s.x, s.y, s.width, s.height, true)
})
pagesEl.addEventListener('mouseleave', () => removeStamps('.ghost'))
pagesEl.addEventListener('click', (e) => {
  if (!signing || !visible() || busy) return
  const s = stampAt(e)
  if (!s) return
  const v = views[s.page].viewport
  const [x1, y1] = v.convertToPdfPoint(s.x, s.y)
  const [x2, y2] = v.convertToPdfPoint(s.x + s.width, s.y + s.height)
  placed = { page: s.page, rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)] }
  updateForm()
})

$('sign-form').onsubmit = async (e) => {
  e.preventDefault()
  busy = true
  $('confirm').textContent = 'Podepisuji…'
  updateButtons()
  const result = await pdfii.sign({ certId: certSelect.value, place: visible() ? placed : undefined })
  busy = false
  $('confirm').textContent = 'Podepsat a uložit…'
  updateButtons()
  if (await show(result) && result.ok && opened === result.value) {
    notify(`Podepsáno a uloženo jako ${opened!.name}.`, true)
    const page = opened!.signatures.at(-1)?.page
    if (page !== undefined) views[page]?.el.scrollIntoView({ block: 'center' })
  }
}
