import { expect, it } from 'vitest'
import {
  compareWordGeometry,
  parsePdfWordBoxes,
  fontComparison,
} from '../src/comparison.js'
it('normalizes application units and detects displacement and clipping independently of pixels', () => {
  const words = parsePdfWordBoxes(
    '<page width="1000" height="500"><word xMin="100" yMin="50" xMax="200" yMax="80">Revenue</word><word xMin="1100" yMin="20" xMax="1140" yMax="30">Lost</word></page>',
  )
  expect(words[0]).toMatchObject({
    text: 'Revenue',
    x: 0.1,
    y: 0.1,
    width: 0.1,
  })
  expect(
    compareWordGeometry(
      [{ text: 'Revenue', x: 0.1, y: 0.1, width: 0.1, height: 0.06 }],
      words,
    ),
  ).toMatchObject({
    matchedWords: 1,
    shiftedWords: [],
    outsidePage: [{ text: 'Lost' }],
  })
  expect(
    compareWordGeometry(
      [{ text: 'Revenue', x: 0.3, y: 0.1, width: 0.1, height: 0.06 }],
      words,
    ).shiftedWords,
  ).toHaveLength(1)
  expect(
    fontComparison(
      ['MiSans, sans-serif'],
      'name type\n--- ---\nAAAAAA+DejaVuSans TrueType',
    ).possibleSubstitutions,
  ).toEqual(['MiSans'])
})
