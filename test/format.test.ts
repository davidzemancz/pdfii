import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatSize, formatTime, infoRows } from '../src/renderer/format.ts'

const plain = (text: string) => text.replace(/\s/g, ' ') // toLocaleString odděluje pevnou mezerou
const parseDate = (value: string) => (value === 'D:2026' ? new Date('2026-01-01T12:00:00Z') : null)

test('velikost souboru', () => {
  const expected: [number, string][] = [[0, '0 kB'], [1, '1 kB'], [1000, '1 kB'], [1001, '2 kB'], [999_999, '1 000 kB'], [1e6, '1 MB'], [1_550_000, '1,6 MB']]
  for (const [bytes, text] of expected) assert.equal(plain(formatSize(bytes)), text)
})

test('vlastnosti dokumentu: co chybí, se vynechá, a údaje z XMP doplní prázdné', () => {
  assert.deepEqual(infoRows(1000, { parseDate }).map(([label]) => label), ['Velikost'])
  const xmp = (key: string) => ({ 'dc:title': 'Z XMP', 'dc:creator': ['Žofie', 'Jiří'], 'xmp:modifydate': '2026-02-02T12:00:00Z', 'xmp:createdate': 'nesmysl' })[key]
  const rows = Object.fromEntries(infoRows(1000, { info: { Title: ' Smlouva ', Author: '', CreationDate: 'D:2026', PDFFormatVersion: '1.7', Subject: 5 }, xmp, parseDate, pages: 3 }))
  assert.deepEqual([rows['Název'], rows['Autor'], rows['Verze PDF'], rows['Počet stran'], rows['Předmět']], ['Smlouva', 'Žofie, Jiří', '1.7', '3', undefined])
  assert.equal(rows['Vytvořeno'], formatTime('2026-01-01T12:00:00Z'))
  assert.equal(rows['Upraveno'], formatTime('2026-02-02T12:00:00Z'))
})
