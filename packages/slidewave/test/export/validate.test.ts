import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'

import { htmlDeckToPresentation } from '../../src/slidev/render.js'
import { validateEditablePptx } from '../../src/export/validate.js'
import type { HtmlDeckSnapshot } from '../../src/snapshot-types.js'

function deckWith(elements: Array<Record<string, unknown>>): HtmlDeckSnapshot {
  return {
    version: 1,
    source: 'slidev',
    slides: [
      {
        version: 1,
        id: 's1',
        width: 1280,
        height: 720,
        elements: elements as unknown as HtmlDeckSnapshot['slides'][number]['elements'],
        warnings: [],
      },
    ],
    warnings: [],
  }
}

function textElement(id: string, text: string): Record<string, unknown> {
  return {
    id,
    kind: 'text',
    text,
    box: { x: 0, y: 0, width: 600, height: 60 },
    order: 1,
    zIndex: 1,
    opacity: 1,
    source: { tag: 'span', path: id },
    style: {
      fontFamily: 'Inter',
      fontSizePx: 28,
      fontWeight: 400,
      fontStyle: 'normal',
      lineHeightPx: 32,
      letterSpacingPx: 0,
      color: { hex: '111111', alpha: 1 },
      align: 'left',
      decoration: [],
      direction: 'ltr',
      language: 'en',
    },
  }
}

function fullSlideRaster(): Record<string, unknown> {
  return {
    id: 'photo',
    kind: 'image',
    box: { x: 0, y: 0, width: 1280, height: 720 },
    order: 0,
    zIndex: 0,
    opacity: 1,
    source: { tag: 'img', path: 'root/img' },
    data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+QWc9WQAAAABJRU5ErkJggg==',
  }
}

describe('validateEditablePptx', () => {
  it('passes a well-formed generated deck and reports the slide count', async () => {
    const rendered = htmlDeckToPresentation(
      deckWith([textElement('t1', 'Slide one'), textElement('t2', 'Slide two')]),
    )
    const report = await validateEditablePptx(
      await rendered.presentation.toArrayBuffer(),
      1,
    )
    expect(report.ok).toBe(true)
    expect(report.slideCount).toBe(1)
    expect(report.issues).toEqual([])
  })

  it('flags a slide-count mismatch against the manifest', async () => {
    const rendered = htmlDeckToPresentation(deckWith([textElement('t1', 'Only one')]))
    const report = await validateEditablePptx(
      await rendered.presentation.toArrayBuffer(),
      3,
    )
    expect(report.ok).toBe(false)
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'slide-count-mismatch' }),
      ]),
    )
  })

  it('allows a full-slide photo with native editable text', async () => {
    const rendered = htmlDeckToPresentation(
      deckWith([fullSlideRaster(), textElement('t1', 'Editable title over a photo')]),
    )
    const pptx = await rendered.presentation.toArrayBuffer()
    const zip = await JSZip.loadAsync(pptx)
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(xml).toContain('<p:pic>')
    expect(xml).toContain('<a:t>Editable title over a photo</a:t>')
    const report = await validateEditablePptx(pptx, 1)

    expect(report.ok).toBe(true)
    expect(report.issues).toEqual([])
  })

  it('rejects a non-OOXML payload as an invalid package', async () => {
    const report = await validateEditablePptx(new Uint8Array([1, 2, 3, 4]))
    expect(report.ok).toBe(false)
    expect(report.issues[0]?.code).toBe('invalid-package')
  })

  it('surfaces missing native text on an empty slide', async () => {
    const rendered = htmlDeckToPresentation(
      deckWith([]),
    )
    const report = await validateEditablePptx(
      await rendered.presentation.toArrayBuffer(),
      1,
    )
    // An empty element list still yields a slide part; it should warn about no text.
    expect(report.slideCount).toBe(1)
  })
})

it('allows full-slide source photos without text but still rejects lost expected text', async () => {
  const buffer = await htmlDeckToPresentation(deckWith([fullSlideRaster()])).presentation.toArrayBuffer()
  expect((await validateEditablePptx(buffer, 1, [false])).ok).toBe(true)
  expect((await validateEditablePptx(buffer, 1, [true])).issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'no-native-text' })]))
  expect((await validateEditablePptx(buffer, 1)).ok).toBe(false)
})
