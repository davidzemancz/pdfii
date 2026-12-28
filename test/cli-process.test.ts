// Sestavená příkazová řádka jako samostatný proces, s atrapou úložiště certifikátů i dotazu.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { identity, samplePdf } from './helpers.ts'
import { program } from './programs.ts'
import { inTemp } from './temp.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const mac = { skip: process.platform !== 'darwin' }

/** `dialog` je program místo osascript, úložiště má jeden certifikát a podpis s ním uživatel vždy zruší. */
async function install(dir: string, dialog: string) {
  const { outputFiles: [{ text }] } = await build({ absWorkingDir: root, entryPoints: ['src/main/cli/index.ts'], write: false, bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], logLevel: 'silent' })
  assert.equal(text.split('/usr/bin/osascript').length, 2, 'cesta k osascript se změnila, test by otevřel opravdový dialog')
  const { cert } = await identity('ec')
  const cli = join(dir, 'app', 'dist', 'cli.cjs')
  mkdirSync(join(dir, 'app', 'dist'), { recursive: true })
  writeFileSync(cli, text.replace('/usr/bin/osascript', program(join(dir, 'osascript'), dialog)))
  symlinkSync(join(root, 'assets'), join(dir, 'app', 'assets'))
  program(join(dir, 'app', 'native', 'bin', 'certstore'), `
    if (args[0] === 'list') console.log(JSON.stringify([{ id: 'a0', cert: '${Buffer.from(cert).toString('base64')}', chain: [] }]))
    else if (args[0] === 'trust') console.log(JSON.stringify(JSON.parse(input()).requests.map(() => false)))
    else process.exit(2)`)
  writeFileSync(join(dir, 'a.pdf'), await samplePdf(false))
  const options = { cwd: dir, env: { ...process.env, HOME: dir } }
  return { cli, options, run: (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { ...options, encoding: 'utf8' }) }
}

test('výstup je JSON, chyby jdou na chybový výstup a návratové kódy odpovídají nápovědě', mac, inTemp(async (dir) => {
  const { run } = await install(dir, 'console.log(require("node:fs").existsSync("souhlas") ? "yes" : "no")')
  assert.equal(run('--help').status, 0)
  assert.equal(JSON.parse(run('certs').stdout)[0].id, 'a0')
  assert.equal(JSON.parse(run('info', 'a.pdf').stdout).pages, 2)
  const wrong = run('podepis')
  assert.deepEqual([wrong.status, wrong.stdout], [1, ''])
  assert.match(wrong.stderr, /^Neznámý příkaz\..*\n$/)
  const missing = run('info', 'neni.pdf')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /neexistuje/)
  const refused = run('sign', 'a.pdf')
  assert.equal(refused.status, 2)
  assert.match(refused.stderr, /odmítl/)
  writeFileSync(join(dir, 'souhlas'), '')
  assert.equal(run('sign', 'a.pdf').status, 2, 'zrušený PIN nebo heslo')
  assert.ok(!existsSync(join(dir, 'a-podepsano.pdf')))
}))

test('ukončený příkaz po sobě nenechá dotaz', mac, inTemp(async (dir) => {
  const { cli, options } = await install(dir, 'require("node:fs").writeFileSync("pid", String(process.pid)); setTimeout(() => {}, 20000)')
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    writeFileSync(join(dir, 'pid'), '')
    const child = spawn(process.execPath, [cli, 'sign', 'a.pdf'], { ...options, stdio: 'ignore' })
    const closed = new Promise((resolve) => child.on('close', resolve))
    let pid = 0
    for (let i = 0; i < 200 && !pid; i++) { await setTimeout(50); pid = Number(readFileSync(join(dir, 'pid'), 'utf8')) }
    assert.ok(pid, 'dotaz se neukázal')
    child.kill(signal)
    assert.equal(await closed, 1)
    const running = () => { try { return process.kill(pid, 0) } catch { return false } }
    for (let i = 0; i < 40 && running(); i++) await setTimeout(50)
    assert.ok(!running(), signal)
  }
}))
