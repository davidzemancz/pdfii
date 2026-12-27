import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Test s dočasnou složkou, která se po něm smaže. */
export const inTemp = (work: (dir: string) => unknown) => async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdfii-'))
  try { await work(dir) } finally { rmSync(dir, { recursive: true }) }
}
