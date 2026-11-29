import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import { createRequire } from 'node:module'

const fontHashes = new Map<string, { signature: string; digest: string }>()
export async function captureFontDependenciesDigest() {
  const root = dirname(
    dirname(createRequire(import.meta.url).resolve('@fastppt/fonts/registry')),
  )
  const entries: string[] = []
  async function visit(path: string) {
    const info = await lstat(path)
    if (info.isSymbolicLink())
      throw new Error('Bundled font dependencies must not contain symlinks')
    if (info.isDirectory()) {
      for (const name of (await readdir(path)).sort())
        if (
          !['node_modules', 'dist', 'tests', 'scripts', '.turbo'].includes(name)
        )
          await visit(join(path, name))
      return
    }
    if (!info.isFile()) return
    const signature = `${info.mtimeMs}:${info.ctimeMs}:${info.size}`
    let cached = fontHashes.get(path)
    if (cached?.signature !== signature) {
      cached = {
        signature,
        digest: createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
      }
      fontHashes.set(path, cached)
    }
    entries.push(`${relative(root, path)}:${cached.digest}`)
  }
  await visit(root)
  return createHash('sha256').update(entries.join('\n')).digest('hex')
}

/** Hash local input dependencies, never `.fastppt` outputs or unrelated decks. */
export async function captureDependenciesDigest(
  workspaceRoot: string,
  entryFile: string,
) {
  const root = await realpath(workspaceRoot)
  const files = new Map<string, string>()
  const seen = new Set<string>()
  async function visit(path: string, recursive = false): Promise<void> {
    let info
    try {
      info = await lstat(path)
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return
      throw cause
    }
    const canonical = await realpath(path)
    const offset = relative(root, canonical)
    if (offset === '..' || offset.startsWith(`..${sep}`) || isAbsolute(offset))
      throw new Error('Capture dependency escaped workspace')
    if (seen.has(canonical)) return
    seen.add(canonical)
    if (info.isDirectory()) {
      if (recursive)
        for (const name of (await readdir(path)).sort())
          if (!['node_modules', '.git', '.fastppt'].includes(name))
            await visit(join(path, name), true)
      return
    }
    if (!info.isFile())
      throw new Error('Capture dependencies must be regular files')
    const data = await readFile(path)
    files.set(
      offset.replaceAll('\\', '/'),
      createHash('sha256').update(data).digest('hex'),
    )
    if (
      !['.md', '.css', '.vue', '.ts', '.js', '.mjs', '.svg'].includes(
        extname(path),
      )
    )
      return
    const source = data.toString('utf8')
    const references = [
      ...source.matchAll(
        /(?:["'(]|\bsrc:\s*|\bbackground:\s*)([^\s"'<>)]+\.(?:md|png|jpe?g|gif|webp|svg|avif|woff2?|ttf|otf|css|vue|[mc]?js|ts)(?:[?#][^\s"'<>)]*)?)/g,
      ),
    ]
    for (const match of references) {
      const value = match[1]!.split(/[?#]/, 1)[0]!
      if (/^(?:[a-z]+:|#)/i.test(value)) continue
      await visit(
        value.startsWith('/')
          ? join(root, 'public', value.slice(1))
          : resolve(dirname(path), value),
      )
    }
  }
  await visit(resolve(root, entryFile))
  const deckRoot = dirname(resolve(root, entryFile))
  for (const base of new Set([root, deckRoot])) {
    for (const folder of ['components', 'setup', 'styles', 'public'])
      await visit(join(base, folder), true)
    for (const file of [
      'package.json',
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'vite.config.ts',
      'uno.config.ts',
      'style.css',
      'components.ts',
    ])
      await visit(join(base, file))
  }
  return createHash('sha256')
    .update(JSON.stringify([...files].sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex')
}
