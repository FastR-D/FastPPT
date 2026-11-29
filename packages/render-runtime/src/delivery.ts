import { randomUUID, createHash } from 'node:crypto'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { RenderRuntimeError } from './index.js'

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
/** Stage on the target filesystem, verify, and publish the manifest last. */
export async function deliverFiles(
  files: { source: string; target: string; sha256?: string }[],
  overwrite: boolean,
  check = () => {},
) {
  const transaction = randomUUID()
  const committed: { target: string; backup?: string }[] = []
  const staged: {
    target: string
    staging: string
    backup?: string
    sha256: string
  }[] = []
  for (const file of files) {
    check()
    const existing = await lstat(file.target).catch(() => undefined)
    if (existing && (!overwrite || !existing.isFile()))
      throw new RenderRuntimeError(
        'OUTPUT_EXISTS',
        `Output already exists: ${file.target}`,
        'delivery',
      )
  }
  try {
    for (const file of files) {
      check()
      await mkdir(dirname(file.target), { recursive: true })
      const staging = join(
        dirname(file.target),
        `.${basename(file.target)}.${transaction}.partial`,
      )
      const entry = { target: file.target, staging, sha256: '' }
      staged.push(entry)
      await copyFile(file.source, staging)
      const sha256 = digest(await readFile(staging))
      entry.sha256 = sha256
      if (file.sha256 && sha256 !== file.sha256)
        throw new RenderRuntimeError(
          'ARTIFACT_DIGEST_MISMATCH',
          `Artifact changed: ${file.source}`,
          'delivery',
        )
    }
    for (const file of staged) {
      check()
      const existing = await lstat(file.target).catch(() => undefined)
      if (existing) {
        if (!existing.isFile())
          throw new RenderRuntimeError(
            'OUTPUT_EXISTS',
            `Output appeared as a non-file: ${file.target}`,
            'delivery',
          )
        if (!overwrite)
          throw new RenderRuntimeError(
            'OUTPUT_EXISTS',
            `Output appeared during delivery: ${file.target}`,
            'delivery',
          )
        file.backup = `${file.target}.${transaction}.backup`
        await rename(file.target, file.backup)
      }
      try {
        if (overwrite) await rename(file.staging, file.target)
        else await link(file.staging, file.target)
      } catch (cause) {
        if (file.backup) await rename(file.backup, file.target)
        if ((cause as NodeJS.ErrnoException).code === 'EEXIST')
          throw new RenderRuntimeError(
            'OUTPUT_EXISTS',
            `Output appeared during delivery: ${file.target}`,
            'delivery',
          )
        throw cause
      }
      committed.push({
        target: file.target,
        ...(file.backup ? { backup: file.backup } : {}),
      })
    }
    return staged.map(({ target: path, sha256 }) => ({ path, sha256 }))
  } catch (cause) {
    for (const file of committed.reverse()) {
      await rm(file.target, { force: true })
      if (file.backup) await rename(file.backup, file.target)
    }
    throw cause
  } finally {
    await Promise.all(staged.map((file) => rm(file.staging, { force: true })))
    await Promise.all(
      committed.map((file) =>
        file.backup ? rm(file.backup, { force: true }) : Promise.resolve(),
      ),
    )
  }
}
export async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.partial`
  await writeFile(temporary, JSON.stringify(value, null, 2))
  await rename(temporary, path)
}
