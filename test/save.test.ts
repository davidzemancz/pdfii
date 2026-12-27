import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { renameFile, saveFile } from '../src/main/save.ts'
import { inTemp } from './temp.ts'

test('uložení přepíše původní soubor, ale ne jeho mezitím změněnou verzi', inTemp(async (dir) => {
  const path = join(dir, 'smlouva.pdf')
  const bytes = new Uint8Array(Buffer.from('původní'))
  writeFileSync(path, bytes)
  await saveFile(path, new Uint8Array(Buffer.from('podepsaný')), { path, bytes }, true)
  assert.equal(readFileSync(path, 'utf8'), 'podepsaný')
  await assert.rejects(saveFile(path, bytes, { path, bytes }, true), /změnil/)
  assert.equal(readFileSync(path, 'utf8'), 'podepsaný')
  assert.deepEqual(readdirSync(dir), ['smlouva.pdf'])
}))

test('bez souhlasu s přepsáním zůstane jiný soubor na místě', inTemp(async (dir) => {
  const opened = { path: join(dir, 'a.pdf'), bytes: new Uint8Array() }
  const target = join(dir, 'b.pdf')
  await saveFile(target, new Uint8Array(Buffer.from('první')), opened, false)
  await assert.rejects(saveFile(target, new Uint8Array(Buffer.from('druhý')), opened, false), /už existuje/)
  assert.equal(readFileSync(target, 'utf8'), 'první')
  assert.deepEqual(readdirSync(dir), ['b.pdf'])
}))

test('neúspěšné uložení vysvětlí důvod česky', inTemp(async (dir) => {
  const opened = { path: join(dir, 'a.pdf'), bytes: new Uint8Array() }
  await assert.rejects(saveFile(join(dir, 'neni', 'b.pdf'), new Uint8Array(), opened, true), { message: 'Dokument se nepodařilo uložit. Soubor nebo složka už neexistuje. Zkuste ho uložit jako kopii do jiné složky.' })
}))

test('přejmenování doplní příponu a nepřepíše jiný soubor', inTemp(async (dir) => {
  const files = join(dir, 'smlouvy')
  mkdirSync(files)
  const [path, other] = [join(files, 'a.pdf'), join(files, 'jiný.pdf')]
  writeFileSync(path, 'a')
  writeFileSync(other, 'jiný')
  await assert.rejects(renameFile(path, 'JINÝ'), /už ve složce je/)
  for (const name of ['', ' ', '.pdf', '..', '../b', 'b/c', 'b:c']) await assert.rejects(renameFile(path, name), /^Error: Název souboru nesmí/, name)
  await assert.rejects(renameFile(path, 'a'.repeat(300)), /příliš dlouhý/)
  if (process.platform === 'win32') await assert.rejects(renameFile(path, 'aux'), /nepovoluje/)
  assert.equal(readFileSync(other, 'utf8'), 'jiný')

  const renamed = await renameFile(path, ' Smlouva v1.2 ')
  assert.equal(renamed, join(files, 'Smlouva v1.2.pdf'))
  assert.equal(await renameFile(renamed, 'smlouva V1.2.PDF'), join(files, 'smlouva V1.2.PDF')) // jen velikost písmen
  assert.deepEqual(readdirSync(files).sort(), ['jiný.pdf', 'smlouva V1.2.PDF'].sort())
  await assert.rejects(renameFile(path, 'b'), { code: 'ENOENT' })
}))
