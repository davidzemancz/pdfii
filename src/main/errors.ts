// Chybové hlášky. Text cizích chyb (Node.js, systém, knihovny) je anglický a technický, proto se uživateli neukazuje.

/** Chyba, jejíž text je určený uživateli. */
export class UserError extends Error {}

/** Pro `.catch()`: cizí chybu nahradí textem pro uživatele a nechá ji jako příčinu, chybu s vlastním textem pustí dál. */
export const failWith = (message: string) => (e: unknown): never => {
  throw e instanceof UserError ? e : new UserError(message, { cause: e })
}

const NO_ACCESS = 'Soubor je otevřený v jiném programu, nebo k němu nemáte přístup.'
const REASONS: Record<string, string> = {
  ENOENT: 'Soubor nebo složka už neexistuje.',
  EISDIR: 'Je to složka, ne soubor.',
  EACCES: NO_ACCESS, EPERM: NO_ACCESS, EBUSY: NO_ACCESS,
  EROFS: 'Disk je jen pro čtení.',
  ENOSPC: 'Na disku není dost místa.',
  ENAMETOOLONG: 'Název souboru je příliš dlouhý.',
}

/** Text pro uživatele. `failure` říká, co se nepovedlo; použije se, když chyba vlastní text pro uživatele nemá. */
export function describeError(e: unknown, failure: string): string {
  const own = e instanceof UserError
  if (!own || e.cause) console.error(failure, e)
  if (own) return e.message
  const { code, syscall } = (e ?? {}) as NodeJS.ErrnoException
  if (syscall?.startsWith('spawn')) return failure // důvod se týká pomocného programu, ne souboru uživatele
  // Kód systémové chyby pomůže při hledání příčiny, ERR_… a UNKNOWN nikomu nic neřeknou.
  const reason = REASONS[code ?? ''] ?? (/^E[A-Z0-9]+$/.test(code ?? '') ? `Kód chyby: ${code}.` : '')
  return `${failure} ${reason}`.trim()
}
