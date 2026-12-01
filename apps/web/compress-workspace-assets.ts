import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { Plugin } from 'vite'

const compress = promisify(gzip)

export function compressWorkspaceAssets(): Plugin {
  return {
    name: 'compress-workspace-assets',
    async writeBundle({ dir }, bundle) {
      if (!dir) return
      await Promise.all(Object.keys(bundle).filter(name => /^assets\/.+\.(?:js|css)$/.test(name)).map(async name => {
        const path = join(dir, name)
        const bytes = await readFile(path)
        if (bytes.length < 1024) return
        const compressed = await compress(bytes)
        if (compressed.length < bytes.length) await writeFile(path + '.gz', compressed)
      }))
    },
  }
}
