import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { download, isNewer, readManifest, renameOld, signManifest, swap } from '../src/main/update.ts'
import { inTemp } from './temp.ts'

test('porovnání verzí', () => {
  assert.ok(isNewer('0.10.0', '0.9.9'))
  assert.ok(isNewer('1.0.0', '0.9.9'))
  assert.ok(!isNewer('0.1.0', '0.1.0'))
  assert.ok(!isNewer('0.1.9', '0.2.0'))
})

test('seznam souborů platí jen s podpisem správného klíče', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const manifest = { version: '1.2.3', files: { 'win32-x64': { name: 'a.exe', sha256: '00' } } }
  const text = signManifest(manifest, privateKey)
  assert.deepEqual(readManifest(text, pub), manifest)
  assert.throws(() => readManifest(text), /nesouhlasí/)
  assert.throws(() => readManifest(text.replace('1.2.3', '99.0.0'), pub), /nesouhlasí/)
})

test('stažený soubor se použije znovu, poškozený se odmítne', inTemp(async (temp) => {
  const dir = join(temp, 'update')
  const file = { name: 'a.zip', sha256: createHash('sha256').update('obsah').digest('hex') }
  let requests = 0
  const serve = (body: string) => async () => { requests++; return new Response(body) }
  await assert.rejects(download('', dir, file, serve('jiný')), /poškozená/)
  assert.ok(!existsSync(join(dir, 'a.zip')))
  assert.equal(readFileSync(await download('', dir, file, serve('obsah')), 'utf8'), 'obsah')
  await download('', dir, file, serve('obsah'))
  assert.equal(requests, 2)
}))

test('průběh stahování v procentech, bez známé velikosti jen že se stahuje', inTemp(async (temp) => {
  const file = { name: 'a.zip', sha256: createHash('sha256').update('obsah').digest('hex') }
  const progress = async (dir: string, headers: Record<string, string>) => {
    const seen: (number | undefined)[] = []
    const body = new ReadableStream({ start(c) { for (const part of ['ob', 'sah']) c.enqueue(Buffer.from(part)); c.close() } })
    await download('', join(temp, dir), file, async () => new Response(body, { headers }), (percent) => seen.push(percent))
    return seen
  }
  assert.deepEqual(await progress('a', { 'content-length': '5' }), [0, 40, 100])
  assert.deepEqual(await progress('b', {}), [undefined, undefined, undefined])
}))

test('výměna aplikace, při chybě zůstane původní', { skip: process.platform !== 'darwin' }, inTemp(async (dir) => {
  const app = join(dir, 'pdfii.app')
  const fresh = join(dir, '.pdfii-update', 'pdfii.app')
  const make = (path: string) => { mkdirSync(path, { recursive: true }); writeFileSync(join(path, 'verze'), path) }
  make(app)
  mkdirSync(join(dir, '.pdfii-update'))
  assert.throws(() => swap(app, fresh))
  assert.equal(readFileSync(join(app, 'verze'), 'utf8'), app)
  make(fresh)
  swap(app, fresh)
  assert.equal(readFileSync(join(app, 'verze'), 'utf8'), fresh)
  for (let i = 0; i < 50 && existsSync(join(dir, '.pdfii-update')); i++) await setTimeout(100) // maže se na pozadí
  assert.ok(!existsSync(join(dir, '.pdfii-update')))
  assert.equal(renameOld(app), join(dir, 'PDF.app'))
  assert.equal(readFileSync(join(dir, 'PDF.app', 'verze'), 'utf8'), fresh)
  make(app)
  assert.equal(renameOld(app), app) // dvě verze vedle sebe: žádnou nepřepíše
  assert.ok(existsSync(app))
}))
