import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findMatches, readText } from '../src/renderer/search.ts'

type Part = string | { str: string; hasEOL: boolean }
const line = (str: string) => ({ str, hasEOL: true })
const page = (...parts: Part[]) => readText(parts.map((part) => (typeof part === 'string' ? { str: part, hasEOL: false } : part)))
/** Nalezené úseky tak, jak jsou v původním textu. */
function found(query: string, ...parts: Part[]): string[] {
  const texts = parts.map((part) => (typeof part === 'string' ? part : part.str))
  return findMatches(page(...parts), query).map(({ start, end }) => (start.item === end.item
    ? texts[start.item].slice(start.offset, end.offset)
    : [texts[start.item].slice(start.offset), ...texts.slice(start.item + 1, end.item), texts[end.item].slice(0, end.offset)].join('|')))
}

test('hledání najde text bez diakritiky, přes úseky i konec řádku', () => {
  assert.deepEqual(found('příliš žluťoučký kůň', 'PŘÍLIŠ ', line('žluťoučký'), 'kun'), ['PŘÍLIŠ |žluťoučký|kun'])
  assert.deepEqual(found('smlouva', 'smlou', 'va'), ['smlou|va'])
  assert.deepEqual(found('1 000 kc', 'cena 1\u00a0000\u00a0Kč'), ['1\u00a0000\u00a0Kč'])
  assert.deepEqual(found('neni', 'smlouva'), [])
})

test('slovo rozdělené na konci řádku se najde celé i s rozdělovníkem', () => {
  assert.deepEqual(found('smlouvy', 'podle ', line('smlou-'), 'vy a příloh'), ['smlou-|vy'])
  assert.deepEqual(found('smlouvy', 'podle smlou-', line(''), 'vy'), ['smlou-||vy'], 'konec řádku jako samostatný úsek')
  assert.deepEqual(found('e-mail', line('e-'), 'mail'), ['e-|mail'])
  assert.deepEqual(found('email', line('e-'), 'mail'), ['e-|mail'])
  assert.deepEqual(found('mail', line('e-'), 'mail'), ['mail'], 'každý výskyt jen jednou')
  assert.deepEqual(found('2024 2025', line('2024-'), '2025'), [], 'mezi číslicemi to rozdělovník není')
  assert.equal(findMatches(page('konec -', line(''), 'zacatek'), 'konec zacatek').length, 0)
})

test('neviditelné znaky uvnitř slova nevadí', () => {
  assert.deepEqual(found('smlouva', 'smlou\u00adva'), ['smlou\u00adva'])
  assert.deepEqual(found('smlouva', 'smlou\u200bva'), ['smlou\u200bva'])
})

test('výskyt končí za celým písmenem i s jeho diakritikou', () => {
  assert.deepEqual(found('kč', 'Kc\u030c xyz'), ['Kc\u030c'])
  assert.deepEqual(found('😀', 'a😀b'), ['😀'])
  assert.deepEqual(found('i', 'İstanbul'), ['İ'])
})

test('opakované výskyty se nepřekrývají a prázdný dotaz nic nenajde', () => {
  assert.equal(findMatches(page('aaaa'), 'aa').length, 2)
  assert.deepEqual(findMatches(page('aaaa'), '  '), [])
  assert.deepEqual(findMatches(page(), 'a'), [])
})
