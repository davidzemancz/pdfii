import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createSettings } from '../src/main/settings.ts'

test('nastavení přežije restart a poškozený soubor nevadí', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdfii-'))
  try {
    createSettings(dir).update({ pdfFolder: '/smlouvy' })
    createSettings(dir).update({ logo: 'none' })
    assert.deepEqual(createSettings(dir).read(), { pdfFolder: '/smlouvy', logo: 'none' })
    writeFileSync(join(dir, 'settings.json'), '{')
    assert.deepEqual(createSettings(dir).read(), {})
  } finally { rmSync(dir, { recursive: true }) }
})
