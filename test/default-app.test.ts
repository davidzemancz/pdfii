import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { isDefaultApp, isTemporary, makeDefaultApp, settingsUrl } from '../src/main/default-app.ts'
import { UserError } from '../src/main/errors.ts'

const native = fileURLToPath(new URL('../native', import.meta.url))
const mac = process.platform === 'darwin'

// Testy výchozí aplikaci jen čtou, nikdy ji nemění.
test('Node.js není výchozí aplikace pro PDF', { skip: !(process.platform === 'win32' || existsSync(`${native}/bin/defaultapp`)) }, async () => {
  assert.equal(await isDefaultApp(native, process.execPath), false)
})

test('stránku aplikace v Nastavení umí otevřít až Windows 11', () => {
  assert.equal(settingsUrl('10.0.19045'), 'ms-settings:defaultapps')
  assert.equal(settingsUrl('10.0.22631'), 'ms-settings:defaultapps?registeredAppUser=PDF')
})

test('aplikaci z obrazu disku nebo z karantény nejde nastavit jako výchozí', { skip: !mac }, async () => {
  const image = '/Volumes/PDF 0.4.0/PDF.app'
  assert.ok(await isTemporary(image))
  assert.ok(await isTemporary('/private/var/folders/x/T/AppTranslocation/1/d/PDF.app'))
  assert.ok(!await isTemporary('/Applications/PDF.app'))
  await assert.rejects(makeDefaultApp('neexistuje', async () => {}, image), UserError)
})
