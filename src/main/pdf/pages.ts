import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, type PDFDocument, type PDFPage } from 'pdf-lib'
import type { Placement } from './sign.ts'

/** Obdélník na straně tak, jak ji uživatel vidí: v bodech od jejího levého horního rohu. */
export interface Box { x: number; y: number; width: number; height: number }
type Rect = Placement['rect']

/**
 * Strany ve stejném pořadí jako v pdf.js; pdf-lib vynechává ty, které nemají uvedený typ. `nodes` jsou odkazy na všechny uzly
 * stromu stran. `regular` znamená, že souhlasí i uvedené počty stran, podle kterých pdf.js stranu hledá.
 */
export function pageTree(doc: PDFDocument): { pages: PDFDict[]; nodes: PDFRef[]; regular: boolean } {
  const pages: PDFDict[] = []
  const nodes: PDFRef[] = []
  const seen = new Set<PDFDict>()
  let regular = true
  const name = PDFName.of
  const walk = (dict: unknown, depth: number) => {
    // Strom stran, který se vrací sám do sebe, by se procházel téměř bez konce.
    if (!(dict instanceof PDFDict) || seen.has(dict) || depth > 100) throw new Error('Poškozený strom stran.')
    seen.add(dict)
    const kids = dict.lookup(name('Kids'))
    if (dict.lookup(name('Type')) === name('Page') || !(kids instanceof PDFArray)) { pages.push(dict); return }
    const before = pages.length
    for (let i = 0; i < kids.size(); i++) {
      const ref = kids.get(i)
      if (ref instanceof PDFRef) nodes.push(ref)
      walk(kids.lookup(i), depth + 1)
    }
    const count = dict.lookup(name('Count'))
    regular &&= count instanceof PDFNumber && count.asNumber() === pages.length - before
  }
  const root = doc.catalog.get(name('Pages'))
  if (root instanceof PDFRef) nodes.push(root)
  walk(doc.catalog.lookup(name('Pages')), 0)
  return { pages, nodes, regular }
}

/** Obdélník zadaný dvěma protilehlými rohy v libovolném pořadí. */
const fromCorners = (ax: number, ay: number, bx: number, by: number): Rect =>
  [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]

/** Otočení strany ve stupních po směru hodinových ručiček: 0, 90, 180 nebo 270. */
export const rotationOf = (page: PDFPage) => ((page.getRotation().angle % 360) + 360) % 360

/** Rozměr, který pdf.js použije, když ho strana nemá uvedený. */
const LETTER: Rect = [0, 0, 612, 792]

function readBox(read: () => Box): Rect | undefined {
  try {
    const { x, y, width, height } = read()
    return fromCorners(x, y, x + width, y + height)
  } catch { return undefined } // chybí nebo je poškozený
}

/** Viditelná část strany v souřadnicích PDF; stejná, jakou ukazuje pdf.js. */
function visibleRect(page: PDFPage): Rect {
  const media = readBox(() => page.getMediaBox()) ?? LETTER
  const crop = readBox(() => page.getCropBox()) ?? media
  const rect: Rect = [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])]
  return rect[0] < rect[2] && rect[1] < rect[3] ? rect : media
}

export function pageSize(page: PDFPage): { width: number; height: number } {
  const [x1, y1, x2, y2] = visibleRect(page)
  return rotationOf(page) % 180 ? { width: y2 - y1, height: x2 - x1 } : { width: x2 - x1, height: y2 - y1 }
}

/** Převede obdélník z viditelné strany do souřadnic PDF. */
export function toPdfRect(page: PDFPage, { x, y, width, height }: Box): Rect {
  const [x1, y1, x2, y2] = visibleRect(page)
  const point = (u: number, v: number): [number, number] => {
    switch (rotationOf(page)) {
      case 90: return [x1 + v, y1 + u]
      case 180: return [x2 - u, y1 + v]
      case 270: return [x2 - v, y2 - u]
      default: return [x1 + u, y2 - v]
    }
  }
  return fromCorners(...point(x, y), ...point(x + width, y + height))
}
