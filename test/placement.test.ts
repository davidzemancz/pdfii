import assert from 'node:assert/strict'
import { test } from 'node:test'
import { degrees, PDFDocument } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { toPdfRect } from '../src/main/pdf/pages.ts'
import { adjust, canvasRatio, toBox, toPlacement } from '../src/renderer/placement.ts'
import { MIN_STAMP } from '../src/shared.ts'

const near = (a: number[], b: number[]) => a.forEach((n, i) => assert.ok(Math.abs(n - b[i]) < 1e-6, `${a} / ${b}`))
/** Strana otočená a případně oříznutá, v různých měřítkách. */
async function* pages() {
  for (const rotate of [0, 90, 180, 270]) for (const crop of [false, true]) {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595, 842])
    page.setRotation(degrees(rotate))
    if (crop) page.setCropBox(50, 70, 400, 600)
    const task = pdfjs.getDocument({ data: await doc.save(), verbosity: 0 })
    const proxy = await (await task.promise).getPage(1)
    for (const scale of [0.25, 1.37, 4]) yield { page, crop, scale, viewport: proxy.getViewport({ scale }) }
    await task.destroy()
  }
}

test('místo z obrazovky sedí s PDF i s příkazovou řádkou a vrátí se zpátky na stejné místo', async () => {
  for await (const { page, scale, viewport } of pages()) {
    const box = { x: 30 * scale, y: 40 * scale, width: 200 * scale, height: 60 * scale }
    const placement = toPlacement(3, box, viewport)
    assert.equal(placement.page, 3)
    near(placement.rect, toPdfRect(page, { x: 30, y: 40, width: 200, height: 60 }))
    near(Object.values(toBox(placement, viewport)), Object.values(box))
  }
})

test('podpis nikdy nepřesáhne stranu a nezmenší se pod nejmenší velikost', async () => {
  for await (const { crop, scale, viewport } of pages()) {
    const [x1, y1, x2, y2] = crop ? [50, 70, 450, 670] : [0, 0, 595, 842]
    const min = [MIN_STAMP.width * scale, MIN_STAMP.height * scale]
    for (const how of ['move', 'n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) for (const [dx, dy] of [[-1e4, -1e4], [1e4, 1e4], [-1e4, 1e4], [7, -3]]) {
      const box = adjust({ x: 100 * scale, y: 100 * scale, width: 200 * scale, height: 60 * scale }, how, dx, dy, viewport)
      assert.ok(box.width >= min[0] - 1e-6 && box.height >= min[1] - 1e-6, how)
      const { rect } = toPlacement(0, box, viewport)
      assert.ok(rect[0] >= x1 - 1e-6 && rect[1] >= y1 - 1e-6 && rect[2] <= x2 + 1e-6 && rect[3] <= y2 + 1e-6, `${how}: ${rect}`)
    }
    near(toPlacement(0, { x: -50, y: -50, width: 1e5, height: 1e5 }, viewport).rect, [x1, y1, x2, y2])
  }
})

test('plátno běžné strany má plné rozlišení, obrovské strany omezené', () => {
  assert.equal(canvasRatio({ width: 595 * 2, height: 842 * 2 }, 2), 2)
  const poster = { width: 2384 * 4, height: 3370 * 4 } // A0 při 400 %
  const ratio = canvasRatio(poster, 2)
  assert.ok(poster.width * ratio * poster.height * ratio <= 2 ** 25 + 1)
})
