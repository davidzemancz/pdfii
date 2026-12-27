// Vytvoří podepsaný seznam souborů pro aktualizace: node scripts/release.mjs <složka> <tag>
// Soukromý klíč (PEM, Ed25519) čeká v proměnné PDFII_UPDATE_KEY.
import { createHash, createPrivateKey } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readManifest, signManifest } from '../src/main/update.ts'

const [dir, tag] = process.argv.slice(2)
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
if (tag !== `v${version}`) throw new Error(`Tag ${tag} neodpovídá verzi ${version} v package.json.`)
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Verze musí mít tvar 1.2.3.')
if (!process.env.PDFII_UPDATE_KEY) throw new Error('Chybí klíč PDFII_UPDATE_KEY.')

const file = (suffix) => {
  const name = `PDF-${version}-${suffix}`
  return { name, sha256: createHash('sha256').update(readFileSync(join(dir, name))).digest('hex') }
}
const manifest = { version, files: { 'darwin-arm64': file('arm64-update.zip'), 'win32-x64': file('x64.exe') } }
const text = signManifest(manifest, createPrivateKey(process.env.PDFII_UPDATE_KEY))
readManifest(text) // jiný klíč by nainstalované aplikace odmítly
writeFileSync(join(dir, 'update.json'), text)
