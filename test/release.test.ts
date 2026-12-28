import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { download } from '../src/main/update.ts'
import { inTemp } from './temp.ts'

const path = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url))
const { version } = JSON.parse(readFileSync(path('package.json'), 'utf8'))
const foreign = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string

function release(dir: string, tag: string, key?: string): string {
  const { PDFII_UPDATE_KEY: _, ...env } = process.env
  const { status, stderr } = spawnSync(process.execPath, [path('scripts/release.mjs'), dir, tag], { env: key ? { ...env, PDFII_UPDATE_KEY: key } : env, encoding: 'utf8' })
  assert.notEqual(status, 0)
  return stderr
}

test('vydání odmítne jiný tag, chybějící i cizí klíč a neúplné soubory', inTemp((dir) => {
  const [full, empty] = [join(dir, 'uplne'), join(dir, 'prazdne')]
  for (const folder of [full, empty]) mkdirSync(folder)
  for (const suffix of ['arm64-update.zip', 'x64.exe']) writeFileSync(join(full, `PDF-${version}-${suffix}`), suffix)
  assert.match(release(full, 'v9.9.9', foreign), /neodpovídá/)
  assert.match(release(full, `v${version}`), /Chybí klíč/)
  assert.match(release(full, `v${version}`, foreign), /nesouhlasí/)
  assert.ok(!existsSync(join(full, 'update.json')))
  assert.match(release(empty, `v${version}`, foreign), /ENOENT/)
}))

test('název souboru v seznamu nevyvede stahování ze složky', inTemp(async (dir) => {
  const file = { name: '../../zlo.zip', sha256: createHash('sha256').update('x').digest('hex') }
  assert.equal(await download('', join(dir, 'update'), file, async () => new Response('x')), join(dir, 'update', 'zlo.zip'))
}))
