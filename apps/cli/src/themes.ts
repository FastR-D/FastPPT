import {
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, join } from 'node:path'

export interface InstallBundledThemesOptions {
  bundledThemesRoot: string
  themesRoot: string
  version: string
  deadline?: number
}

async function installedVersion(
  themesRoot: string,
): Promise<string | undefined> {
  try {
    return (
      await readFile(join(themesRoot, '.fastppt-bundled-version'), 'utf8')
    ).trim()
  } catch {
    return undefined
  }
}

/**
 * Synchronize bundled themes into the per-user FastPPT directory. Imported
 * themes are preserved because only package names present in the bundle are
 * replaced. A version marker avoids copying the bundle on every startup.
 */
export async function installBundledThemes(
  options: InstallBundledThemesOptions,
): Promise<{ updated: boolean; themeCount: number }> {
  await mkdir(options.themesRoot, { recursive: true })
  const lock = join(options.themesRoot, '.fastppt-bundled-install.lock'),
    deadline = options.deadline ?? Date.now() + 60000
  while (true) {
    if (Date.now() >= deadline)
      throw new Error(
        'Theme installation deadline exceeded while waiting for the installer lock',
      )
    try {
      await mkdir(lock)
      await writeFile(
        join(lock, 'owner.json'),
        JSON.stringify({ pid: process.pid }),
      )
      break
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause
      try {
        const owner = JSON.parse(
          await readFile(join(lock, 'owner.json'), 'utf8'),
        ) as { pid: number }
        if (!Number.isSafeInteger(owner.pid) || owner.pid < 1)
          throw new Error('Invalid installer owner', { cause })
        try {
          process.kill(owner.pid, 0)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH')
            await rm(lock, { recursive: true, force: true })
        }
      } catch {
        if (
          Date.now() -
            (await stat(lock).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs >
          10000
        )
          await rm(lock, { recursive: true, force: true })
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  try {
    const digest = await readFile(
      join(options.bundledThemesRoot, '.fastppt-bundle-digest'),
      'utf8',
    )
      .then((value) => value.trim())
      .catch((cause) => {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw cause
      })
    const identity = digest ? `${options.version}:${digest}` : options.version
    const entries = (
      await readdir(options.bundledThemesRoot, {
        withFileTypes: true,
      })
    ).filter(
      (entry) => entry.isDirectory() && entry.name.startsWith('slidev-theme-'),
    )
    if ((await installedVersion(options.themesRoot)) === identity)
      return { updated: false, themeCount: entries.length }

    for (const entry of entries) {
      const target = join(options.themesRoot, entry.name)
      const temporary = join(
        options.themesRoot,
        `.${basename(entry.name)}.${process.pid}.tmp`,
      )
      await rm(temporary, { recursive: true, force: true })
      await cp(join(options.bundledThemesRoot, entry.name), temporary, {
        recursive: true,
      })
      await rm(target, { recursive: true, force: true })
      await rename(temporary, target)
    }
    const marker = join(options.themesRoot, '.fastppt-bundled-version')
    const temporaryMarker = `${marker}.${process.pid}.tmp`
    await writeFile(temporaryMarker, `${identity}\n`)
    await rename(temporaryMarker, marker)
    return { updated: true, themeCount: entries.length }
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}
