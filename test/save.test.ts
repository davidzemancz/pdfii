import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { saveFile } from '../src/main/save.ts'

test('uložení přepíše původní soubor, ale ne jeho mezitím změněnou verzi', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdfii-'))
  try {
    const path = join(dir, 'smlouva.pdf')
    const bytes = new Uint8Array(Buffer.from('původní'))
    writeFileSync(path, bytes)
    await saveFile(path, new Uint8Array(Buffer.from('podepsaný')), { path, bytes })
    assert.equal(readFileSync(path, 'utf8'), 'podepsaný')
    await assert.rejects(saveFile(path, bytes, { path, bytes }), /změnil/)
    assert.equal(readFileSync(path, 'utf8'), 'podepsaný')
    assert.deepEqual(readdirSync(dir), ['smlouva.pdf'])
  } finally { rmSync(dir, { recursive: true }) }
})
