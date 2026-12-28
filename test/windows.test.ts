import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { UiState } from '../src/shared.ts'
import { createWindows, type AppWindow } from '../src/main/windows.ts'

const state = (document?: number): UiState => ({ document, several: false, canSign: false, busy: false })

/** Okna bez Electronu; zavřené okno při každém volání vyhodí chybu jako to opravdové. */
function create() {
  const log: string[] = []
  const closable = { value: true }
  let count = 0
  const windows = createWindows({
    create() {
      const name = `okno ${++count}`
      let dead = false
      const alive = () => { if (dead) throw new TypeError('Object has been destroyed') }
      const webContents = Object.assign(new EventEmitter(), {
        send(channel: string, ...args: unknown[]) { alive(); log.push(`${name} ${channel} ${args.join(' ')}`.trim()) },
        reload() { alive(); log.push(`${name} načíst znovu`) },
      })
      const events = new EventEmitter()
      return Object.assign(events, {
        webContents, isDestroyed: () => dead, isMinimized: () => { alive(); return false },
        show() { alive(); events.emit('focus') },
        close() {
          alive()
          let prevented = false
          events.emit('close', { preventDefault() { prevented = true } })
          if (prevented) return
          dead = true
          events.emit('closed')
        },
      }) as never
    },
    onActive: (s) => { log.push(`aktivní ${s.document ?? '-'}`) },
    onClosed: (ids) => { log.push(`zavřeno ${[...ids].join(',')}`) },
    canClose: () => closable.value,
    onCrash: (w, again) => { log.push(`pád${again ? ' znovu' : ''}`); w.send('opened', 9) },
  })
  /** Stránka okna se načetla. */
  const load = async (w: AppWindow) => { w.window.webContents.emit('did-finish-load'); await Promise.resolve() }
  const sent = (channel: string) => log.filter((line) => line.includes(` ${channel}`))
  return { windows, log, load, sent, closable }
}

test('zprávy počkají, až se stránka okna načte, a zavřenému oknu se neposílají', async () => {
  const { windows, load, sent } = create()
  const w = windows.open()
  w.send('opened', 1)
  assert.deepEqual(sent('opened'), [])
  await load(w)
  assert.deepEqual(sent('opened'), ['okno 1 opened 1'])
  w.send('opened', 2)
  w.window.close()
  await Promise.resolve()
  assert.deepEqual(sent('opened'), ['okno 1 opened 1'])
})

test('nové okno se dozví, co naposledy dostala všechna ostatní', async () => {
  const { windows, load, sent } = create()
  windows.broadcast('update', 'a')
  windows.broadcast('update', 'b')
  await load(windows.open())
  assert.deepEqual(sent('update'), ['okno 1 update b'])
})

test('aktivní je naposledy použité okno a po zavření to předchozí', () => {
  const { windows, log } = create()
  const [a, b] = [windows.open(), windows.open()]
  assert.equal(windows.active(), b)
  a.show()
  assert.equal(windows.active(), a)
  windows.setState(b, state(7))
  assert.ok(!log.includes('aktivní 7'), 'nabídka patří aktivnímu oknu')
  a.window.close()
  assert.equal(windows.active(), b)
  assert.ok(log.includes('aktivní 7'))
})

test('okno bez karet se zavře, poslední zůstane; zavření okna zavře i jeho dokumenty', () => {
  const { windows, log } = create()
  const [a, b] = [windows.open(), windows.open()]
  a.documents.add(1).add(2)
  b.documents.add(3)
  assert.equal(windows.owner(3), b)
  windows.remove(b, 3)
  assert.ok(b.window.isDestroyed())
  assert.equal(windows.owner(3), undefined)
  windows.remove(a, 1)
  windows.remove(a, 2)
  assert.ok(!a.window.isDestroyed())
  windows.remove(undefined, 1)
  a.documents.add(5)
  a.window.close()
  assert.ok(log.includes('zavřeno 5'))
})

test('okno, které se zavřít nesmí, zůstane', () => {
  const { windows, closable } = create()
  const w = windows.open()
  closable.value = false
  w.window.close()
  assert.equal(windows.active(), w)
  closable.value = true
  w.window.close()
  assert.equal(windows.active(), undefined)
})

test('spadlá stránka se načte znovu a dostane všechno, co potřebuje', async () => {
  const { windows, log, load, sent } = create()
  const w = windows.open()
  windows.broadcast('update', 'a')
  await load(w)
  log.length = 0
  w.window.webContents.emit('render-process-gone')
  assert.deepEqual(log, ['okno 1 načíst znovu', 'pád'])
  await load(w)
  assert.deepEqual([sent('update'), sent('opened')], [['okno 1 update a'], ['okno 1 opened 9']])
  w.window.webContents.emit('render-process-gone')
  assert.ok(log.includes('pád znovu'))
})
