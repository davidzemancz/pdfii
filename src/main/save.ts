import { randomBytes } from 'node:crypto'
import { access, constants, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { describeError, UserError } from './errors.ts'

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

export const isWritable = async (path: string) => {
  const target = await real(path)
  return Promise.all([access(target, constants.W_OK), access(dirname(target), constants.W_OK)]).then(() => true, () => false)
}

/**
 * Zapíše soubor najednou: při chybě zůstane na disku původní obsah.
 * `opened` je dokument, ze kterého podpis vznikl; jeho mezitím změněnou verzi nepřepíše.
 * Bez `replace` nepřepíše ani žádný jiný soubor, i kdyby vznikl až na poslední chvíli.
 */
export async function saveFile(path: string, bytes: Uint8Array, opened: { path: string; bytes: Uint8Array }, replace: boolean) {
  const target = await real(path)
  const existing = await stat(target).catch(() => undefined)
  if (existing && await isSameFile(target, opened.path)
    && Buffer.compare(await readFile(target), opened.bytes) !== 0) {
    throw new UserError('Dokument se od otevření změnil, proto nebyl přepsán. Otevřete ho znovu a podepište.')
  }
  const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(4).toString('hex')}.tmp`)
  let reserved = false
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: existing?.mode })
    if (!replace) {
      await writeFile(target, '', { flag: 'wx' }) // zabere název, přejmenování by cizí soubor přepsalo
      reserved = true
    }
    await rename(temporary, target)
  } catch (e) {
    await rm(temporary, { force: true })
    if (reserved) await rm(target, { force: true })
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
