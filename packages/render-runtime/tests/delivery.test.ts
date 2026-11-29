import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { deliverFiles } from '../src/index.js'
const roots: string[] = []
it('arbitrates concurrent output creation without replacing the winner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-output-race-'))
  roots.push(root)
  const first = join(root, 'first'),
    second = join(root, 'second'),
    target = join(root, 'target')
  await writeFile(first, 'first')
  await writeFile(second, 'second')
  const outcomes = await Promise.allSettled([
    deliverFiles([{ source: first, target }], false),
    deliverFiles([{ source: second, target }], false),
  ])
  expect(outcomes.filter((value) => value.status === 'fulfilled')).toHaveLength(
    1,
  )
  expect(['first', 'second']).toContain(await readFile(target, 'utf8'))
})
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})
it('preserves existing files, verifies source digests, and rolls back partial commits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-delivery-'))
  roots.push(root)
  const source = join(root, 'source'),
    target = join(root, 'target'),
    other = join(root, 'other')
  await writeFile(source, 'new')
  await writeFile(target, 'old')
  await writeFile(other, 'unrelated')
  await expect(deliverFiles([{ source, target }], false)).rejects.toMatchObject(
    { code: 'OUTPUT_EXISTS' },
  )
  await expect(
    deliverFiles([{ source, target, sha256: 'wrong' }], true),
  ).rejects.toMatchObject({ code: 'ARTIFACT_DIGEST_MISMATCH' })
  expect(await readFile(target, 'utf8')).toBe('old')
  await deliverFiles([{ source, target }], true)
  expect(await readFile(target, 'utf8')).toBe('new')
  expect(await readFile(other, 'utf8')).toBe('unrelated')
  await writeFile(target, 'old')
  let checks = 0
  await expect(
    deliverFiles(
      [
        { source, target },
        { source, target: join(root, 'second') },
      ],
      true,
      () => {
        if (++checks === 6) throw new Error('delivery interrupted')
      },
    ),
  ).rejects.toThrow('delivery interrupted')
  expect(await readFile(target, 'utf8')).toBe('old')
})
