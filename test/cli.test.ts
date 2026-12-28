import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { degrees, PDFDocument, PDFName } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { SigningCancelled, type CertStore } from '../src/main/certstore/index.ts'
import { runCommand } from '../src/main/cli/commands.ts'
import { pageSize, toPdfRect } from '../src/main/pdf/pages.ts'
import { inspectPdf } from '../src/main/pdf/verify.ts'
import { createSigning } from '../src/main/signing.ts'
import { identity, samplePdf } from './helpers.ts'
import { inTemp } from './temp.ts'

const assets = fileURLToPath(new URL('../assets', import.meta.url))

/** První strana tak, jak ji vidí pdf.js. */
const firstViewport = async (doc: PDFDocument) =>
  (await (await pdfjs.getDocument({ data: await doc.save() }).promise).getPage(1)).getViewport({ scale: 1 })

/** Příkazová řádka s dočasnými certifikáty místo systémových; dotaz uživateli jen zaznamená. `during` se provede, než na něj odpoví. */
async function commandLine(answer = true, names = ['Žofie Příkladová'], during = async () => {}) {
  const ids = await Promise.all(names.map((name) => identity('ec', name)))
  const questions: string[][] = []
  const store: CertStore = {
    list: async () => ids.map(({ cert }, i) => ({ id: `a${i}`, cert, chain: [] })),
    sign: ({ id }, data) => ids[Number(id.slice(1))].sign(data),
    checkTrust: async (requests) => requests.map(() => true),
  }
  const signing = createSigning(assets, store, { read: async () => undefined })
  const confirm = async (lines: string[]) => { questions.push(lines); await during(); return answer }
  return { questions, run: (...args: string[]) => runCommand(args, { signing, confirm }) as Promise<any> }
}

test('příkaz sign uloží podepsanou kopii a původní soubor nechá být', inTemp(async (dir) => {
  const { run, questions } = await commandLine()
  const path = join(dir, 'smlouva.pdf')
  const original = await samplePdf(true)
  writeFileSync(path, original)
  const target = join(dir, 'smlouva-podepsano.pdf')

  const result = await run('sign', path, '--at', '2,60,700')
  assert.equal(result.path, target)
  assert.equal(result.certificate.name, 'Žofie Příkladová')
  assert.deepEqual([result.signatures[0].page, result.signatures[0].integrity, result.signatures[0].trusted], [2, 'ok', true])
  assert.deepEqual(new Uint8Array(readFileSync(path)), original)
  assert.equal((await inspectPdf(new Uint8Array(readFileSync(target)))).signatures[0].page, 1)
  const question = questions[0].join('\n')
  for (const part of [path, target, 'Žofie Příkladová', 'na straně 2']) assert.ok(question.includes(part), part)

  await assert.rejects(run('sign', path), /už existuje/)
  assert.equal(questions.length, 1, 'na podpis, který nejde uložit, se uživatele neptá')
}))

test('původní soubor příkaz přepíše, jen když je uvedený v --out', inTemp(async (dir) => {
  const { run, questions } = await commandLine()
  const [path, other] = [join(dir, 'a.pdf'), join(dir, 'b.pdf')]
  writeFileSync(path, await samplePdf(false))
  writeFileSync(other, 'jiný')
  await assert.rejects(run('sign', path, '--out', other), /už existuje/)
  await assert.rejects(run('sign', path, '--out', join(dir, 'a.txt')), /končit na \.pdf/)
  await assert.rejects(run('sign', path, '--out', join(dir, 'neni', 'a.pdf')), /Složka .* neexistuje/)
  assert.equal(questions.length, 0)
  assert.equal((await run('sign', path, '--out', path)).path, path)
  assert.match(questions[0].join('\n'), /bude přepsán/)
  assert.equal((await run('info', path)).signatures.length, 1)
  assert.equal(readFileSync(other, 'utf8'), 'jiný')
}))

test('bez souhlasu uživatele se nic nepodepíše', inTemp(async (dir) => {
  const { run } = await commandLine(false)
  const path = join(dir, 'a.pdf')
  writeFileSync(path, await samplePdf(false))
  await assert.rejects(run('sign', path), SigningCancelled)
  assert.deepEqual(readdirSync(dir), ['a.pdf'])
}))

test('co se změní během dotazu, příkaz nepodepíše ani nepřepíše', inTemp(async (dir) => {
  const [path, target] = [join(dir, 'a.pdf'), join(dir, 'a-podepsano.pdf')]
  writeFileSync(path, await samplePdf(false))
  const occupied = await commandLine(true, undefined, async () => writeFileSync(target, 'cizí'))
  await assert.rejects(occupied.run('sign', path), /už existuje/)
  assert.equal(readFileSync(target, 'utf8'), 'cizí')

  const other = await samplePdf(false, 90)
  const changed = await commandLine(true, undefined, async () => writeFileSync(path, other))
  await assert.rejects(changed.run('sign', path, '--out', join(dir, 'c.pdf')), /změnil/)
  assert.deepEqual(readdirSync(dir).sort(), ['a-podepsano.pdf', 'a.pdf'])
}))

test('při víc platných certifikátech se musí jeden vybrat', inTemp(async (dir) => {
  const { run } = await commandLine(true, ['Žofie Příkladová', 'Jiří Druhý'])
  const path = join(dir, 'a.pdf')
  writeFileSync(path, await samplePdf(false))
  await assert.rejects(run('sign', path), /--cert/)
  await assert.rejects(run('sign', path, '--cert', 'neni'), /není/)
  const { id } = (await run('certs')).find((c: { name: string }) => c.name === 'Jiří Druhý')
  assert.equal((await run('sign', path, '--cert', id)).signatures[0].signer.name, 'Jiří Druhý')
}))

test('chybné zadání příkaz vysvětlí a nic neudělá', inTemp(async (dir) => {
  const { run, questions } = await commandLine()
  const path = join(dir, 'a.pdf')
  writeFileSync(path, await samplePdf(false))
  for (const [at, message] of [['1,2', /tvar/], ['1,,5', /tvar/], ['1,a,5', /tvar/], ['3,0,0', /má jich 2/], ['0,0,0', /má jich 2/], ['1.5,0,0', /má jich 2/], ['1,500,0', /nevejde/], ['1,0,0,10,10', /aspoň/]] as const) {
    await assert.rejects(run('sign', path, '--at', at), message, at)
  }
  await assert.rejects(run('sign', path, '--yes'), /Neznámá volba/)
  await assert.rejects(run('podepis', path), /Neznámý příkaz/)
  await assert.rejects(run('sign'), /jeden soubor/)
  await assert.rejects(run('info', path, '--out', path), /patří jen/)
  assert.match(await run(), /pdfii sign/)
  assert.equal(questions.length, 0)
  assert.ok(!existsSync(join(dir, 'a-podepsano.pdf')))
}))

test('příkaz info sloučí stejně velké strany', inTemp(async (dir) => {
  const doc = await PDFDocument.create()
  for (const size of [[595, 842], [595, 842], [842, 595]] as [number, number][]) doc.addPage(size)
  const path = join(dir, 'a.pdf')
  writeFileSync(path, await doc.save())
  const { pages, sizes, signatures } = await (await commandLine()).run('info', path)
  assert.equal(pages, 3)
  assert.deepEqual(sizes, [{ from: 1, to: 2, width: 595, height: 842 }, { from: 3, to: 3, width: 842, height: 595 }])
  assert.deepEqual(signatures, [])
}))

test('místo na straně odpovídá pdf.js i na otočené a oříznuté straně', async () => {
  for (const angle of [0, 90, 180, 270, -90]) {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595, 842])
    page.setCropBox(20, 30, 400, 900) // nahoře přesahuje stranu
    page.setRotation(degrees(angle))
    const viewport = await firstViewport(doc)
    assert.deepEqual(pageSize(page), { width: viewport.width, height: viewport.height })
    const [ax, ay] = viewport.convertToPdfPoint(50, 70)
    const [bx, by] = viewport.convertToPdfPoint(250, 130)
    assert.deepEqual(toPdfRect(page, { x: 50, y: 70, width: 200, height: 60 }), [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)], `otočení ${angle}`)
  }
})

test('strana bez uvedeného rozměru má stejnou velikost jako v pdf.js', async () => {
  const doc = await PDFDocument.create()
  const page = doc.addPage()
  page.node.delete(PDFName.of('MediaBox'))
  const { width, height } = await firstViewport(doc)
  assert.deepEqual(pageSize(page), { width, height })
})

test('podpis přesně u okraje strany A4 se vejde', inTemp(async (dir) => {
  const doc = await PDFDocument.create()
  doc.addPage([595.276, 841.89])
  const path = join(dir, 'a.pdf')
  writeFileSync(path, await doc.save())
  const { run } = await commandLine()
  assert.equal((await run('sign', path, '--at', '1,395.276,781.89')).signatures.length, 1)
}))

test('odkaz přesměrovaný během dotazu nepřepíše jiný soubor', { skip: process.platform === 'win32' }, inTemp(async (dir) => {
  const [path, other, link] = ['a.pdf', 'cizi.pdf', 'odkaz.pdf'].map((name) => join(dir, name))
  writeFileSync(path, await samplePdf(false))
  writeFileSync(other, 'cizí')
  symlinkSync(path, link)
  const { run, questions } = await commandLine(true, undefined, async () => { unlinkSync(link); symlinkSync(other, link) })
  await assert.rejects(run('sign', path, '--out', link), /nahradil jiný/)
  assert.ok(questions[0].includes('Původní soubor bude přepsán.'))
  assert.equal(readFileSync(other, 'utf8'), 'cizí')
}))
