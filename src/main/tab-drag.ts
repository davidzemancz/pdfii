// Tažení karet mezi okny. Kartu, která opustí pruh karet, hned převezme nové okno a to pak sleduje kurzor.
// Přetahování z HTML se nehodí: macOS oznámí jeho konec, až když se obrázek karty vrátí zpátky na místo.
import type { Point, Rectangle, Size } from 'electron'
import type { DraggedTab } from '../shared.ts'
import type { AppWindow } from './windows.ts'

const STRIP = 44 // výška pruhu karet, #tabs ve style.css
const SLACK = 40 // o kolik ho kurzor může přejet, než se karta odtrhne
const INSET = 14 // první karta od levého okraje okna, také podle #tabs

const contains = ({ x, y, width, height }: Rectangle, point: Point) =>
  point.x >= x && point.x < x + width && point.y >= y && point.y < y + height

interface TabDragOptions {
  /** Okna aplikace, první je navrchu. */
  windows(): AppWindow[]
  cursor(): Point
  /** Připraví skryté okno. Do aplikace patří až po `add`. */
  prepare(size: Size): AppWindow
  add(w: AppWindow): void
  /** Přestěhuje kartu, prázdné okno zavře. Bez `index` se zařadí tam, kde ji cílové okno ukazuje. */
  move(tab: DraggedTab, from: AppWindow, to: AppWindow, index?: number): void
}

interface Drag {
  tab: DraggedTab
  origin: AppWindow
  /** Umístění okna `origin` před tažením; nové okno bude stejně velké. */
  bounds: Rectangle
  /** Okno, které kartu převzalo a sleduje kurzor. S jedinou kartou je to rovnou `origin`. */
  carried?: AppWindow
  /** Okno, nad jehož pruhem karet je kurzor. */
  over?: AppWindow
  /** Poloha, kterou to okno zná. */
  x?: number
  spare?: AppWindow
  timer: ReturnType<typeof setInterval>
}

export function createTabDrag({ windows, cursor, prepare, add, move }: TabDragOptions) {
  let drag: Drag | undefined

  /** Okno, nad jehož pruhem karet nebo titulkem je kurzor. Zakrytá okna se nepočítají. */
  function stripAt({ carried, over }: Drag, point: Point): AppWindow | undefined {
    const top = windows().find((w) => w !== carried && !w.window.isMinimized() && contains(w.window.getBounds(), point))
    return top && point.y < top.window.getContentBounds().y + STRIP + (top === over ? SLACK : 0) ? top : undefined
  }

  /** Některé z oken během tažení zmizelo, třeba ho uživatel zavřel klávesami. */
  const isLost = ({ origin, carried }: Drag) => [origin, carried].some((w) => w?.window.isDestroyed())

  /** Tažení skončí tam, kde zrovna je. Potřeba, když zmizí okno, které by jeho konec ohlásilo, nebo samotná karta. */
  function abandon({ carried, over, spare, timer }: Drag) {
    clearInterval(timer)
    drag = undefined
    over?.send('tab-leave')
    if (spare && !spare.window.isDestroyed()) spare.window.destroy()
    if (carried && !carried.window.isDestroyed()) {
      carried.window.setOpacity(1)
      carried.show()
    }
  }

  /** Posune kartu za kurzorem. Volá se pravidelně během tažení a naposledy při jeho konci. */
  function step() {
    if (!drag) return
    if (isLost(drag)) { abandon(drag); return }
    const { tab, origin, bounds: { width, height } } = drag
    const point = cursor()
    const over = stripAt(drag, point)
    if (over !== drag.over) {
      drag.over?.send('tab-leave')
      drag.over = over
      drag.x = undefined
    }
    if (over) {
      drag.carried?.window.setOpacity(0) // zakrývalo by pruh; skryté okno by přestalo dostávat události myši
      const x = point.x - over.window.getContentBounds().x
      if (x !== drag.x) over.send('tab-over', { id: tab.id, name: tab.name, x })
      drag.x = x
      return
    }
    if (!drag.carried) {
      if (origin.window.isFullScreen()) return
      const carried = drag.carried = drag.spare!
      drag.spare = undefined
      add(carried)
      move(tab, origin, carried)
    }
    const { window } = drag.carried
    const title = window.getContentBounds().y - window.getBounds().y
    window.setBounds({ x: Math.round(point.x - INSET - tab.grab.x), y: Math.round(point.y - title - tab.grab.y), width, height })
    window.setOpacity(1)
    if (!window.isVisible()) window.showInactive() // klávesy i myš dál patří oknu, ve kterém tažení začalo
  }

  return {
    step,
    start(origin: AppWindow, tab: DraggedTab) {
      if (drag) return
      const single = origin.documents.size < 2
      if (single && origin.window.isFullScreen()) return
      const bounds = origin.window.getNormalBounds()
      if (single && origin.window.isMaximized()) origin.window.unmaximize()
      drag = {
        tab, origin, bounds, timer: setInterval(step, 16),
        // Okno se připraví předem, aby při odtržení karty nebylo na co čekat.
        ...(single ? { carried: origin } : { over: origin, spare: prepare({ width: bounds.width, height: bounds.height }) }),
      }
    },
    /** Uživatel kartu pustil, nebo tažení zrušil. */
    end(cancelled: boolean) {
      if (!drag) return
      if (!cancelled) step() // kurzor se od posledního kroku mohl pohnout
      if (!drag) return
      if (isLost(drag)) { abandon(drag); return }
      const { tab, origin, bounds, carried, over, spare, timer } = drag
      clearInterval(timer)
      drag = undefined
      spare?.window.destroy()
      const holder = carried ?? origin
      const target = cancelled ? origin : over
      if (cancelled) over?.send('tab-leave')
      if (target && target !== holder && !target.window.isDestroyed()) {
        move(tab, holder, target, cancelled ? tab.index : undefined)
        target.show()
        return
      }
      if (cancelled && carried === origin) origin.window.setBounds(bounds)
      carried?.window.setOpacity(1)
      carried?.show()
    },
  }
}
