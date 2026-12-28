// Spolupráce s ostatními programy: PowerShell, výchozí aplikace a sdílení.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { isDefaultApp, makeDefaultApp } from '../src/main/default-app.ts'
import { UserError } from '../src/main/errors.ts'
import { powershell, runPowershell } from '../src/main/powershell.ts'
import type * as Share from '../src/main/share.ts'
import { noScripts, onWindows, program } from './programs.ts'
import { inTemp } from './temp.ts'

const mac = { skip: process.platform !== 'darwin' }

test('skript PowerShellu dostane argumenty beze změny', noScripts, inTemp(async (dir) => {
  const path = 'C:\\R&D 100% ^"žluťoučký".pdf'
  await onWindows(dir, 'console.log(JSON.stringify(args))', async () => {
    const { stdout } = await runPowershell('/n', 'share', 'copy', path)
    assert.deepEqual(JSON.parse(stdout), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '/n/win/share.ps1', 'copy', path])
  })
}))

test('Windows PowerShell nezdědí moduly z PowerShellu 7', (t) => {
  t.after(() => { delete process.env.PSModulePath })
  process.env.PSModulePath = 'C:\\Program Files\\PowerShell\\7\\Modules'
  const [, , { env }] = powershell('a.ps1')
  assert.deepEqual(Object.keys(env).filter((name) => /psmodulepath/i.test(name)), [])
  assert.equal(Object.keys(env).length, Object.keys(process.env).length - 1)
})

test('výchozí aplikace: rozhoduje výsledný stav, ne chyba systému', mac, inTemp(async (dir) => {
  const answer = (body: string) => program(join(dir, 'bin', 'defaultapp'), body)
  const never = async () => assert.fail('nemá nic otevírat')
  answer('console.log(args[0] === "set" && args[1] === "/Applications/PDF.app")')
  assert.match(await makeDefaultApp(dir, never, '/Applications/PDF.app'), /otevírá tato aplikace/)
  answer('console.log("false")')
  await assert.rejects(makeDefaultApp(dir, never, '/Applications/PDF.app'), (e) => e instanceof UserError && /beze změny/.test(e.message))
  answer('console.log(args[0] === "get")')
  assert.equal(await isDefaultApp(dir, '/x'), true)
}))

/** Modul načtený znovu, jako by běžel na Windows. Systém si zjišťuje jen při načtení. */
const fresh = <T>(name: string): Promise<T> => import(`../src/main/${name}.ts?windows`)

test('na Windows se jen otevře Nastavení', noScripts, inTemp(async (dir) => {
  const urls: string[] = []
  const text = await onWindows(dir, '', async () => (await fresh<{ makeDefaultApp: typeof makeDefaultApp }>('default-app')).makeDefaultApp(dir, async (url) => { urls.push(url) }, 'C:\\PDF.exe'))
  assert.match(text, /Nastavení/)
  assert.equal(urls.length, 1)
  assert.match(urls[0], /^ms-settings:defaultapps/)
}))

test('sdílení na Windows: Outlook, jinak schránka a nová zpráva', noScripts, inTemp(async (dir) => {
  const opened: string[] = []
  let refuse = false
  Object.assign(globalThis, { testShell: { async openExternal(url: string) { opened.push(url); if (refuse) throw new Error('nejde') } } })
  const hooks = registerHooks({
    resolve: (specifier, context, next) => (specifier === 'electron' ? { url: 'data:text/javascript,export const shell = globalThis.testShell', shortCircuit: true } : next(specifier, context)),
  })
  try {
    const [path, log] = [join(dir, 'a.pdf'), join(dir, 'log')]
    writeFileSync(path, '')
    const share = (target: Share.ShareTarget, body = '', file = path) => {
      writeFileSync(log, '')
      opened.length = 0
      return onWindows(dir, `require('node:fs').appendFileSync(${JSON.stringify(log)}, args.slice(5).join(' ') + '\\n');${body}`, async () => (await fresh<typeof Share>('share')).shareFile('/n', target, file))
    }
    const done = () => [readFileSync(log, 'utf8').trim().split('\n'), opened]
    assert.equal(await share('email'), undefined)
    assert.deepEqual(done(), [[`outlook ${path}`], []])
    assert.match((await share('email', 'process.exit(args[5] === "outlook" ? 1 : 0)'))!, /Ctrl\+V/)
    assert.deepEqual(done(), [[`outlook ${path}`, `copy ${path}`], ['mailto:']])
    assert.match((await share('whatsapp'))!, /WhatsAppu/)
    assert.deepEqual(done(), [[`copy ${path}`], ['whatsapp://']])
    refuse = true
    await assert.rejects(share('whatsapp'), /WhatsApp se nepodařilo otevřít/)
    await assert.rejects(share('copy', '', join(dir, 'neni.pdf')), { code: 'ENOENT' })
  } finally {
    hooks.deregister()
  }
}))
