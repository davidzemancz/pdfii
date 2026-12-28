// Otevírání dokumentů do oken, jeden po druhém, aby karty zůstaly v pořadí.
import { basename } from 'node:path'
import type { Opening, Result } from '../shared.ts'
import type { AppWindow } from './windows.ts'

interface OpenerOptions {
  open(path: string): Promise<Opening>
  /** Převede výsledek nebo chybu na odpověď pro okno. */
  attempt(failure: string, work: () => Promise<Opening>): Promise<Result<Opening>>
  windows: { active(): AppWindow | undefined; open(): AppWindow; owner(id: number): AppWindow | undefined }
  /** Jak dlouho dokument zdrží ty za ním. */
  patience?: number
}

const TIMEOUT = Symbol('timeout')

export function createOpener({ open, attempt, windows, patience = 3000 }: OpenerOptions) {
  let queue: Promise<unknown> = Promise.resolve()
  const waiting: (AppWindow | undefined)[] = [] // požadovaná okna dokumentů, které teprve přijdou na řadu

  const targetOf = (wanted?: AppWindow) => (wanted && !wanted.window.isDestroyed() ? wanted : windows.active() ?? windows.open())

  /** Předá dokument oknu; už otevřený ukáže tam, kde je. */
  function deliver(result: Result<Opening>, wanted: AppWindow | undefined, late: boolean) {
    const target = targetOf(wanted)
    const owner = result.ok ? windows.owner(result.value.id) ?? target : target
    if (result.ok) {
      owner.documents.add(result.value.id)
      // Opožděný dokument přibude jen jako karta, uživatel už může pracovat s jiným.
      result.value.background = owner === target && (late || waiting.includes(wanted))
    }
    owner.send('opened', result)
    if (owner !== target) owner.show()
  }

  return {
    /** Fronta začne, až skončí `ready`. */
    after(ready: Promise<unknown>) { queue = ready },
    /** Otevře soubory v okně `wanted`, bez něj v tom, se kterým uživatel pracoval naposledy. */
    openFiles(paths: string[], wanted?: AppWindow): Promise<void> {
      waiting.push(...paths.map(() => wanted))
      const done = queue.then(async () => {
        for (const path of paths) {
          const result = attempt(`Soubor ${basename(path)} se nepodařilo otevřít.`, () => open(path))
          let timer: ReturnType<typeof setTimeout> | undefined
          const first = await Promise.race([result, new Promise<typeof TIMEOUT>((resolve) => { timer = setTimeout(resolve, patience, TIMEOUT) })])
          clearTimeout(timer)
          waiting.shift()
          if (first !== TIMEOUT) { deliver(first, wanted, false); continue }
          // Třeba se teprve stahuje z cloudu, nebo síťový disk neodpovídá.
          targetOf(wanted).send('notice', `Soubor ${basename(path)} se načítá déle než obvykle. Otevře se, až bude připravený.`, true)
          void result.then((late) => deliver(late, wanted, true))
        }
      })
      queue = done
      return done
    },
  }
}
