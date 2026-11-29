import { z } from 'zod'

export const RENDER_PROTOCOL_VERSION = 1 as const
export const CaptureProviderSchema = z.enum(['headless', 'web', 'legacy-web'])
export const RenderErrorSchema = z.object({
  code: z.string(),
  stage: z.string(),
  message: z.string(),
  retryable: z.boolean().default(false),
  jobId: z.string().optional(),
  artifacts: z.array(z.string()).optional(),
})
export const CaptureBindingSchema = z.object({
  revision: z.string(),
  themeDigest: z.string().nullable(),
  masterDigest: z.string().nullable(),
  themeRuleDigest: z.string().nullable(),
  profileDigest: z.string().nullable(),
  optionsDigest: z.string(),
  dependenciesDigest: z.string(),
})
export const CaptureJobSchema = z.object({
  id: z.string().uuid(),
  parentJobId: z.string().optional(),
  workspaceId: z.string(),
  deckId: z.string(),
  kind: z.enum(['preview', 'export', 'overflow', 'quality']),
  provider: CaptureProviderSchema,
  status: z.enum([
    'queued',
    'claimed',
    'running',
    'completed',
    'failed',
    'cancelled',
  ]),
  createdAt: z.iso.datetime(),
  deadline: z.number(),
  binding: CaptureBindingSchema,
  pages: z.array(z.number().int().positive()).max(1000),
  slideCount: z.number().int().positive().max(1000),
  previewUrl: z.string(),
  theme: z.enum(['academy', 'landing', 'auto']).default('auto'),
  snapshotVersions: z
    .array(z.union([z.literal(1), z.literal(2)]))
    .default([1, 2]),
  viewport: z
    .object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .default({ width: 1440, height: 900 }),
  dpr: z.number().min(1).max(3).default(1),
  pdf: z.boolean().default(false),
  workerId: z.string().optional(),
  leaseToken: z.string().optional(),
  attempt: z.number().int().nonnegative().default(0),
  expiresAt: z.number().optional(),
  lastHeartbeatAt: z.number().optional(),
  completedPages: z.number().int().nonnegative().default(0),
  resultDigest: z.string().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: RenderErrorSchema.optional(),
})
export type CaptureJob = z.infer<typeof CaptureJobSchema>
export type CaptureBinding = z.infer<typeof CaptureBindingSchema>
export type RenderError = z.infer<typeof RenderErrorSchema>
export const RenderArtifactSchema = z.object({
  kind: z.string(),
  path: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  slide: z.number().int().positive().optional(),
})
export const RenderResultSchema = z.object({
  schemaVersion: z.literal(1),
  command: z.string(),
  status: z.enum([
    'completed',
    'failed',
    'partial',
    'review-required',
    'cancelled',
    'needs-input',
  ]),
  jobId: z.string().optional(),
  revision: z.string().optional(),
  slideCount: z.number().int().nonnegative().optional(),
  artifacts: z.array(RenderArtifactSchema).default([]),
  verification: z
    .object({
      structure: z.string(),
      visual: z.string(),
      applicationEditing: z.string(),
    })
    .default({
      structure: 'unverified',
      visual: 'unverified',
      applicationEditing: 'unverified',
    }),
  warnings: z.array(z.string()).default([]),
  timings: z.object({ totalMs: z.number().nonnegative() }),
  error: RenderErrorSchema.optional(),
  data: z.unknown().optional(),
})
export type RenderResult = z.infer<typeof RenderResultSchema>
export const CaptureLeaseSchema = z.object({
  workerId: z.string().uuid(),
  leaseToken: z.string().uuid(),
  attempt: z.number().int().positive(),
})
export const CaptureImagesSchema = z
  .array(
    z.object({
      slide: z.number().int().positive(),
      png: z.string().max(32 * 1024 * 1024),
    }),
  )
  .max(1000)
export const CaptureResultSchema = z.object({
  snapshot: z.unknown().optional(),
  inspection: z.unknown().optional(),
  images: CaptureImagesSchema.default([]),
  pdf: z
    .string()
    .max(128 * 1024 * 1024)
    .optional(),
  diagnostics: z
    .object({
      missingResources: z.array(z.string()).max(200),
      fonts: z.array(z.string()).max(200),
      pageText: z
        .array(
          z.object({
            slide: z.number().int().positive(),
            text: z.string().max(50000),
            words: z
              .array(
                z.object({
                  text: z.string(),
                  x: z.number(),
                  y: z.number(),
                  width: z.number(),
                  height: z.number(),
                }),
              )
              .max(2000)
              .optional(),
          }),
        )
        .max(1000)
        .optional(),
      browserVersion: z.string(),
      locale: z.string(),
      timings: z.record(z.string(), z.number().nonnegative()).optional(),
    })
    .optional(),
})
export type CaptureResult = z.infer<typeof CaptureResultSchema>
