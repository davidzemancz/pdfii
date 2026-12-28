import { dirname, extname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { PDFPage } from 'pdf-lib'
import { MIN_STAMP, STAMP, type CertInfo, type Placement, type Signature } from '../../shared.ts'
import { SigningCancelled } from '../certstore/index.ts'
import { UserError } from '../errors.ts'
import { checkAllowed, readAllowed } from '../pdf/fields.ts'
import { loadPdf } from '../pdf/incremental.ts'
import { pageSize, toPdfRect } from '../pdf/pages.ts'
import { exists, isFolder, isSameFile } from '../save.ts'
import { copyName, readPdf, type ListedCert, type Signing } from '../signing.ts'

const HELP = `Podepisování PDF certifikátem ze systémového úložiště.

  pdfii certs                  vypíše certifikáty k podepisování, i ty, které právě
                               neplatí (usable je false)
  pdfii info <soubor>          vypíše rozměry stran a podpisy v dokumentu
  pdfii sign <soubor> [volby]  podepíše dokument

Volby pro sign:
  --at "strana,x,y[,šířka,výška]"  místo viditelného podpisu, bez něj je podpis neviditelný
  --cert <id>                      certifikát z pdfii certs, povinný jen když je platných víc
  --out <soubor>                   kam dokument uložit, jinak vznikne vedle původního
                                   kopie s názvem končícím na -podepsano.pdf

Strany se číslují od 1. Rozměry jsou v bodech (1/72 palce), x a y se měří od levého
horního rohu strany k levému hornímu rohu podpisu. Bez velikosti má podpis ${STAMP.width},${STAMP.height}.
Původní soubor se přepíše, jen když je uvedený v --out. Jiný existující soubor se nepřepíše.

Každý podpis musí uživatel potvrdit v okně, které se mu ukáže na obrazovce. Příkaz na něj
čeká, nechte mu proto několik minut. Systém se pak může zeptat ještě na heslo nebo PIN.

Výsledek je JSON na standardním výstupu, chyba je text na chybovém výstupu.
Návratový kód: 0 hotovo, 1 chyba, 2 uživatel podpis odmítl nebo zrušil zadání hesla či PINu.

Co znamenají údaje o podpisech ve výstupu info a sign:
  integrity         ok neporušený, broken porušený, unsupported ho nejde ověřit
  coversWholeFile   podpis kryje celý soubor; když ne, laterChanges říká, co přibylo potom:
                    none nic viditelného, signatures další podpisy, content změnil se obsah
  lockBroken        podpis další změny zakázal, a přesto nějaké přibyly
  trusted           vydavatel certifikátu je důvěryhodný; když chybí, systém to neposoudil
  timeSource        signer čas uvedl podepisující, timestamp je z časového razítka
  allowedSignature  jaký podpis jde přidat: any, invisible jen neviditelný, none žádný`

interface Context {
  signing: Signing
  /** Ukáže uživateli, co se má podepsat, a vrátí jeho souhlas. */
  confirm(lines: string[]): Promise<boolean>
}

const usage = (problem: string) => new UserError(`${problem} Nápovědu vypíše pdfii --help.`)

function parse(args: string[]) {
  try {
    return parseArgs({ args, allowPositionals: true, options: { at: { type: 'string' }, cert: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
  } catch { // text chyby je anglický
    throw usage('Neznámá volba nebo volba bez hodnoty.')
  }
}

export async function runCommand(args: string[], context: Context): Promise<unknown> {
  const { values: { help, ...options }, positionals: [command, file, ...rest] } = parse(args)
  if (help || !command) return HELP
  if (command !== 'sign' && Object.keys(options).length) throw usage('Volby --at, --cert a --out patří jen k příkazu sign.')
  if (command === 'certs' && !file) return (await context.signing.listCerts()).map((c) => c.info)
  if (command !== 'info' && command !== 'sign') throw usage('Neznámý příkaz.')
  if (!file || rest.length) throw usage('Zadejte jeden soubor.')
  return command === 'info' ? info(resolve(file), context) : sign(resolve(file), options, context)
}

/** Strany se v aplikaci počítají od 0, uživatel je zná od 1. */
const present = ({ page, ...s }: Signature) => ({ ...s, page: page === undefined ? undefined : page + 1 })

async function info(path: string, { signing }: Context) {
  const { bytes } = await readPdf(path)
  const { signatures, allowed } = await signing.inspect(bytes)
  const pages = (await loadPdf(bytes)).getPages().map(pageSize)
  // Stejně velké strany za sebou jsou jedna položka, dlouhý dokument by jinak výpis zahltil.
  const sizes: { from: number; to: number; width: number; height: number }[] = []
  pages.forEach(({ width, height }, i) => {
    const last = sizes.at(-1)
    if (last?.width === width && last.height === height) last.to = i + 1
    else sizes.push({ from: i + 1, to: i + 1, width, height })
  })
  return { path, pages: pages.length, sizes, allowedSignature: allowed, signatures: signatures.map(present) }
}

async function sign(path: string, { at, cert, out }: { at?: string; cert?: string; out?: string }, { signing, confirm }: Context) {
  const document = await readPdf(path)
  const target = out === undefined ? join(dirname(path), copyName(path)) : resolve(out)
  if (extname(target).toLowerCase() !== '.pdf') throw new UserError('Název podepsaného dokumentu musí končit na .pdf.')
  if (!await isFolder(dirname(target))) throw new UserError(`Složka ${dirname(target)} neexistuje.`)
  const overwrite = await exists(target)
  if (overwrite && !await isSameFile(target, path)) throw new UserError(`Soubor ${target} už existuje. Zvolte pomocí --out jiný název.`)

  const doc = await loadPdf(document.bytes)
  checkAllowed(readAllowed(doc), at !== undefined)
  const place = at === undefined ? undefined : readPlace(at, doc.getPages())
  const chosen = chooseCert(await signing.listCerts(), cert)
  const certificate = chosen.info

  if (!await confirm(describe(path, target, overwrite, place, certificate))) throw new SigningCancelled('Uživatel podpis odmítl, dokument nebyl podepsán.')
  // Dotaz může čekat minuty a uživatel si dokument mohl před souhlasem otevřít.
  if (Buffer.compare((await readPdf(path)).bytes, document.bytes) !== 0) throw new UserError('Dokument se během dotazu změnil, proto nebyl podepsán. Zkontrolujte ho a spusťte příkaz znovu.')
  if (overwrite && !await isSameFile(target, path)) throw new UserError(`Soubor ${target} během dotazu nahradil jiný, proto nebyl přepsán.`)
  const { report } = await signing.sign(document, chosen, place, { path: target, replace: overwrite })
  return { path: target, certificate, signatures: report.signatures.map(present) }
}

const describe = (path: string, target: string, overwrite: boolean, place: Placement | undefined, { name, organization, issuer }: CertInfo) => [
  'O podpis žádá program z příkazové řádky, třeba Claude. Potvrďte ho, jen pokud dokument znáte.',
  '',
  `Dokument: ${path}`,
  `Certifikát: ${[name, organization !== name && organization, `vydal ${issuer}`].filter(Boolean).join(', ')}`,
  `Podpis: ${place ? `viditelný na straně ${place.page + 1}` : 'neviditelný'}`,
  overwrite ? 'Původní soubor bude přepsán.' : `Uloží se jako: ${target}`,
]

function chooseCert(certs: ListedCert[], id: string | undefined): ListedCert {
  const usable = certs.filter((c) => c.info.usable)
  if (id !== undefined) {
    const chosen = usable.find((c) => c.id === id.toLowerCase())
    if (!chosen) throw new UserError('Platný certifikát s tímto id v počítači není. Seznam vypíše pdfii certs.')
    return chosen
  }
  if (!usable.length) throw new UserError('V počítači není žádný platný certifikát, kterým by šlo podepsat.')
  if (usable.length > 1) throw new UserError('Platných certifikátů je víc, vyberte jeden pomocí --cert. Seznam vypíše pdfii certs.')
  return usable[0]
}

function readPlace(at: string, pages: PDFPage[]): Placement {
  const numbers = at.split(',').map((n) => (n.trim() ? Number(n) : NaN))
  if (![3, 5].includes(numbers.length) || !numbers.every(Number.isFinite)) throw usage('Místo podpisu má tvar strana,x,y nebo strana,x,y,šířka,výška.')
  const [number, x, y, width = STAMP.width, height = STAMP.height] = numbers
  const page = pages[number - 1]
  if (!page) throw new UserError(`Strana ${number} v dokumentu není, má jich ${pages.length}.`)
  if (width < MIN_STAMP.width || height < MIN_STAMP.height) throw new UserError(`Podpis musí mít aspoň ${MIN_STAMP.width} × ${MIN_STAMP.height} bodů.`)
  const size = pageSize(page)
  const rounding = 0.01 // rozměry stran bývají zaokrouhlené a součet desetinných čísel není přesný
  if (x < 0 || y < 0 || x + width > size.width + rounding || y + height > size.height + rounding) throw new UserError(`Podpis se na stranu ${number} nevejde, její rozměry jsou ${size.width} × ${size.height} bodů.`)
  return { page: number - 1, rect: toPdfRect(page, { x, y, width, height }) }
}
