import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LogoChoice } from '../shared.ts'

/**
 * `pdfFolder` a `imageFolder` jsou složky, ze kterých se naposledy vybíralo.
 * `failedUpdate` je verze, na kterou se aplikaci nepodařilo vyměnit. Neúspěch instalátoru pro Windows sem nepatří, viz update.ts.
 */
export interface Settings {
  logo?: LogoChoice; theme?: Theme; autoUpdate?: boolean; failedUpdate?: string
  pdfFolder?: string; imageFolder?: string; recentFolders?: string[]; pinnedFolders?: string[]
}
export type Theme = 'system' | 'light' | 'dark'
export type SettingsStore = ReturnType<typeof createSettings>

export function createSettings(dir: string) {
  const file = join(dir, 'settings.json')
  /** Uložené nastavení. Dokud žádné není, je prázdné; nečitelné vyhodí chybu, poškozené je `undefined`. */
  function load(): Settings | undefined {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw e
    }
    try {
      const saved = JSON.parse(text)
      return typeof saved === 'object' && !Array.isArray(saved) && saved || undefined
    } catch { return undefined }
  }
  const read = (): Settings => {
    try { return load() ?? {} } catch (e) { console.error('Nastavení:', e); return {} }
  }
  const update = (change: Settings) => {
    mkdirSync(dir, { recursive: true })
    const saved = load() // nečitelné se nesmí přepsat, přišlo by se o všechno ostatní
    if (!saved) renameSync(file, `${file}.bak`)
    // Zápis přímo do souboru by ho při plném disku vyprázdnil.
    writeFileSync(`${file}.tmp`, JSON.stringify({ ...saved, ...change }))
    renameSync(`${file}.tmp`, file)
  }
  return {
    read,
    update,
    /** Pro to, co si aplikace pamatuje sama: když zápis selže, akce uživatele pokračuje. */
    remember(change: Settings) {
      try { update(change) } catch (e) { console.error('Nastavení:', e) }
    },
  }
}
