import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFolders } from '../src/main/folders.ts'
import { createSettings } from '../src/main/settings.ts'
import { inTemp } from './temp.ts'

test('poslední složky: nejnovější první, bez opakování a s omezeným počtem', inTemp((dir) => {
  const folders = createFolders(createSettings(dir))
  for (const name of ['a', 'b', 'a', 'c', 'd', 'e', 'f', 'g']) folders.remember(join(name, 'smlouva.pdf'))
  assert.deepEqual(folders.list(), { pinned: [], recent: ['g', 'f', 'e', 'd', 'c', 'a'] })
  folders.forget('e')
  assert.deepEqual(folders.list().recent, ['g', 'f', 'd', 'c', 'a'])
}))

test('připnutá složka není mezi posledními a po odepnutí se tam vrátí', inTemp((dir) => {
  const folders = createFolders(createSettings(dir))
  for (const name of ['a', 'b']) folders.remember(join(name, 'smlouva.pdf'))
  folders.pin('a')
  folders.pin('a')
  folders.remember(join('a', 'smlouva.pdf'))
  folders.forget('a')
  assert.deepEqual(createFolders(createSettings(dir)).list(), { pinned: ['a'], recent: ['b'] })
  folders.togglePin('a')
  assert.deepEqual(folders.list(), { pinned: [], recent: ['a', 'b'] })
}))

test('dřívější nastavení nabídne naposledy použitou složku', inTemp((dir) => {
  const settings = createSettings(dir)
  settings.update({ pdfFolder: 'smlouvy' })
  assert.deepEqual(createFolders(settings).list().recent, ['smlouvy'])
}))

test('dočasné složky s přílohami se nepamatují', inTemp((dir) => {
  const folders = createFolders(createSettings(dir))
  for (const path of [
    '/private/var/folders/x/T/a.pdf', '/tmp/a.pdf', '/Users/jan/Library/Containers/com.apple.mail/Data/Library/Mail Downloads/1/a.pdf',
    String.raw`C:\Users\jan\AppData\Local\Microsoft\Windows\INetCache\Content.Outlook\1\a.pdf`, String.raw`C:\Users\jan\AppData\Local\Temp\a.pdf`,
  ]) folders.remember(path)
  assert.deepEqual(folders.list().recent, [])
  folders.remember('/Users/jan/Library/CloudStorage/OneDrive/Smlouvy/a.pdf')
  assert.equal(folders.list().recent.length, 1)
}))
