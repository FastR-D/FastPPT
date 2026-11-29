import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { registerAnimationRoutes } from '../src/animations.js'

describe('hosted animation previews', () => {
  it('plays in an opaque sandbox without fetching an unauthenticated root-relative module', async () => {
    const app = Fastify()
    registerAnimationRoutes(app)
    try {
      const search = await app.inject('/api/v1/animations?limit=1')
      expect(search.statusCode).toBe(200)
      const { items } = search.json<{ items: { id: string }[] }>()
      const preview = await app.inject(`/api/v1/animations/preview/${items[0]!.id}?v=revision&autoplay=1&loop=1`)
      expect(preview.statusCode).toBe(200)
      expect(preview.headers['content-type']).toContain('text/html')
      expect(preview.headers['content-security-policy']).toContain('sandbox allow-scripts')
      expect(preview.headers['content-security-policy']).not.toContain('allow-same-origin')
      expect(preview.body).toContain('export function applyNativeMotion(')
      expect(preview.body).toContain('autoplay=true,loop=true')
      expect(preview.body).not.toContain("from'/api/")
      expect(preview.body).not.toMatch(/<script[^>]+src=/)
      const paused = await app.inject(`/api/v1/animations/preview/${items[0]!.id}`)
      expect(paused.body).toContain('autoplay=false,loop=false')
      expect((await app.inject(`/api/v1/animations/preview/${items[0]!.id}?loop=invalid`)).statusCode).not.toBe(200)
    } finally { await app.close() }
  })
})
