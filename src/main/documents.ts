// Otevřené dokumenty, každý má v okně svou kartu.
import { UserError } from './errors.ts'
import { isSameFile } from './save.ts'
import { readPdf, type PdfFile } from './signing.ts'

/** Dokument a to, co se zjistilo o jeho obsahu. */
type Inspected<R> = PdfFile & { report: R }
/** `version` se změní s každým obsahem, aby se nepodepsal jiný, než jaký uživatel vidí. */
export type OpenFile<R> = Inspected<R> & { readonly version: number }

/** `inspect` prohlédne obsah dokumentu, než se přidá mezi otevřené. */
export function createDocuments<R>(inspect: (file: PdfFile) => Promise<R>) {
  const files = new Map<number, OpenFile<R>>()
  let lastId = 0
  let lastVersion = 0
  let signing: number | undefined

  async function find(path: string): Promise<number | undefined> {
    for (const [id, file] of files) if (await isSameFile(file.path, path)) return id
    return undefined
  }

  function get(id: number): OpenFile<R> {
    const file = files.get(id)
    if (!file) throw new UserError('Dokument už není otevřený.')
    return file
  }

  return {
    find,
    get,
    /** Už otevřený soubor zůstane ve své kartě. Dokument vrátí, jen když je nový nebo se od otevření změnil. */
    async open(path: string): Promise<{ id: number; file?: OpenFile<R> }> {
      const known = await find(path)
      const current = () => (known === undefined ? undefined : files.get(known)) // karta se mezitím může zavřít
      const before = current()
      const read = await readPdf(path)
      if (before && current() && Buffer.compare(before.bytes, read.bytes) === 0) return { id: known! }
      const file = { ...read, version: ++lastVersion, report: await inspect(read) }
      const now = current()
      if (now && (now !== before || signing === known)) return { id: known! } // mezitím se podepsal, přejmenoval, nebo se podepisuje
      const id = now ? known! : ++lastId
      files.set(id, file)
      return { id, file }
    },
    /** Podepíše dokument pomocí `work`. Výsledek patří jemu, i když se mezitím otevře nebo zobrazí jiný. */
    async sign(id: number, version: number, work: (file: OpenFile<R>) => Promise<Inspected<R> | null>): Promise<OpenFile<R> | null> {
      const document = get(id)
      if (document.version !== version) throw new UserError('Dokument se mezitím změnil. Zkontrolujte ho a podepište znovu.')
      if (signing !== undefined) throw new UserError('Nejdřív dokončete podpis jiného dokumentu.')
      signing = id
      try {
        const signed = await work(document)
        if (!signed) return null
        const file = { ...signed, version: ++lastVersion }
        if (files.has(id)) files.set(id, file)
        return file
      } finally {
        signing = undefined
      }
    },
    /** Zapíše novou cestu přejmenovaného souboru. */
    rename(id: number, path: string) {
      const file = files.get(id)
      if (file) files.set(id, { ...file, path }) // nový objekt, aby změnu poznalo i souběžné otevírání
    },
    isSigning: () => signing !== undefined,
    close: (id: number) => { files.delete(id) },
  }
}
