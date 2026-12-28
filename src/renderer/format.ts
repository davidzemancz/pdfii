// Údaje o dokumentu tak, jak je uživatel čte.
export const formatTime = (iso: string) => new Date(iso).toLocaleString('cs-CZ', { dateStyle: 'long', timeStyle: 'medium' })
export const formatDate = (iso: string) => new Date(iso).toLocaleDateString('cs-CZ')
export const formatSize = (bytes: number) => (bytes < 1e6
  ? `${Math.ceil(bytes / 1e3).toLocaleString('cs-CZ')} kB`
  : `${(bytes / 1e6).toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} MB`)

/** Co o dokumentu zjistil pdf.js; u zaheslovaného nebo poškozeného nic. */
export interface Metadata {
  info?: Record<string, unknown>
  /** Údaj z XMP; hodnot může být víc. */
  xmp?: (key: string) => string | string[] | null | undefined
  parseDate: (value: string) => Date | null
  pages?: number
}

/** Řádky vlastností dokumentu, bez těch, které chybí. Novější dokumenty mívají údaje jen v XMP. */
export function infoRows(size: number, { info = {}, xmp = () => '', parseDate, pages }: Metadata): [label: string, value: string][] {
  const own = (key: string) => (typeof info[key] === 'string' ? info[key] : '')
  const fromXmp = (key: string) => [xmp(key) ?? ''].flat().join(', ').trim()
  const read = (key: string, other: string) => own(key).trim() || fromXmp(other)
  const time = (key: string, other: string) => {
    const date = parseDate(own(key)) ?? new Date(fromXmp(other))
    return Number.isNaN(date.getTime()) ? '' : formatTime(date.toISOString())
  }
  const rows: [string, string][] = [
    ['Název', read('Title', 'dc:title')],
    ['Autor', read('Author', 'dc:creator')],
    ['Předmět', read('Subject', 'dc:description')],
    ['Klíčová slova', read('Keywords', 'pdf:keywords')],
    ['Vytvořeno', time('CreationDate', 'xmp:createdate')],
    ['Upraveno', time('ModDate', 'xmp:modifydate')],
    ['Aplikace', read('Creator', 'xmp:creatortool')],
    ['Tvůrce PDF', read('Producer', 'pdf:producer')],
    ['Verze PDF', own('PDFFormatVersion')],
    ['Počet stran', pages ? String(pages) : ''],
    ['Velikost', formatSize(size)],
  ]
  return rows.filter(([, value]) => value)
}
