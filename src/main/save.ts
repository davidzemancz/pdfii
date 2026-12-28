import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, chmod, constants, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describeError, UserError } from './errors.ts'

/** Cesta bez odkazů. Soubor nemusí existovat, pak se cesta jen doplní na celou. */
const real = (path: string) => realpath(path).catch(() => resolve(path))

const comparable = (path: string) => path.normalize('NFC').toLowerCase()

/** Názvy lišící se jen velikostí písmen patří na většině disků stejnému souboru, na některých ale dvěma různým. */
export async function isSameFile(a: string, b: string): Promise<boolean> {
  const [first, second] = [await real(a), await real(b)]
  if (first === second) return true
  if (comparable(first) !== comparable(second)) return false
  const [x, y] = await Promise.all([first, second].map((path) => stat(path).catch(() => undefined)))
  return !!x && !!y && x.dev === y.dev && x.ino === y.ino
}

export const exists = (path: string) => stat(path).then(() => true, () => false)
export const isFolder = (path: string) => stat(path).then((s) => s.isDirectory(), () => false)

/** Zapisovat se musí dát i do složky, vzniká v ní dočasný soubor. Na Windows se pozná jen atribut „jen pro čtení“, ne oprávnění. */
export const isWritable = async (path: string) => {
  const target = await real(path)
  return Promise.all([access(target, constants.W_OK), access(dirname(target), constants.W_OK)]).then(() => true, () => false)
}

/** Dokument, ze kterého vychází to, co se ukládá: jeho cesta a obsah v okamžiku otevření. */
interface Opened { path: string; bytes: Uint8Array }

/** Na disku je pořád to, co se otevřelo. */
export const isUnchanged = async ({ path, bytes }: Opened) => Buffer.compare(await readFile(path), bytes) === 0

/** Odmítne přepsat dokument, který od otevření změnil někdo jiný. Jiných souborů v `target` si nevšímá. */
export async function checkUnchanged(target: string, opened: Opened) {
  if (await exists(target) && await isSameFile(target, opened.path) && !await isUnchanged({ ...opened, path: target })) {
    throw new UserError('Dokument se od otevření změnil, proto nebyl přepsán. Otevřete ho znovu a podepište.')
  }
}

/** Založí soubor s vlastnostmi původního: na macOS se značkami z Finderu, sdílením a datem vytvoření. */
async function copyAttributes(original: string, copy: string) {
  if (process.platform !== 'darwin') return
  try {
    await promisify(execFile)('/bin/cp', ['-p', original, copy]) // copyFile z Node.js je nepřenese
    await chmod(copy, 0o600)
  } catch (e) { // některé síťové disky to neumí; podpis je důležitější
    console.error('Vlastnosti souboru:', e)
    await rm(copy, { force: true })
  }
}

/**
 * Zapíše soubor najednou: obsah vznikne v dočasném souboru vedle a ten pak nahradí původní. Při chybě tak zůstane na disku
 * původní obsah. Zachová přístupová práva, na Windows ale ne oprávnění nastavená jen tomuto souboru.
 * `opened` je dokument, ze kterého podpis vznikl; jeho mezitím změněnou verzi nepřepíše.
 * Bez `replace` nepřepíše ani žádný jiný soubor, i kdyby vznikl až na poslední chvíli.
 */
export async function saveFile(path: string, bytes: Uint8Array, opened: Opened, replace: boolean) {
  const target = await real(path)
  const existing = await stat(target).catch(() => undefined)
  const temporary = join(dirname(target), `.pdfii-${randomBytes(8).toString('hex')}.tmp`) // delší název by se k dlouhému nevešel
  let reserved = false
  try {
    if (existing?.isFile()) await copyAttributes(target, temporary)
    await writeFile(temporary, bytes, { flush: true }) // bez toho by po výpadku proudu mohl zůstat prázdný
    if (existing) await chmod(temporary, existing.mode & 0o777)
    await checkUnchanged(target, opened) // až teď, zápis velkého souboru chvíli trvá
    if (!replace) {
      await writeFile(target, '', { flag: 'wx' }) // zabere název, přejmenování by cizí soubor přepsalo
      reserved = true
    }
    await rename(temporary, target)
  } catch (e) {
    await rm(temporary, { force: true })
    if (reserved) await rm(target, { force: true })
    if (e instanceof UserError) throw e
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new UserError(`Soubor ${basename(target)} už existuje, proto nebyl přepsán. Zvolte jiný název.`)
    throw new UserError(`${describeError(e, 'Dokument se nepodařilo uložit.')} Zkuste ho uložit jako kopii do jiné složky.`)
  }
}

const windows = process.platform === 'win32'
const FORBIDDEN = windows ? /[\\/:*?"<>|]/ : /[/:]/
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i // Windows takový soubor vytvoří, ale pak ho neotevře ani nesmaže

/** Přejmenuje soubor v jeho složce a vrátí novou cestu. Příponu zachová, jiný soubor nepřepíše. */
export async function renameFile(path: string, newName: string): Promise<string> {
  const name = newName.replace(/[\x00-\x1f]/g, ' ').trim()
  const [forbidden] = FORBIDDEN.exec(name) ?? []
  if (forbidden) throw new UserError(`Název souboru nesmí obsahovat znak ${forbidden}`)
  if (!name || name.startsWith('.')) throw new UserError('Název souboru nesmí být prázdný ani začínat tečkou.')
  if (windows && RESERVED.test(name)) throw new UserError('Tento název Windows nepovoluje. Zvolte jiný.')
  if (name.length > 250) throw new UserError('Název souboru je příliš dlouhý.')
  const extension = extname(path)
  const target = join(dirname(path), extname(name).toLowerCase() === extension.toLowerCase() ? name : name + extension)

  const existing = await lstat(target).catch(() => undefined)
  // Když se mění jen velikost písmen, najde se na většině disků ten samý soubor.
  const itself = existing && comparable(target) === comparable(path) && existing.ino === (await lstat(path)).ino
  if (existing && !itself) throw new UserError(`Soubor ${basename(target)} už ve složce je. Zvolte jiný název.`)
  await rename(path, target)
  return target
}
