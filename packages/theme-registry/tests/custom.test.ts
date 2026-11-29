import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { loadThemeRegistry, ThemeCustomLibrary } from '../src/index.js'

const roots: string[] = []
async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-theme-custom-'))
  roots.push(root)
  return root
}
async function fixture() {
  const root = await temporaryRoot()
  const custom = join(root, 'custom')
  await mkdir(join(custom, 'pages'), { recursive: true })
  await mkdir(join(custom, 'assets'), { recursive: true })
  const entry = {
    id: 'comparison',
    title: '证据对比',
    description: '两种方案采用同口径对比',
    tags: ['comparison', '对比', 'evidence'],
    layout: 'default',
    file: 'pages/comparison.md',
    assets: ['assets/diagram.svg'],
    source: 'Original composition',
    license: 'MIT',
  }
  const markdown =
    '---\nlayout: default\nclass: custom-example\n---\n\n# 结论\n\n![证据](../assets/diagram.svg)\n<style>\n.custom-example h1 { color: inherit; }\n</style>\n'
  await writeFile(join(custom, entry.file), markdown)
  await writeFile(
    join(custom, entry.assets[0]!),
    '<svg xmlns="http://www.w3.org/2000/svg"/>',
  )
  const writeIndex = (entries = [entry]) =>
    writeFile(
      join(custom, 'index.json'),
      JSON.stringify({ version: 1, entries }),
    )
  await writeIndex()
  const load = () =>
    ThemeCustomLibrary.load('slidev-theme-fixture', root, ['default'])
  return { root, custom, entry, markdown, writeIndex, load }
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

describe('theme recommended compositions', () => {
  it('searches bounded bilingual metadata and returns complete editable source with asset mappings', async () => {
    const { custom, entry, markdown, load } = await fixture()
    const library = await load()
    for (const query of ['comparison', '对比方案', '证据']) {
      expect(await library.search({ query, limit: 1 })).toMatchObject({
        themeId: 'slidev-theme-fixture',
        total: 1,
        items: [{ id: entry.id }],
      })
    }
    expect(await library.search({ query: 'unrelated' })).toMatchObject({
      total: 0,
      items: [],
    })
    expect(await library.search({ density: 'dense' })).toMatchObject({
      total: 0,
    })
    expect(await library.search({ offset: 1 })).toMatchObject({
      total: 1,
      items: [],
    })
    expect(await library.read(entry.id)).toMatchObject({
      markdown,
      sourcePath: join(custom, entry.file),
      resource: {
        layout: 'default',
        source: entry.source,
        license: entry.license,
      },
      assets: [
        {
          reference: '../assets/diagram.svg',
          localPath: join(custom, entry.assets[0]!),
        },
      ],
    })
    expect(await library.read('missing')).toBeUndefined()
    await expect(library.read('../secret')).rejects.toThrow()
    await expect(library.filePath('../../secret')).rejects.toThrow(
      'Invalid theme custom path',
    )
  })

  it('returns no truncated source and invalidates changed pages, indexes and assets', async () => {
    const { custom, entry, markdown, load } = await fixture()
    await writeFile(join(custom, entry.file), markdown + 'x'.repeat(5000))
    const library = await load()
    const bounded = await library.read(entry.id, 4000)
    expect(bounded).toMatchObject({
      markdown: null,
      sourceChars: markdown.length + 5000,
    })
    expect(typeof bounded!.notice).toBe('string')
    for (const path of [entry.file, entry.assets[0]!, 'index.json']) {
      const current = await load()
      const source = await readFile(join(custom, path), 'utf8')
      await writeFile(join(custom, path), source + '\n')
      await expect(current.read(entry.id)).rejects.toThrow(
        'changed after registration',
      )
      await expect(current.search()).rejects.toThrow(
        'changed after registration',
      )
    }
  })

  it('resolves Markdown, HTML and CSS assets even when omitted from the index', async () => {
    const { custom, entry, markdown, writeIndex, load } = await fixture()
    await writeIndex([{ ...entry, assets: [] }])
    await writeFile(
      join(custom, entry.file),
      markdown +
        '<img src=\'../assets/photo.png\'>\n<style>.custom-example { background: url("../assets/background.svg"); }</style>',
    )
    for (const name of ['photo.png', 'background.svg'])
      await writeFile(join(custom, 'assets', name), 'asset')
    const detail = await (await load()).read(entry.id)
    expect(detail!.assets.map((asset) => asset.reference).sort()).toEqual([
      '../assets/background.svg',
      '../assets/diagram.svg',
      '../assets/photo.png',
    ])
    await rm(join(custom, 'assets/photo.png'))
    await expect(load()).rejects.toThrow()
  })

  it('keeps old themes valid and detects newly added custom libraries on old snapshots', async () => {
    const root = await temporaryRoot()
    const library = await ThemeCustomLibrary.load('slidev-theme-old', root, [
      'default',
    ])
    expect(library.summary().count).toBe(0)
    expect(await library.search()).toMatchObject({ total: 0 })
    await mkdir(join(root, 'custom'))
    await writeFile(
      join(root, 'custom/index.json'),
      '{"version":1,"entries":[]}',
    )
    await expect(library.search()).rejects.toThrow('changed after registration')
  })

  it('rejects duplicate ids, unknown layouts, mismatched or multipage source and missing assets', async () => {
    const { custom, entry, markdown, writeIndex, load } = await fixture()
    await writeIndex([entry, entry])
    await expect(load()).rejects.toThrow('Duplicate theme custom id')
    await writeIndex([{ ...entry, layout: 'unknown' }])
    await expect(load()).rejects.toThrow('Unknown theme custom layout')
    await writeIndex()
    for (const invalid of [
      markdown.replace('layout: default', 'layout: cover'),
      markdown.replace('layout: default', 'layout: default\ntheme: another'),
      markdown + '\n---\n\n# Another page',
    ]) {
      await writeFile(join(custom, entry.file), invalid)
      await expect(load()).rejects.toThrow(/must declare|exactly one slide/)
    }
    await writeFile(join(custom, entry.file), markdown)
    await writeIndex([{ ...entry, file: '../outside.md' }])
    await expect(load()).rejects.toThrow()
    await writeIndex([{ ...entry, assets: ['assets/missing.svg'] }])
    await expect(load()).rejects.toThrow()
  })

  it.each([
    'custom',
    'pages/comparison.md',
    'assets/diagram.svg',
    'index.json',
  ])('rejects symlinks at %s', async (path) => {
    const { root, custom, load } = await fixture()
    const outside = await temporaryRoot()
    const target = path === 'custom' ? custom : join(custom, path)
    await rm(target, { recursive: true, force: true })
    await symlink(outside, target)
    await expect(load()).rejects.toThrow('symbolic links')
    expect(root).not.toBe(outside)
  })

  it('includes custom changes in the registry version and theme content digest', async () => {
    const root = await temporaryRoot()
    const target = join(root, 'slidev-theme-xiaomi')
    await cp(resolve('../../themes/slidev-theme-xiaomi'), target, {
      recursive: true,
      filter: (path) => !path.split('/').includes('node_modules'),
    })
    const before = await loadThemeRegistry(root)
    const page = join(target, 'custom/pages/three-metrics.md')
    await writeFile(
      page,
      (await readFile(page, 'utf8')) + '\n<!-- revised -->\n',
    )
    const after = await loadThemeRegistry(root)
    expect(after.version).not.toBe(before.version)
    expect(after.themes[0]!.contentDigest).not.toBe(
      before.themes[0]!.contentDigest,
    )
  })
})
