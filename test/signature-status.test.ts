import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Signature } from '../src/shared.ts'
import { signatureChecks, signatureTitle } from '../src/renderer/signature-status.ts'

/** Podpis, na kterém není nic k vytknutí. */
const perfect: Signature = {
  field: 'Podpis1', kind: 'signature', integrity: 'ok', coversWholeFile: true, signer: { name: 'Žofie Příkladová' }, issuer: { name: 'Autorita' },
  time: '2026-12-28T08:00:00.000Z', timeSource: 'timestamp', timestampTrusted: true, trusted: true, certValidAtTime: true,
}
const levels = (change: Partial<Signature>) => signatureChecks({ ...perfect, ...change }).map((c) => c.level)
const text = (change: Partial<Signature>) => signatureChecks({ ...perfect, ...change }).map((c) => c.text).join('\n')

test('samé potvrzení má jen podpis, u kterého je všechno ověřené', () => {
  assert.deepEqual(new Set(levels({})), new Set(['ok']))
  const doubts: Partial<Signature>[] = [
    { integrity: 'broken' }, { integrity: 'unsupported' }, { trusted: false }, { trusted: undefined }, { time: undefined, timeSource: undefined, certValidAtTime: undefined },
    { certValidAtTime: false }, { timeSource: 'signer', timestampTrusted: undefined }, { timestampTrusted: false }, { timestampTrusted: undefined }, { lockBroken: true },
    { coversWholeFile: false, laterChanges: 'signatures' }, { coversWholeFile: false, laterChanges: 'content' }, { coversWholeFile: false }, { problem: 'Něco nezvyklého.' },
  ]
  for (const doubt of doubts) assert.ok(levels(doubt).some((level) => level !== 'ok'), JSON.stringify(doubt))
})

test('porušený a neověřitelný podpis nic nepotvrzuje', () => {
  assert.deepEqual(signatureChecks({ ...perfect, integrity: 'broken', problem: 'Důvod.' }), [{ level: 'bad', text: 'Podpis je porušený. Důvod.' }])
  assert.deepEqual(signatureChecks({ ...perfect, integrity: 'unsupported' }), [{ level: 'warn', text: 'Podpis nelze ověřit.' }])
})

test('dokument změněný po podpisu se nevydává za podepsaný', () => {
  const changed = signatureChecks({ ...perfect, coversWholeFile: false, laterChanges: 'content' })
  assert.ok(changed.some((c) => c.level === 'bad' && /dokument změnil/.test(c.text)))
  assert.ok(!changed.some((c) => /pokrývá celý/.test(c.text)))
  assert.deepEqual(levels({ coversWholeFile: false }), levels({ coversWholeFile: false, laterChanges: 'content' }), 'co se nepodařilo posoudit, je změna')
  assert.match(text({ coversWholeFile: false, laterChanges: 'signatures' }), /přibyly další podpisy/)
  assert.ok(!levels({ coversWholeFile: false, laterChanges: 'none' }).includes('bad'))
})

test('neznámá důvěryhodnost se liší od nedůvěryhodného vydavatele', () => {
  assert.match(text({ trusted: false }), /není důvěryhodný/)
  assert.doesNotMatch(text({ trusted: undefined }), /není důvěryhodný/)
  assert.match(text({ timestampTrusted: false }), /jeho vydavatel není důvěryhodný/)
  assert.doesNotMatch(text({ timestampTrusted: undefined }), /není důvěryhodný/)
})

test('u času je poznat, odkud je a co z něj neplyne', () => {
  assert.match(text({ time: undefined }), /Čas podpisu není uvedený/)
  assert.match(text({ timeSource: 'signer' }), /z počítače podepisujícího$/m)
  assert.match(text({ timeSource: 'signer', certExpired: true }), /už vypršel/)
  assert.doesNotMatch(text({ certExpired: true }), /vypršel/, 'čas z razítka platí i po vypršení')
})

test('jméno bez certifikátu je jen tvrzení', () => {
  assert.deepEqual(signatureTitle(perfect), { title: 'Žofie Příkladová' })
  assert.deepEqual(signatureTitle({ ...perfect, issuer: undefined }), { title: 'Neověřený podpis', claim: 'Uvedené jméno: Žofie Příkladová' })
  assert.deepEqual(signatureTitle({ ...perfect, signer: undefined, issuer: undefined }), { title: 'Neověřený podpis', claim: undefined })
  assert.equal(signatureTitle({ ...perfect, kind: 'timestamp' }).title, 'Časové razítko: Žofie Příkladová')
})
