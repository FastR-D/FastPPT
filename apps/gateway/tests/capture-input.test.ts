import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { captureDependenciesDigest } from '../src/capture-input.js'

it('invalidates assets, components and dependency locks while excluding generated output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-input-binding-'))
  const outsideRoot=await mkdtemp(join(tmpdir(),'fastppt-input-outside-'))
  const outside=join(outsideRoot,'outside.svg')
  try {
    await writeFile(
      join(root, 'slides.md'),
      '# Title\n\n![Image](./image.svg)\n',
    )
    await writeFile(join(root, 'image.svg'), '<svg>first</svg>')
    const original = await captureDependenciesDigest(root, 'slides.md')
    await mkdir(join(root, '.fastppt/renders'), { recursive: true })
    await writeFile(join(root, '.fastppt/renders/output.png'), 'not-an-input')
    expect(await captureDependenciesDigest(root, 'slides.md')).toBe(original)
    await writeFile(join(root, 'image.svg'), '<svg>second</svg>')
    const asset = await captureDependenciesDigest(root, 'slides.md')
    expect(asset).not.toBe(original)
    await mkdir(join(root, 'components'))
    await writeFile(
      join(root, 'components/Chart.vue'),
      '<template>ready</template>',
    )
    const component = await captureDependenciesDigest(root, 'slides.md')
    expect(component).not.toBe(asset)
    await writeFile(
      join(root, 'pnpm-lock.yaml'),
      'changed dependency resolution',
    )
    expect(await captureDependenciesDigest(root, 'slides.md')).not.toBe(
      component,
    )
    await writeFile(join(root, 'slides.md'), '![Image](./escape.svg)')
    await symlink(
      outside,
      join(root, 'escape.svg'),
    )
    await writeFile(outside, '<svg/>')
    await expect(captureDependenciesDigest(root, 'slides.md')).rejects.toThrow(
      'escaped workspace',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outsideRoot,{recursive:true,force:true})
  }
})
