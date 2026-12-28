import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Rectangle } from 'electron'
import { createTabDrag } from '../src/main/tab-drag.ts'
import type { AppWindow } from '../src/main/windows.ts'

const TITLE = 28

/** Okna na obrazovce bez Electronu. `docs` jsou čísla karet v pořadí. */
function screen() {
  const all: AppWindow[] = []
  const log: string[] = []
  const cursor = { x: 0, y: 0 }
  function create(name: string, bounds: Rectangle, docs: number[]) {
    const state = { bounds, opacity: 1, visible: false, destroyed: false }
    const methods = {
      getBounds: () => state.bounds, getNormalBounds: () => state.bounds, setBounds: (b: Rectangle) => { state.bounds = b },
      getContentBounds: () => ({ ...state.bounds, y: state.bounds.y + TITLE, height: state.bounds.height - TITLE }),
      setOpacity: (o: number) => { state.opacity = o }, isVisible: () => state.visible, showInactive: () => { state.visible = true },
      isMinimized: () => false, isFullScreen: () => false, isMaximized: () => false,
      destroy: () => { state.destroyed = true },
    }
    // Zavřené okno v Electronu při každém volání vyhodí chybu.
    const alive = Object.entries(methods).map(([key, method]) => [key, (value: never) => {
      if (state.destroyed) throw new TypeError('Object has been destroyed')
      return method(value)
    }])
    const window = { ...Object.fromEntries(alive), isDestroyed: () => state.destroyed }
    const send = (channel: string) => { log.push(`${name} ${channel}`) }
    return Object.assign({ window, documents: new Set(docs), state: {}, send, show: () => { state.visible = true } } as unknown as AppWindow, { name, shown: state })
  }
  type Fake = ReturnType<typeof create>
  const prepared: Fake[] = []
  const drag = createTabDrag({
    windows: () => all, cursor: () => cursor,
    prepare: (size) => { const w = create('nové', { x: 0, y: 0, ...size }, []); prepared.push(w); return w },
    add: (w) => { all.unshift(w) },
    move({ id }, from, to, index) {
      from.documents.delete(id)
      to.documents.add(id)
      log.push(`${id}: ${(from as Fake).name} > ${(to as Fake).name}${index === undefined ? '' : ` na ${index}`}`)
      if (!from.documents.size) all.splice(all.indexOf(from), 1)
    },
  })
  return {
    all, log, prepared, drag,
    add(name: string, bounds: Rectangle, docs: number[]) { const w = create(name, bounds, docs); all.push(w); return w },
    moveTo(x: number, y: number) { Object.assign(cursor, { x, y }); drag.step() },
  }
}
const size = { width: 800, height: 600 }
const tab = (id: number, index = 0) => ({ id, name: `${id}.pdf`, index, grab: { x: 30, y: 20 }, view: { scale: 1 } })

test('karta vytažená z pruhu se otevře v novém okně pod kurzorem', () => {
  const s = screen()
  const a = s.add('A', { x: 100, y: 100, ...size }, [1, 2])
  s.moveTo(150, 140)
  s.drag.start(a, tab(1))
  s.moveTo(150, 190) // malé přejetí kartu ještě neodtrhne
  assert.equal(s.all.length, 1)
  s.moveTo(300, 400)
  s.moveTo(500, 450)
  s.drag.end(false)
  const [fresh] = s.prepared
  assert.deepEqual([...fresh.documents], [1])
  assert.deepEqual(fresh.shown.bounds, { x: 500 - 14 - 30, y: 450 - TITLE - 20, ...size })
  assert.ok(fresh.shown.visible && fresh.shown.opacity === 1)
  assert.deepEqual([...a.documents], [2])
})

test('přerovnání v pruhu okno nevytvoří a připravené zahodí', () => {
  const s = screen()
  const a = s.add('A', { x: 0, y: 0, ...size }, [1, 2])
  s.moveTo(50, 40)
  s.drag.start(a, tab(1))
  s.moveTo(300, 40)
  s.moveTo(300, 40) // beze změny se nic neposílá
  s.drag.end(false)
  assert.deepEqual(s.log, ['A tab-over'])
  assert.ok(s.prepared[0].shown.destroyed)
  assert.equal(s.all.length, 1)
})

test('puštění nad kartami jiného okna karty sloučí', () => {
  const s = screen()
  const a = s.add('A', { x: 0, y: 0, ...size }, [1])
  const b = s.add('B', { x: 900, y: 0, ...size }, [2])
  s.moveTo(50, 40)
  s.drag.start(a, tab(1)) // jediná karta s sebou bere celé okno
  s.moveTo(200, 300)
  assert.deepEqual(a.shown.bounds, { x: 156, y: 252, ...size })
  s.moveTo(1000, 10) // titulek
  assert.equal(a.shown.opacity, 0)
  s.drag.end(false)
  assert.deepEqual([...b.documents], [2, 1])
  assert.deepEqual(s.all, [b])
  assert.equal(s.prepared.length, 0)
})

test('zakryté okno kartu nepřevezme', () => {
  const s = screen()
  const a = s.add('A', { x: 0, y: 0, ...size }, [1, 2])
  const b = s.add('B', { x: 100, y: 300, ...size }, [3]) // jeho pruh je pod oknem A
  s.moveTo(50, 40)
  s.drag.start(a, tab(1))
  s.moveTo(200, 340)
  s.drag.end(false)
  assert.deepEqual([...b.documents], [3])
  assert.equal(s.all.length, 3)
})

test('zrušené tažení vrátí kartu i okno na původní místo', () => {
  const s = screen()
  const a = s.add('A', { x: 0, y: 0, ...size }, [1, 2])
  s.moveTo(50, 40)
  s.drag.start(a, tab(2, 1))
  s.moveTo(300, 900)
  s.drag.end(true)
  assert.deepEqual(s.log.filter((l) => l.includes('>')), ['2: A > nové', '2: nové > A na 1'])
  assert.deepEqual(s.all, [a])

  a.documents.delete(2)
  s.drag.start(a, tab(1))
  s.moveTo(300, 900)
  s.drag.end(true)
  assert.deepEqual(a.shown.bounds, { x: 0, y: 0, ...size })
})

for (const docs of [[1, 2], [1]]) {
  test(`zavření okna ${docs.length > 1 ? 's víc kartami' : 's jedinou kartou'} tažení ukončí`, () => {
    const s = screen()
    const a = s.add('A', { x: 0, y: 0, ...size }, docs)
    s.moveTo(50, 40)
    s.drag.start(a, tab(1))
    a.shown.destroyed = true
    s.all.length = 0
    s.moveTo(300, 900)
    s.moveTo(300, 950)
    s.drag.end(true)
    assert.ok(s.prepared.every((w) => w.shown.destroyed), 'připravené skryté okno by nedovolilo aplikaci ukončit')
  })
}

test('když zmizí okno, kde tažení začalo, vytažená karta zůstane na místě', () => {
  const s = screen()
  const a = s.add('A', { x: 0, y: 0, ...size }, [1, 2])
  s.moveTo(50, 40)
  s.drag.start(a, tab(2, 1))
  s.moveTo(300, 900)
  a.shown.destroyed = true // zavřená byla i zbývající karta
  s.all.splice(s.all.indexOf(a), 1)
  s.moveTo(400, 950)
  const { bounds } = s.prepared[0].shown
  s.moveTo(600, 990)
  assert.equal(s.prepared[0].shown.bounds, bounds)
  assert.ok(!s.prepared[0].shown.destroyed && s.prepared[0].shown.opacity === 1)
})
