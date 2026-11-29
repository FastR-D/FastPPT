import { expect, it } from 'vitest'
import { parseCoreArguments, parseSlides } from '../src/core-arguments.js'
import { parseCliArguments } from '../src/arguments.js'
it('parses render commands and rejects ambiguous page and output choices', () => {
  expect(parseSlides('1,3-5,3')).toEqual([1, 3, 4, 5])
  expect(
    parseCoreArguments(
      [
        'preview',
        'render',
        '--slides',
        '1,3-5',
        '--output',
        'out',
        '--overwrite',
        '--watch',
        '--human',
        '--format',
        'both',
      ],
      '/cwd',
    ),
  ).toMatchObject({
    command: 'preview render',
    human: true,
    parameters: {
      slides: '1,3-5',
      output: 'out',
      overwrite: true,
      watch: true,
      format: 'both',
    },
  })
  for (const args of [
    ['--overwrite=false'],
    ['--slide', '1', '--all'],
    ['--slides', '3-1'],
    ['--slides', '0'],
    ['--slides', '1-1001'],
    ['--path', 'a.md', '--file', 'b.pptx'],
    ['--capture', 'guess'],
    ['--output', 'a.pptx', '--output-name', 'b.pptx'],
  ])
    expect(() =>
      parseCoreArguments(['preview', 'render', ...args], '/cwd'),
    ).toThrow()
  expect(
    parseCliArguments(
      ['doctor', '--scope', 'render', '--browser-path', './chromium'],
      '/cwd',
    ),
  ).toMatchObject({ scope: 'render', browserPath: '/cwd/chromium' })
})
