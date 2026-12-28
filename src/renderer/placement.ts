// Místo podpisu na straně. Na obrazovce se počítá v jejích bodech od levého horního rohu strany, ukládá se v souřadnicích PDF.
import type { PageViewport } from 'pdfjs-dist'
import { MIN_STAMP, type Placement } from '../shared.ts'

export interface Box { x: number; y: number; width: number; height: number }
type Size = Pick<PageViewport, 'width' | 'height' | 'scale'>

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))

/** Převede místo na obrazovce do PDF; vždy zůstane celé na straně. */
export function toPlacement(page: number, box: Box, viewport: PageViewport): Placement {
  const width = Math.min(viewport.width, box.width)
  const height = Math.min(viewport.height, box.height)
  const x = clamp(box.x, 0, viewport.width - width)
  const y = clamp(box.y, 0, viewport.height - height)
  const [x1, y1] = viewport.convertToPdfPoint(x, y)
  const [x2, y2] = viewport.convertToPdfPoint(x + width, y + height)
  return { page, rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)] }
}

/** Opak `toPlacement`. */
export function toBox({ rect }: Placement, viewport: PageViewport): Box {
  const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1])
  const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3])
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }
}

/** Posune strany určené světovými směry (`se` je pravý dolní roh), `move` posune celý obdélník. */
export function adjust(box: Box, how: string, dx: number, dy: number, { width, height, scale }: Size): Box {
  if (how === 'move') return { ...box, x: clamp(box.x + dx, 0, width - box.width), y: clamp(box.y + dy, 0, height - box.height) }
  const minWidth = Math.min(MIN_STAMP.width * scale, box.width)
  const minHeight = Math.min(MIN_STAMP.height * scale, box.height)
  let [left, top, right, bottom] = [box.x, box.y, box.x + box.width, box.y + box.height]
  if (how.includes('w')) left = clamp(left + dx, 0, right - minWidth)
  if (how.includes('e')) right = clamp(right + dx, left + minWidth, width)
  if (how.includes('n')) top = clamp(top + dy, 0, bottom - minHeight)
  if (how.includes('s')) bottom = clamp(bottom + dy, top + minHeight, height)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Kolik bodů smí mít plátno strany, stejně jako v prohlížeči pdf.js. Větší by zabralo stovky MB, nebo by ho Chromium nevykreslilo. */
const MAX_PIXELS = 2 ** 25

/** Kolikrát jemnější než na obrazovce má být plátno strany. Velkou stranu při velkém zvětšení nakreslí hrubší, CSS ji roztáhne. */
export const canvasRatio = ({ width, height }: Pick<Box, 'width' | 'height'>, devicePixelRatio: number) =>
  Math.min(devicePixelRatio, Math.sqrt(MAX_PIXELS / (width * height)))
