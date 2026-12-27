import { randomBytes } from 'node:crypto'
import { access, constants, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

const real = (path: string) => realpath(path).catch(() => resolve(path))

export const isWritable = async (path: string) => {
  const target = await real(path)
  return Promise.all([access(target, constants.W_OK), access(dirname(target), constants.W_OK)]).then(() => true, () => false)
}

/**
 * Zapíše soubor najednou: při chybě zůstane na disku původní obsah.
 * `opened` je dokument, ze kterého podpis vznikl; jeho mezitím změněnou verzi nepřepíše.
 */
export async function saveFile(path: string, bytes: Uint8Array, opened: { path: string; bytes: Uint8Array }) {
  const target = await real(path)
  const existing = await stat(target).catch(() => undefined)
  if (existing && target.toLowerCase() === (await real(opened.path)).toLowerCase()
    && Buffer.compare(await readFile(target), opened.bytes) !== 0) {
    throw new Error('Dokument se od otevření změnil, proto nebyl přepsán. Otevřete ho znovu a podepište.')
  }
  const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: existing?.mode })
    await rename(temporary, target)
  } catch (e) {
    await rm(temporary, { force: true })
    throw new Error(`Dokument se nepodařilo uložit (${(e as NodeJS.ErrnoException).code ?? e}). Není otevřený v jiném programu?`)
  }
}
