import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { isSameFile, isWritable, renameFile, saveFile } from '../src/main/save.ts'
import { inTemp } from './temp.ts'

const windows = process.platform === 'win32'
const bytes = (text: string) => new Uint8Array(Buffer.from(text))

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

test('uložení zachová přístupová práva a na macOS i značky z Finderu', { skip: windows }, inTemp(async (dir) => {
  const path = join(dir, 'a.pdf')
  writeFileSync(path, 'a')
  chmodSync(path, 0o664)
  if (process.platform === 'darwin') execFileSync('/usr/bin/xattr', ['-w', 'pdfii.test', 'x', path])
  await saveFile(path, bytes('b'), { path, bytes: bytes('a') }, true)
  assert.equal(readFileSync(path, 'utf8'), 'b')
  assert.equal((statSync(path).mode & 0o777).toString(8), '664')
  if (process.platform === 'darwin') assert.match(execFileSync('/usr/bin/xattr', [path], { encoding: 'utf8' }), /pdfii\.test/)
  assert.deepEqual(readdirSync(dir), ['a.pdf'])
}))

test('podepsat jde i soubor s nejdelším názvem, jaký dovolí přejmenování', { skip: windows }, inTemp(async (dir) => {
  writeFileSync(join(dir, 'a.pdf'), 'a')
  const path = await renameFile(join(dir, 'a.pdf'), 'x'.repeat(246))
  await saveFile(path, bytes('b'), { path, bytes: bytes('a') }, true)
  assert.equal(readFileSync(path, 'utf8'), 'b')
}))

test('změna souboru během ukládání se nepřepíše', inTemp(async (dir) => {
  const path = join(dir, 'a.pdf')
  const original = new Uint8Array(50e6)
  writeFileSync(path, original)
  const saving = saveFile(path, new Uint8Array(50e6).fill(1), { path, bytes: original }, true)
  while (!readdirSync(dir).some((name) => name.endsWith('.tmp'))) await setTimeout(1)
  writeFileSync(path, 'změna kolegy')
  await assert.rejects(saving, /změnil/)
  assert.equal(readFileSync(path, 'utf8'), 'změna kolegy')
  assert.deepEqual(readdirSync(dir), ['a.pdf'])
}))

test('uložení přes odkaz přepíše cílový soubor a odkaz nechá', { skip: windows }, inTemp(async (dir) => {
  const [path, link] = [join(dir, 'a.pdf'), join(dir, 'odkaz.pdf')]
  writeFileSync(path, 'a')
  symlinkSync(path, link)
  await saveFile(link, bytes('b'), { path: link, bytes: bytes('a') }, true)
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.equal(readFileSync(path, 'utf8'), 'b')
}))

test('neúspěšné přepsání nenechá dočasný soubor a smazaný originál se obnoví', inTemp(async (dir) => {
  const [folder, path] = [join(dir, 'a.pdf'), join(dir, 'b.pdf')]
  mkdirSync(join(folder, 'x'), { recursive: true }) // složku soubor nenahradí
  await assert.rejects(saveFile(folder, bytes('b'), { path, bytes: bytes('') }, true), /nepodařilo uložit/)
  assert.deepEqual(readdirSync(dir), ['a.pdf'])
  await saveFile(path, bytes('b'), { path, bytes: bytes('a') }, true)
  assert.equal(readFileSync(path, 'utf8'), 'b')
}))

test('zapisovat jde, jen když to dovolí soubor i jeho složka', { skip: windows || process.getuid?.() === 0 }, inTemp(async (dir) => {
  const path = join(dir, 'a.pdf')
  writeFileSync(path, 'a')
  assert.ok(await isWritable(path))
  assert.ok(!await isWritable(join(dir, 'neni.pdf')))
  chmodSync(path, 0o444)
  assert.ok(!await isWritable(path))
  chmodSync(path, 0o644)
  chmodSync(dir, 0o555)
  assert.ok(!await isWritable(path))
  chmodSync(dir, 0o755)
}))

test('stejný soubor pozná podle zápisu s jinou velikostí písmen', inTemp(async (dir) => {
  const path = join(dir, 'Příloha.pdf')
  writeFileSync(path, 'a')
  const insensitive = await isWritable(join(dir, 'PŘÍLOHA.PDF'))
  assert.equal(await isSameFile(path, join(dir, 'PŘÍLOHA.PDF')), insensitive)
  assert.ok(!await isSameFile(path, join(dir, 'jiná.pdf')))
}))
