import {
  ThemeCustomReadSchema,
  ThemeCustomSearchSchema,
} from '@fastppt/theme-registry'
import type { RegisteredTheme } from '@fastppt/theme-registry'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'

const SearchQuerySchema = ThemeCustomSearchSchema.extend({
  limit: z.coerce.number().int().min(1).max(20).default(6),
  offset: z.coerce.number().int().min(0).default(0),
})
const ReadQuerySchema = ThemeCustomReadSchema.extend({
  maxChars: z.coerce.number().int().min(4000).max(300000).default(60000),
})

export function registerThemeCustomRoutes(
  app: FastifyInstance,
  resolveTheme: (themeId: string) => RegisteredTheme | undefined,
): void {
  app.get<{ Params: { themeId: string } }>(
    '/api/v1/themes/:themeId/custom',
    async (request, reply) => {
      const theme = resolveTheme(request.params.themeId)
      if (!theme) return reply.code(404).send({ message: 'Theme not found' })
      const input = SearchQuerySchema.parse(request.query)
      return theme.custom.search(input)
    },
  )
  app.get<{ Params: { themeId: string; id: string } }>(
    '/api/v1/themes/:themeId/custom/:id',
    async (request, reply) => {
      const theme = resolveTheme(request.params.themeId)
      if (!theme) return reply.code(404).send({ message: 'Theme not found' })
      const { id, maxChars } = ReadQuerySchema.parse({
        ...(request.query as object),
        id: request.params.id,
      })
      const value = await theme.custom.read(id, maxChars)
      return (
        value ??
        reply.code(404).send({ message: 'Theme custom composition not found' })
      )
    },
  )
}
