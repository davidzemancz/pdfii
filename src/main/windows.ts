// Okna aplikace. Každé má své karty, otevřený dokument patří vždy právě jednomu z nich.
import type { BrowserWindow, BrowserWindowConstructorOptions, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import type { UiState } from '../shared.ts'

export interface AppWindow {
  readonly window: BrowserWindow
  /** Dokumenty, které mají v tomto okně kartu. */
  readonly documents: Set<number>
  state: UiState
  /** Pošle zprávu stránce okna. Dokud se nenačte, i znovu po pádu, zprávy počkají. */
  send(channel: string, ...args: unknown[]): void
  /** Ukáže okno nad ostatními. */
  show(): void
}

interface WindowsOptions {
  create(options?: BrowserWindowConstructorOptions): BrowserWindow
  /** Jiné okno je aktivní, nebo se změnil jeho stav. */
  onActive(state: UiState): void
  /** Okno i s jeho dokumenty zavřel uživatel. */
  onClosed(documents: Iterable<number>): void
  /** Smí uživatel okno zavřít? */
  canClose(w: AppWindow): boolean
  /** Stránka okna spadla a načítá se znovu, prázdná. `again` znamená, že krátce předtím spadla taky. */
  onCrash(w: AppWindow, again: boolean): void
}

/** Pád do minuty po předchozím nejspíš způsobil některý z otevřených dokumentů. */
const CRASH_LOOP = 60_000

export function createWindows({ create, onActive, onClosed, canClose, onCrash }: WindowsOptions) {
  let windows: AppWindow[] = [] // první je to, se kterým uživatel pracoval naposledy
  const latest = new Map<string, unknown[]>() // co naposledy dostala všechna okna, dozví se i nové

  function broadcast(channel: string, ...args: unknown[]) {
    latest.set(channel, args)
    windows.forEach((w) => w.send(channel, ...args))
  }

  /** Vytvoří okno, které zatím mezi okna aplikace nepatří. */
  function prepare(options?: BrowserWindowConstructorOptions): AppWindow {
    const window = create(options)
    const load = () => new Promise<void>((resolve) => { window.webContents.once('did-finish-load', () => resolve()) })
    let loaded = load()
    let crashed = -Infinity
    const w: AppWindow = {
      window, documents: new Set(), state: { several: false, canSign: false, busy: false },
      send(channel, ...args) {
        void loaded.then(() => { if (!window.isDestroyed()) window.webContents.send(channel, ...args) })
      },
      show() {
        if (window.isMinimized()) window.restore()
        window.show()
      },
    }
    window.webContents.on('render-process-gone', () => {
      if (window.isDestroyed()) return
      const again = Date.now() - crashed < CRASH_LOOP
      crashed = Date.now()
      loaded = load()
      window.webContents.reload()
      latest.forEach((args, channel) => w.send(channel, ...args))
      onCrash(w, again)
    })
    window.on('close', (e) => { if (!canClose(w)) e.preventDefault() })
    return w
  }

  function add(w: AppWindow) {
    windows = [w, ...windows]
    w.window.on('focus', () => {
      windows = [w, ...windows.filter((other) => other !== w)]
      onActive(w.state)
    })
    w.window.on('closed', () => {
      windows = windows.filter((other) => other !== w)
      onClosed(w.documents)
      if (windows.length) onActive(windows[0].state)
      broadcast('windows', windows.length)
    })
    onActive(w.state)
    latest.forEach((args, channel) => w.send(channel, ...args))
    broadcast('windows', windows.length)
  }

  return {
    add,
    prepare,
    broadcast,
    all: () => windows,
    /** Okno, se kterým uživatel pracuje nebo pracoval naposledy. */
    active: (): AppWindow | undefined => windows[0],
    of: (e: IpcMainEvent | IpcMainInvokeEvent) => windows.find((w) => w.window.webContents === e.sender),
    owner: (id: number) => windows.find((w) => w.documents.has(id)),
    open(): AppWindow {
      const opened = prepare()
      add(opened)
      return opened
    },
    /** Odebere dokument z okna. Okno bez karet zůstane jen jako poslední, s úvodní stránkou. */
    remove(w: AppWindow | undefined, id: number) {
      if (!w) return // mezitím se zavřelo
      w.documents.delete(id)
      if (!w.documents.size && windows.length > 1) w.window.close()
    },
    setState(w: AppWindow | undefined, state: UiState) {
      if (!w) return // mezitím se zavřelo
      w.state = state
      if (w === windows[0]) onActive(state)
    },
  }
}
