import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createSettings } from '../src/main/settings.ts'
import { inTemp } from './temp.ts'

test('nastavení přežije restart a poškozený soubor nevadí', inTemp((dir) => {
  createSettings(dir).update({ pdfFolder: '/smlouvy' })
  createSettings(dir).update({ logo: 'none' })
  assert.deepEqual(createSettings(dir).read(), { pdfFolder: '/smlouvy', logo: 'none' })
  writeFileSync(join(dir, 'settings.json'), '{')
  assert.deepEqual(createSettings(dir).read(), {})
}))

test('neúspěšné zapamatování akci nepřeruší, uložení volby uživatele chybu ohlásí', inTemp((dir) => {
  writeFileSync(join(dir, 'soubor'), '')
  const settings = createSettings(join(dir, 'soubor'))
  settings.remember({ pdfFolder: '/smlouvy' })
  assert.throws(() => settings.update({ logo: 'none' }))
}))
