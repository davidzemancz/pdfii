import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

rmSync('dist', { recursive: true, force: true })
const node = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], metafile: true }
const results = await Promise.all([
  build({ ...node, entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs' }),
  build({ ...node, entryPoints: ['src/main/cli/index.ts'], outfile: 'dist/cli.cjs' }),
  build({ ...node, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' }),
  build({ entryPoints: ['src/renderer/app.ts'], outfile: 'dist/renderer/app.js', bundle: true, format: 'esm', target: 'chrome140', metafile: true }),
])
for (const f of ['index.html', 'style.css']) cpSync(`src/renderer/${f}`, `dist/renderer/${f}`)
cpSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'dist/renderer/pdf.worker.mjs')
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(`node_modules/pdfjs-dist/${d}`, `dist/renderer/${d}`, { recursive: true })

// Licence knihoven, které jsou součástí sestavených souborů. Písma a moduly wasm mají svoje licence u sebe, Electron je přidává sám.
const packages = new Set(results.flatMap(({ metafile }) => Object.keys(metafile.inputs)).flatMap((path) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path) ?? []))
writeFileSync('dist/LICENSES.txt', [...packages].sort().map((dir) => {
  const { name, version, license, author, homepage } = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'))
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f))
  const text = file ? readFileSync(`${dir}/${file}`, 'utf8').trim() : `${license}, ${author?.name ?? author ?? 'autor neuveden'}, ${homepage ?? ''}`
  return `${name} ${version} (${license})\n\n${text}\n`
}).join(`\n${'-'.repeat(80)}\n\n`))

if (process.platform === 'darwin') {
  mkdirSync('native/bin', { recursive: true })
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64'
  for (const name of ['certstore', 'defaultapp']) {
    execFileSync('swiftc', ['-O', '-target', `${arch}-apple-macosx13.3`, `native/mac/${name}.swift`, '-o', `native/bin/${name}`], { stdio: 'inherit' })
  }
}
