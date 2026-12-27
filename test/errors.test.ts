import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { describeError, failWith, UserError } from '../src/main/errors.ts'
import { inTemp } from './temp.ts'

test('uživatel uvidí jen české hlášky', inTemp(async (dir) => {
  const failure = 'Dokument se nepodařilo otevřít.'
  const reading = (path: string) => readFile(path).then(() => assert.fail(), (e) => describeError(e, failure))
  assert.equal(await reading(join(dir, 'neni.pdf')), `${failure} Soubor nebo složka už neexistuje.`)
  assert.equal(await reading(dir), `${failure} Je to složka, ne soubor.`)
  assert.equal(describeError(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }), failure), `${failure} Kód chyby: EIO.`)
  assert.equal(describeError(Object.assign(new Error('Command failed'), { code: 1 }), failure), failure)
  assert.equal(describeError(Object.assign(new Error('x'), { code: 'ERR_FS_FILE_TOO_LARGE' }), failure), failure)
  assert.equal(describeError(undefined, failure), failure)
  assert.equal(describeError(new UserError('Soubor není PDF.', { cause: new Error('detail') }), failure), 'Soubor není PDF.')
}))

test('chyba pomocného programu se nevydává za chybu souboru', inTemp(async (dir) => {
  const failure = 'Certifikáty se nepodařilo načíst.'
  const file = join(dir, 'soubor')
  await writeFile(file, '')
  for (const program of [join(dir, 'neni'), join(file, 'neni')]) {
    await assert.rejects(async () => promisify(execFile)(program), (e) => describeError(e, failure) === failure)
  }
}))

test('náhradní hláška nepřepíše chybu, která má vlastní text', () => {
  const [own, foreign] = [new UserError('Podepisování bylo zrušeno.'), new Error('detail')]
  assert.throws(() => failWith('Nepovedlo se.')(own), (e) => e === own)
  assert.throws(() => failWith('Nepovedlo se.')(foreign), (e) => e instanceof UserError && e.message === 'Nepovedlo se.' && e.cause === foreign)
})
