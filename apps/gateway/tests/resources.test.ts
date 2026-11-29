import Fastify from 'fastify'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ResourceLibrary } from '@fastppt/resources'
import { describe, expect, it } from 'vitest'
import { registerResourceRoutes } from '../src/resources.js'
import { ResourceDetailSchema, ResourceSearchResultSchema } from '@fastppt/protocol'

describe('resource HTTP contract', () => {
  it('serves paginated results, exact source and sandboxed previews/assets', async () => {
    const app = Fastify()
    registerResourceRoutes(app)
    try {
      const response = await app.inject('/api/v1/resources?query=流程&limit=2')
      expect(response.statusCode).toBe(200)
      const results = ResourceSearchResultSchema.parse(response.json())
      expect(results.items.length).toBe(2)
      const id = results.items[0]!.id
      const detail = await app.inject(`/api/v1/resources/${id}`)
      expect(ResourceDetailSchema.parse(detail.json()).resource.id).toBe(id)
      const preview = await app.inject(`/api/v1/resources/preview/${id}`)
      expect(preview.headers['content-security-policy']).toContain('sandbox allow-same-origin')
      expect(preview.headers['content-security-policy']).not.toContain('allow-scripts')
      expect(preview.body).toContain('<main>')
      expect(preview.body).not.toContain('<script')
      // Screenshot routes are removed; previews render real source and local assets.
      expect((await app.inject(`/api/v1/resources/original/${id}`)).statusCode).toBe(404)
      expect((await app.inject(`/api/v1/resources/thumbnail/${id}`)).statusCode).toBe(404)
      expect((await app.inject('/api/v1/resources/nonexistent')).statusCode).toBe(404)
      expect((await app.inject('/api/v1/resources/assets/secret.txt')).statusCode).toBe(404)
    } finally { await app.close() }
  })
})

// A small installed resource pack keeps this route regression independent of
// optional source-reference binaries on developers' machines.
it('resolves protected assets below the hosted project prefix', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-assets-'))
  const app = Fastify()
  try {
    await mkdir(join(root, 'pages'))
    await mkdir(join(root, 'assets'))
    await writeFile(join(root, 'index.json'), JSON.stringify({ version: 1, entries: [{ id: 'asset-demo', file: 'pages/asset-demo.md', aspect: 16 / 9 }] }))
    await writeFile(join(root, 'pages/asset-demo.md'), '<style>@font-face{font-family:demo;src:url("../assets/abcd.woff2")}</style><img src="../assets/abcd.png">')
    const bytes = Buffer.from([0, 255, 1, 128])
    for (const extension of ['woff2', 'png']) await writeFile(join(root, `assets/abcd.${extension}`), bytes)
    registerResourceRoutes(app, new ResourceLibrary(root))
    const preview = await app.inject('/api/v1/resources/preview/asset-demo')
    expect(preview.statusCode).toBe(200)
    const assets = [...preview.body.matchAll(/(\.\.\/assets\/[a-f0-9]+\.(?:png|woff2))/g)]
    expect(assets).toHaveLength(2)
    for (const match of assets) {
      const hosted = new URL(match[1]!, 'https://ppt.fastrd.io/api/projects/example/gateway/api/v1/resources/preview/asset-demo')
      expect(hosted.pathname).toMatch(/^\/api\/projects\/example\/gateway\/api\/v1\/resources\/assets\//)
      const response = await app.inject(hosted.pathname.replace('/api/projects/example/gateway', ''))
      expect(response.statusCode).toBe(200)
      expect(response.rawPayload).toEqual(bytes)
      expect(response.headers['content-type']).toBe(hosted.pathname.endsWith('.woff2') ? 'font/woff2' : 'image/png')
    }
  } finally { await app.close(); await rm(root, { recursive: true, force: true }) }
})
