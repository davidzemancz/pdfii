import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Opening, Result } from '../src/shared.ts'
import { createOpener } from '../src/main/opening.ts'
import type { AppWindow } from '../src/main/windows.ts'

type Sent = [channel: string, message: string, background?: boolean]

/** Okno, které si zprávy jen zapisuje. */
function window(...documents: number[]) {
  const sent: Sent[] = []
  let shown = 0
  const state = { destroyed: false }
  const w = {
    window: { isDestroyed: () => state.destroyed }, documents: new Set(documents), show() { shown++ },
    send(channel: string, value: Result<Opening> | string) {
      if (typeof value === 'string') sent.push([channel, value])
      else sent.push(value.ok ? [channel, String(value.value.id), value.value.background] : [channel, value.error])
    },
  } as unknown as AppWindow
  return Object.assign(w, { sent, state, shows: () => shown })
}

/** Názvem souboru je číslo dokumentu; `ready` určí, kdy bude načtený. */
function opener(windows: ReturnType<typeof window>[], ready: Record<string, Promise<unknown>> = {}) {
  return createOpener({
    patience: 20,
    async open(path) { await ready[path]; if (path === 'chyba') throw new Error('x'); return { id: Number(path) } },
    attempt: (failure, work) => work().then((value) => ({ ok: true, value }), () => ({ ok: false, error: failure })),
    windows: {
      active: () => windows.find((w) => !w.state.destroyed), owner: (id) => windows.find((w) => w.documents.has(id)),
      open: () => { const w = window(); windows.push(w); return w },
    },
  })
}

test('dokumenty přijdou v pořadí a zobrazí se až poslední', async () => {
  const w = window()
  const { openFiles } = opener([w], { 1: new Promise((resolve) => setTimeout(resolve, 5)) })
  await Promise.all([openFiles(['1', 'chyba', '2'], w), openFiles(['3'], w)])
  assert.deepEqual(w.sent, [['opened', '1', true], ['opened', 'Soubor chyba se nepodařilo otevřít.'], ['opened', '2', true], ['opened', '3', false]])
  assert.deepEqual([...w.documents], [1, 2, 3])
})

test('dokument otevřený v jiném okně se ukáže tam', async () => {
  const [a, b] = [window(), window(5)]
  await opener([a, b]).openFiles(['5'], a)
  assert.deepEqual([a.sent, b.sent, b.shows()], [[], [['opened', '5', false]], 1])
})

test('když se požadované okno mezitím zavře, dokument převezme jiné nebo nové', async () => {
  const [a, b] = [window(), window()]
  const windows = [a, b]
  const { openFiles } = opener(windows)
  a.state.destroyed = true
  await openFiles(['1'], a)
  assert.deepEqual(b.sent, [['opened', '1', false]])
  b.state.destroyed = true
  await openFiles(['2'], a)
  assert.deepEqual(windows[2].sent, [['opened', '2', false]])
})

test('pomalý soubor nezdrží ostatní, uživatel se to dozví a karta přibude později', async () => {
  const w = window()
  const { promise, resolve } = Promise.withResolvers<void>()
  const { openFiles } = opener([w], { 1: promise })
  await openFiles(['1', '2'], w)
  assert.deepEqual(w.sent, [['notice', 'Soubor 1 se načítá déle než obvykle. Otevře se, až bude připravený.'], ['opened', '2', false]])
  resolve()
  await new Promise((done) => setTimeout(done, 5))
  assert.deepEqual(w.sent.at(-1), ['opened', '1', true])
})

test('fronta začne, až je aplikace připravená', async () => {
  const w = window()
  const { openFiles, after } = opener([w])
  const { promise, resolve } = Promise.withResolvers<void>()
  after(promise)
  const done = openFiles(['1'])
  await new Promise((later) => setTimeout(later, 5))
  assert.deepEqual(w.sent, [])
  resolve()
  await done
  assert.equal(w.sent.length, 1)
})
