import assert from 'node:assert/strict'
import { chmodSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  createSettings(dir).update({ logo: 'none' })
  assert.equal(readFileSync(join(dir, 'settings.json.bak'), 'utf8'), '{', 'poškozený soubor se odloží')
  assert.deepEqual(createSettings(dir).read(), { logo: 'none' })
}))

test('platný JSON s jiným obsahem se bere jako poškozený soubor', inTemp((dir) => {
  for (const content of ['null', '[]', '5']) {
    writeFileSync(join(dir, 'settings.json'), content)
    const settings = createSettings(dir)
    assert.deepEqual(settings.read(), {})
    settings.remember({ pdfFolder: '/smlouvy' })
    assert.deepEqual(settings.read(), { pdfFolder: '/smlouvy' })
  }
}))

test('nečitelné nastavení se nepřepíše', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, inTemp((dir) => {
  const file = join(dir, 'settings.json')
  const settings = createSettings(dir)
  settings.update({ pinnedFolders: ['/smlouvy'], autoUpdate: false })
  chmodSync(file, 0o200)
  settings.remember({ pdfFolder: '/a' })
  assert.throws(() => settings.update({ logo: 'none' }))
  chmodSync(file, 0o600)
  assert.deepEqual(settings.read(), { pinnedFolders: ['/smlouvy'], autoUpdate: false })
  assert.deepEqual(readdirSync(dir), ['settings.json'])
}))

test('neúspěšné zapamatování akci nepřeruší, uložení volby uživatele chybu ohlásí', inTemp((dir) => {
  writeFileSync(join(dir, 'soubor'), '')
  const settings = createSettings(join(dir, 'soubor'))
  settings.remember({ pdfFolder: '/smlouvy' })
  assert.throws(() => settings.update({ logo: 'none' }))
}))
