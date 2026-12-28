import assert from 'node:assert/strict'
import child from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { confirmDialog, plain } from '../src/main/cli/confirm.ts'
import { UserError } from '../src/main/errors.ts'
import { noScripts, onWindows } from './programs.ts'
import { inTemp } from './temp.ts'

const mac = { skip: process.platform !== 'darwin' }

/** Místo osascript spustí Node.js, který provede `script`; opravdový dialog se nikdy neotevře. */
async function dialog(script: string, lines: string[]) {
  const { execFile } = child
  const calls: [string, string[]][] = []
  const fake = Object.assign(() => { throw new Error('bez promisify') }, {
    [promisify.custom]: (program: string, args: string[]) => { calls.push([program, args]); return promisify(execFile)(process.execPath, ['-e', script]) },
  })
  child.execFile = fake as never
  syncBuiltinESMExports()
  try {
    return { result: await confirmDialog('native', lines).catch((e: Error) => e), calls }
  } finally {
    child.execFile = execFile
    syncBuiltinESMExports()
  }
}

test('souhlas je jen přesné yes, cokoli jiného znamená ne', mac, async () => {
  for (const [output, expected] of [['yes\\n', true], ['no\\n', false], ['', false], ['yes, but', false], ['Yes', false]] as const) {
    const { result, calls: [[program, args]] } = await dialog(`process.stdout.write('${output}')`, ['Dokument: a\nb', 'c'])
    assert.equal(result, expected, output)
    assert.equal(program, '/usr/bin/osascript')
    assert.deepEqual(args.slice(2), ['Podepsat dokument?', 'Dokument: a b\nc'], 'text jde jako argument, ne do skriptu')
    assert.match(args[1], /default button "Zrušit"/)
  }
})

test('když se dotaz neukáže, vysvětlí proč a neprozradí zdrojový kód skriptu', mac, async () => {
  const before = process.listenerCount('SIGTERM')
  const { result } = await dialog('console.error("No user interaction allowed. (-1713)"); process.exit(1)', ['a'])
  assert.ok(result instanceof UserError)
  assert.match(result.message, /nebyl podepsán/)
  assert.equal((result.cause as Error).message, 'No user interaction allowed. (-1713)')
  assert.equal(process.listenerCount('SIGTERM'), before, 'obsluha signálů se po dotazu odebere')
})

test('na Windows dostane confirm.ps1 řádky jako samostatné argumenty', noScripts, inTemp(async (dir) => {
  const last = 'Dokument: C:\\R&D 100% "x".pdf'
  const ask = (body: string) => onWindows(dir, body, () => confirmDialog('native', ['O podpis žádá', '', last]))
  assert.equal(await ask(`console.log(JSON.stringify(args.slice(-4)) === ${JSON.stringify(JSON.stringify(['Podepsat dokument?', 'O podpis žádá', '', last]))} ? 'yes' : 'no')`), true)
  assert.equal(await ask('console.log("no")'), false)
}))

test('název souboru nemůže rozhodit text dotazu', () => {
  assert.equal(plain('a\u2028b\u2029c'), 'a b c')
  assert.equal(plain('a\nPodpis: b\u202Efdp.pdf'), 'a Podpis: b fdp.pdf')
  for (const space of ['\u3000', '\u2003 ']) assert.equal(plain(`smlouva.pdf${space.repeat(40)}x.pdf`), 'smlouva.pdf x.pdf')
})
