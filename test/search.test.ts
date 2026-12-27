import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findMatches, readText } from '../src/renderer/search.ts'

test('hledání najde text bez diakritiky, přes úseky i konec řádku', () => {
  const parts = [{ str: 'Žluťoučký  kůň', hasEOL: true }, { str: 'pěl ', hasEOL: false }, { str: 'ódy.', hasEOL: true }, { str: 'KŮŇ', hasEOL: false }]
  const page = readText(parts)
  const found = (query: string) => findMatches(page, query).map(({ start, end }) => [start.item, start.offset, end.item, end.offset])
  assert.deepEqual(found('kun'), [[0, 11, 0, 14], [3, 0, 3, 3]])
  assert.deepEqual(found(' Kůň pěl  ODY'), [[0, 11, 2, 3]])
  assert.deepEqual(found('zlutoucky kun'), [[0, 0, 0, 14]])
  assert.deepEqual(found('pes'), [])
  assert.deepEqual(found('  '), [])
  // Písmeno a háček jako dva znaky.
  assert.deepEqual(findMatches(readText([{ str: 'c\u030Cáp', hasEOL: false }]), 'čáp'), [{ start: { item: 0, offset: 0 }, end: { item: 0, offset: 4 } }])
})
