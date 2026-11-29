import { resolve } from 'node:path'

import { loadThemeRegistry } from '@fastppt/theme-registry'
import Fastify from 'fastify'
import { expect, it } from 'vitest'

import { registerThemeCustomRoutes } from '../src/theme-custom.js'

it('serves theme-scoped paginated metadata and complete source while preserving the theme visibility boundary', async () => {
  const registry = await loadThemeRegistry(resolve('../../themes'))
  const app = Fastify()
  registerThemeCustomRoutes(app, (themeId) =>
    themeId === 'slidev-theme-landing' ? registry.get(themeId) : undefined,
  )
  try {
    const response = await app.inject(
      '/api/v1/themes/slidev-theme-landing/custom?limit=1&offset=0',
    )
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      themeId: 'slidev-theme-landing',
      total: 2,
      limit: 1,
      offset: 0,
    })
    const detail = await app.inject(
      '/api/v1/themes/slidev-theme-landing/custom/three-step-process?maxChars=4000',
    )
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({
      markdown: expect.stringContaining('layout: content-flex'),
      assets: [],
      resource: { id: 'three-step-process', license: 'MIT' },
    })
    expect(
      (
        await app.inject(
          '/api/v1/themes/slidev-theme-landing/custom/three-metrics',
        )
      ).statusCode,
    ).toBe(404)
    expect(
      (await app.inject('/api/v1/themes/slidev-theme-xiaomi/custom'))
        .statusCode,
    ).toBe(404)
    expect((await app.inject('/api/v1/themes/missing/custom')).statusCode).toBe(
      404,
    )
  } finally {
    await app.close()
  }
})
