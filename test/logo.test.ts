import assert from 'node:assert/strict'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createLogoStore } from '../src/main/logo.ts'
import { createSettings } from '../src/main/settings.ts'
import { inTemp } from './temp.ts'

const assets = fileURLToPath(new URL('../assets', import.meta.url))

test('vlastní logo se použije, jen když ho uživatel zvolil a pořád existuje', inTemp(async (dir) => {
  const logos = createLogoStore(assets, dir, createSettings(dir))
  const choice = async () => { const { choice, hasCustom, image } = await logos.info(); return [choice, hasCustom, !!image] }
  assert.deepEqual(await choice(), ['mline', false, true])
  logos.choose('custom')
  assert.deepEqual(await choice(), ['mline', false, true], 'soubor s vlastním logem chybí')
  copyFileSync(join(assets, 'mline-logo.png'), join(dir, 'logo.png'))
  assert.deepEqual(await choice(), ['custom', true, true])
  logos.choose('none')
  assert.deepEqual(await choice(), ['none', true, false])
  assert.equal(await logos.read(), undefined)
}))
