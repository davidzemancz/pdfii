import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LogoChoice } from '../shared.ts'

/**
 * `pdfFolder` a `imageFolder` jsou složky, ze kterých se naposledy vybíralo.
 * `failedUpdate` je verze, kterou se nepodařilo nainstalovat.
 */
export interface Settings { logo?: LogoChoice; pdfFolder?: string; imageFolder?: string; autoUpdate?: boolean; failedUpdate?: string }
export type SettingsStore = ReturnType<typeof createSettings>

export function createSettings(dir: string) {
  const file = join(dir, 'settings.json')
  const read = (): Settings => {
    try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return {} } // zatím nic uloženo
  }
  return {
    read,
    update(change: Settings) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, JSON.stringify({ ...read(), ...change }))
    },
  }
}
