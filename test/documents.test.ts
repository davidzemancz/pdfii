import assert from 'node:assert/strict'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createDocuments } from '../src/main/documents.ts'
import type { PdfFile } from '../src/main/signing.ts'
import { inTemp } from './temp.ts'

const text = ({ bytes }: PdfFile) => Buffer.from(bytes).toString()
const create = () => createDocuments(async (file) => text(file))
/** Vytvoří soubory a vrátí jejich cesty. */
const files = (dir: string, ...names: string[]) => names.map((name) => {
  const path = join(dir, name)
  writeFileSync(path, `%PDF- ${name}`)
  return path
})

test('stejný soubor zůstane v jedné kartě a načte se znovu, jen když se změnil', inTemp(async (dir) => {
  const [a, b] = files(dir, 'a.pdf', 'b.pdf')
  const link = join(dir, 'odkaz.pdf')
  if (process.platform !== 'win32') symlinkSync(a, link) // Windows odkazy běžně nepovoluje
  const documents = create()
  const first = await documents.open(a)
  assert.equal(first.file?.report, '%PDF- a.pdf')
  const second = await documents.open(b)
  assert.notEqual(second.id, first.id)
  assert.deepEqual(await documents.open(process.platform === 'win32' ? a.toUpperCase() : link), { id: first.id })

  writeFileSync(a, '%PDF- nový')
  const changed = await documents.open(a)
  assert.equal(changed.id, first.id)
  assert.equal(changed.file?.report, '%PDF- nový')
  assert.equal(documents.get(first.id), changed.file)
}))

test('zavřený dokument se zapomene a příště se otevře znovu', inTemp(async (dir) => {
  const [a] = files(dir, 'a.pdf')
  const documents = create()
  const { id } = await documents.open(a)
  documents.close(id)
  assert.throws(() => documents.get(id), /není otevřený/)
  assert.equal(await documents.find(a), undefined)
  assert.equal((await documents.open(a)).file?.report, '%PDF- a.pdf')
}))

test('podpis patří dokumentu, pro který vznikl, i když se mezitím otevře jiný', inTemp(async (dir) => {
  const [a, b] = files(dir, 'a.pdf', 'b.pdf')
  const documents = create()
  const { id } = await documents.open(a)
  const { promise, resolve } = Promise.withResolvers<void>()
  const signed = { path: a, bytes: new Uint8Array(Buffer.from('%PDF- podepsaný')), report: 'podepsaný' }
  const signing = documents.sign(id, documents.get(id).version, async (file) => {
    assert.equal(file.path, a)
    await promise
    return signed
  })
  assert.ok(documents.isSigning())

  const other = await documents.open(b)
  await assert.rejects(documents.sign(other.id, documents.get(other.id).version, async () => null), /jiného dokumentu/)
  writeFileSync(a, signed.bytes) // podpis už je na disku, okno o něm ještě neví
  assert.deepEqual(await documents.open(a), { id })
  resolve()
  await signing
  assert.equal(documents.get(id).bytes, signed.bytes)
  assert.equal(documents.get(id).report, 'podepsaný')
  assert.equal(text(documents.get(other.id)), '%PDF- b.pdf')
  assert.ok(!documents.isSigning())
}))

test('zrušený nebo neúspěšný podpis dokument nezmění a další podpis nezablokuje', inTemp(async (dir) => {
  const [a] = files(dir, 'a.pdf')
  const documents = create()
  const { id } = await documents.open(a)
  const before = documents.get(id)
  assert.equal(await documents.sign(id, before.version, async () => null), null)
  await assert.rejects(documents.sign(id, before.version, () => Promise.reject(new Error('chyba'))), /chyba/)
  assert.equal(documents.get(id), before)
  assert.ok(!documents.isSigning())
}))

test('podepíše se jen ta verze, kterou uživatel vidí', inTemp(async (dir) => {
  const [a] = files(dir, 'a.pdf')
  const documents = create()
  const { id } = await documents.open(a)
  const { version } = documents.get(id)
  writeFileSync(a, '%PDF- nový')
  await documents.open(a)
  await assert.rejects(documents.sign(id, version, () => assert.fail()), /změnil/)
  const signed = await documents.sign(id, documents.get(id).version, async (file) => file)
  assert.notEqual(signed!.version, version)
  assert.equal(documents.get(id), signed)
}))

/** Dokumenty, jejichž prohlédnutí počká na `resume`. */
function createSlow() {
  let resume = () => {}
  let started = () => {}
  let wait: Promise<void> | undefined
  const documents = createDocuments(async (file) => { started(); await wait; return text(file) })
  return {
    documents,
    /** Začne otevírat a vrátí se uprostřed prohlížení. */
    async begin(path: string) {
      wait = new Promise((resolve) => { resume = resolve })
      const reached = new Promise<void>((resolve) => { started = resolve })
      const opening = documents.open(path)
      await reached
      return () => { resume(); return opening }
    },
  }
}

test('přejmenování během opětovného otevírání zůstane', inTemp(async (dir) => {
  const [a] = files(dir, 'a.pdf')
  const { documents, begin } = createSlow()
  const { id } = await documents.open(a)
  writeFileSync(a, '%PDF- nový')
  const finish = await begin(a)
  documents.rename(id, join(dir, 'b.pdf'))
  assert.deepEqual(await finish(), { id })
  assert.equal(documents.get(id).path, join(dir, 'b.pdf'))
}))

test('soubor zavřený během opětovného otevírání se otevře v nové kartě', inTemp(async (dir) => {
  const [a] = files(dir, 'a.pdf')
  const { documents, begin } = createSlow()
  const { id } = await documents.open(a)
  const same = documents.open(a) // obsah se nezměnil
  documents.close(id)
  const reopened = await same
  assert.equal(reopened.file?.report, '%PDF- a.pdf')

  writeFileSync(a, '%PDF- nový')
  const finish = await begin(a)
  documents.close(reopened.id)
  const again = await finish()
  assert.equal(again.file?.report, '%PDF- nový')
  assert.equal(new Set([id, reopened.id, again.id]).size, 3)
}))

test('soubor otevíraný dvakrát naráz má jednu kartu', inTemp(async (dir) => {
  const [a, b] = files(dir, 'a.pdf', 'b.pdf')
  const documents = create()
  const [first, second, other] = await Promise.all([documents.open(a), documents.open(a), documents.open(b)])
  assert.ok(first.file)
  assert.deepEqual(second, { id: first.id })
  assert.notEqual(other.id, first.id)
}))

test('dokument zavřený během podpisu se mezi otevřené nevrátí', inTemp(async (dir) => {
  const [a] = files(dir, 'a.pdf')
  const documents = create()
  const { id, file } = await documents.open(a)
  assert.ok(await documents.sign(id, file!.version, async (f) => {
    assert.ok(documents.isSigning(new Set([id])) && !documents.isSigning(new Set([id + 1])))
    documents.close(id)
    return f
  }))
  assert.throws(() => documents.get(id), /není otevřený/)
}))

test('podepsaná kopie převezme kartu a původní soubor jde otevřít zvlášť', inTemp(async (dir) => {
  const [a] = files(dir, 'a.pdf')
  const copy = join(dir, 'a-podepsano.pdf')
  const documents = create()
  const { id, file } = await documents.open(a)
  await documents.sign(id, file!.version, async (f) => { writeFileSync(copy, f.bytes); return { ...f, path: copy } })
  assert.equal(await documents.find(copy), id)
  assert.notEqual((await documents.open(a)).id, id)
}))
