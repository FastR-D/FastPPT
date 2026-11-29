import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'

import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

const CustomIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,100}$/)
const AssetPathSchema = z
  .string()
  .regex(
    /^assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf)$/,
  )

export const ThemeCustomEntrySchema = z.object({
  id: CustomIdSchema,
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  tags: z.array(z.string().trim().min(1)).default([]),
  kind: z.enum(['layout', 'diagram']).default('layout'),
  density: z.enum(['airy', 'balanced', 'dense']).default('balanced'),
  layout: z.string().regex(/^[a-z][a-z0-9-]*$/),
  file: z.string().regex(/^pages\/[a-z0-9][a-z0-9-]*\.md$/),
  assets: z.array(AssetPathSchema).default([]),
  source: z.string().trim().min(1),
  license: z.string().trim().min(1),
})
export const ThemeCustomIndexSchema = z.object({
  version: z.literal(1),
  entries: z.array(ThemeCustomEntrySchema),
})
export const ThemeCustomSearchSchema = z.object({
  query: z.string().max(2000).default(''),
  kind: z.enum(['layout', 'diagram']).optional(),
  density: z.enum(['airy', 'balanced', 'dense']).optional(),
  limit: z.number().int().min(1).max(20).default(6),
  offset: z.number().int().min(0).default(0),
})
export const ThemeCustomReadSchema = z.object({
  id: CustomIdSchema,
  maxChars: z.number().int().min(4000).max(300000).default(60000),
})
export type ThemeCustomEntry = z.infer<typeof ThemeCustomEntrySchema>

/** Include every custom file, and reject links before reading their targets. */
async function customDigest(root: string): Promise<string> {
  const hash = createHash('sha256')
  async function visit(path: string): Promise<void> {
    let info
    try {
      info = await lstat(join(root, path))
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT' && path === '')
        return
      throw cause
    }
    if (info.isSymbolicLink())
      throw new Error('Theme custom files may not contain symbolic links')
    if (info.isDirectory()) {
      for (const name of (await readdir(join(root, path))).sort())
        await visit(posix.join(path, name))
    } else if (info.isFile()) {
      hash.update(JSON.stringify([path, info.size]))
      hash.update(await readFile(join(root, path)))
    } else
      throw new Error(
        'Theme custom must contain only regular files and directories',
      )
  }
  await visit('')
  return hash.digest('hex')
}

function searchTerms(query: string): string[] {
  const normalized = query.normalize('NFKC').toLowerCase()
  const words = [
    ...new Intl.Segmenter('zh', { granularity: 'word' }).segment(normalized),
  ]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment)
  const bigrams = [...normalized.matchAll(/[\p{Script=Han}]{2,}/gu)].flatMap(
    ([word]) =>
      Array.from({ length: word.length - 1 }, (_, index) =>
        word.slice(index, index + 2),
      ),
  )
  return [...new Set([...words, ...bigrams])]
}

/** Direct page references plus declared transitive dependencies (e.g. SVG fonts). */
function pageAssets(entry: ThemeCustomEntry, markdown: string): string[] {
  const references = [
    ...markdown.matchAll(/(?:src|href|xlink:href)\s*=\s*["']([^"']+)["']/g),
    ...markdown.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g),
    ...markdown.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g),
  ]
    .map((match) => match[1]!)
    .filter((reference) => reference.startsWith('../assets/'))
  return [
    ...new Set([
      ...entry.assets,
      ...references.map((reference) =>
        AssetPathSchema.parse(posix.join(posix.dirname(entry.file), reference.split(/[?#]/, 1)[0]!)),
      ),
    ]),
  ]
}

/** A theme-scoped snapshot. Old themes without custom/index.json remain valid. */
export class ThemeCustomLibrary {
  private constructor(
    readonly themeId: string,
    readonly root: string,
    readonly entries: readonly ThemeCustomEntry[],
    readonly digest: string,
  ) {}

  static async load(
    themeId: string,
    packageRoot: string,
    layouts: readonly string[],
  ): Promise<ThemeCustomLibrary> {
    const root = join(packageRoot, 'custom')
    const digest = await customDigest(root)
    let source: string
    try {
      source = await readFile(join(root, 'index.json'), 'utf8')
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
      return new ThemeCustomLibrary(themeId, root, [], digest)
    }
    const { entries } = ThemeCustomIndexSchema.parse(JSON.parse(source))
    const ids = new Set<string>()
    const library = new ThemeCustomLibrary(themeId, root, entries, digest)
    for (const entry of entries) {
      if (ids.has(entry.id))
        throw new Error(`Duplicate theme custom id: ${entry.id}`)
      ids.add(entry.id)
      if (!layouts.includes(entry.layout))
        throw new Error(`Unknown theme custom layout: ${entry.layout}`)
      const markdown = await readFile(
        await library.filePath(entry.file),
        'utf8',
      )
      const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)
      const frontmatter = match
        ? (parseYaml(match[1]!) as Record<string, unknown> | null)
        : null
      if (
        !frontmatter ||
        frontmatter.layout !== entry.layout ||
        'theme' in frontmatter
      )
        throw new Error(
          `Theme custom ${entry.id} must declare its indexed layout and omit global theme metadata`,
        )
      if (/^---\s*$/m.test(markdown.slice(match![0].length)))
        throw new Error(
          `Theme custom ${entry.id} must contain exactly one slide`,
        )
      entry.assets = pageAssets(entry, markdown)
      for (const asset of entry.assets) await library.filePath(asset)
    }
    return library
  }

  summary() {
    return {
      directory: 'custom',
      count: this.entries.length,
      searchTool: 'search_theme_custom',
      readTool: 'read_theme_custom',
    }
  }

  async assertUnchanged(): Promise<void> {
    if ((await customDigest(this.root)) !== this.digest)
      throw new Error(
        'Theme custom changed after registration. Reload the theme registry before authoring.',
      )
  }

  async filePath(path: string): Promise<string> {
    if (
      !/^pages\/[a-z0-9][a-z0-9-]*\.md$/.test(path) &&
      !AssetPathSchema.safeParse(path).success
    )
      throw new Error('Invalid theme custom path')
    const root = await realpath(this.root)
    const target = await realpath(resolve(root, path))
    const offset = relative(root, target)
    if (offset === '..' || offset.startsWith(`..${sep}`) || isAbsolute(offset))
      throw new Error('Theme custom path escaped its library')
    if (!(await lstat(target)).isFile())
      throw new Error('Theme custom path must be a file')
    return target
  }

  async search(input: z.input<typeof ThemeCustomSearchSchema> = {}) {
    const { query, kind, density, limit, offset } =
      ThemeCustomSearchSchema.parse(input)
    await this.assertUnchanged()
    const terms = searchTerms(query)
    const ranked = this.entries
      .filter(
        (entry) =>
          (!kind || entry.kind === kind) &&
          (!density || entry.density === density),
      )
      .map((entry) => {
        const fields: [string, number][] = [
          [entry.id, 12],
          [entry.title, 8],
          [entry.tags.join(' '), 6],
          [entry.description, 3],
        ]
        const score = fields.reduce((sum, [value, weight]) => {
          const text = value.normalize('NFKC').toLowerCase()
          return (
            sum + terms.filter((term) => text.includes(term)).length * weight
          )
        }, 0)
        return { ...entry, score }
      })
      .filter((entry) => !query.trim() || entry.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score || left.id.localeCompare(right.id),
      )
    return {
      themeId: this.themeId,
      total: ranked.length,
      offset,
      limit,
      items: ranked.slice(offset, offset + limit),
    }
  }

  async read(id: string, maxChars = 60000) {
    ThemeCustomReadSchema.parse({ id, maxChars })
    await this.assertUnchanged()
    const entry = this.entries.find((candidate) => candidate.id === id)
    if (!entry) return undefined
    const sourcePath = await this.filePath(entry.file)
    const markdown = await readFile(sourcePath, 'utf8')
    const assets = await Promise.all(
      entry.assets.map(async (file) => ({
        reference: posix.relative(posix.dirname(entry.file), file),
        localPath: await this.filePath(file),
      })),
    )
    return {
      themeId: this.themeId,
      resource: entry,
      sourcePath,
      assets,
      sourceChars: markdown.length,
      markdown: markdown.length <= maxChars ? markdown : null,
      ...(markdown.length > maxChars
        ? {
            notice:
              'Source exceeds response budget. Read sourcePath locally or request a larger maxChars; a partial source is not a complete page.',
          }
        : {}),
    }
  }
}

export const THEME_CUSTOM_AUTHORING_GUIDANCE = `<fastppt-theme-custom-guidance>
Before composing a slide, use search_theme_custom with the confirmed themeId and the slide job. Read fitting candidates with read_theme_custom. These are the theme's recommended single-page Markdown/HTML/CSS compositions: migrate a fitting source directly into the target deck, retaining its layout, slots, components, theme tokens and scoped CSS, then replace sample text and data with the user's verified content. Copy every returned asset into the deck assets directory and rewrite its relative reference. Retain provenance and licensing. Keep the target deck's global frontmatter and confirmed theme; never use a custom entry id as a Slidev layout. For single-page edits preserve every other page byte-for-byte. If no candidate fits, search_resources or compose with the active theme Skill. Format, validate and inspect the adapted slide; catalog membership is not visual or editable-export QA.
</fastppt-theme-custom-guidance>`
