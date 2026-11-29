import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'

import {
  CaptureJobSchema,
  CaptureLeaseSchema,
  CaptureResultSchema,
  RENDER_PROTOCOL_VERSION,
} from '@fastppt/protocol'
import type { CaptureBinding, CaptureJob } from '@fastppt/protocol'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'

import { CaptureError, CaptureJobManager } from './capture-jobs.js'

export interface RenderServiceOptions {
  ensureHeadlessWorker?: () => Promise<void>
  root: string
  workspaceId: string
  instanceId: string
  startedAt: string
  secret: string
  temporary: boolean
  binding: (
    deckId: string,
    profileDigest: string | null,
    optionsDigest: string,
  ) => Promise<CaptureBinding>
  prepare: (deckId: string) => Promise<{
    slideCount: number
    previewUrl: string
    theme: 'academy' | 'landing' | 'auto'
  }>
  activeBusiness: () => number
  cancelParent: (job: CaptureJob) => void
  onIdle: () => void
  onArtifactCreated?: () => void
}
const hash = (value: Buffer | string) =>
  createHash('sha256').update(value).digest('hex')

export function registerRenderService(
  app: FastifyInstance,
  options: RenderServiceOptions,
) {
  const leases = new Map<string, number>()
  const ownedCaptures = new Map<string, string>()
  const parents = new Map<string, string>()
  const webSessions = new Map<string, string>()
  const workerGrants = new Map<string, number>()
  const workerSessions = new Map<string, string>()
  let idleSince = Date.now()
  let wasActive = false
  const commandLease = (request: FastifyRequest) =>
    typeof request.headers['x-fastppt-runtime-lease'] === 'string'
      ? request.headers['x-fastppt-runtime-lease']
      : undefined
  const authorized = (request: FastifyRequest) => {
    const received = Buffer.from(
      String(request.headers.authorization ?? '').replace(/^Bearer /, ''),
    )
    const expected = Buffer.from(options.secret)
    if (
      received.length !== expected.length ||
      !timingSafeEqual(received, expected)
    ) {
      const error = new Error('Runtime credential required') as Error & {
        statusCode: number
      }
      error.statusCode = 403
      throw error
    }
  }
  function workerAuthorized(request: FastifyRequest, workerId: string) {
    const token = String(request.headers.authorization ?? '').replace(
      /^Bearer /,
      '',
    )
    if (token === options.secret) return
    if (workerSessions.get(workerId) !== token)
      throw new CaptureError(
        'WORKER_CREDENTIAL_INVALID',
        'Worker credential does not match its registration',
      )
  }
  const manager = new CaptureJobManager({
    verify: (job) =>
      options.binding(
        job.deckId,
        job.binding.profileDigest,
        job.binding.optionsDigest,
      ),
    onTerminal(job) {
      if (job.status !== 'completed') {
        const directory = join(options.root, '.fastppt/renders', job.id)
        try {
          mkdirSync(directory, { recursive: true })
          writeFileSync(join(directory, 'terminal.json'), JSON.stringify(job))
        } catch (cause) {
          app.log.warn(
            { error: cause },
            'Capture terminal state could not be persisted',
          )
        }
        options.cancelParent(job)
      } else options.onArtifactCreated?.()
    },
    async commit(job, result) {
      const requested = new Set(job.pages)
      if (
        result.images.length &&
        (result.images.length !== requested.size ||
          new Set(result.images.map((image) => image.slide)).size !==
            requested.size ||
          result.images.some((image) => !requested.has(image.slide)))
      )
        throw new CaptureError(
          'CAPTURE_INCOMPLETE',
          'Captured pages do not match the requested page set',
        )
      if (job.kind === 'preview' && result.images.length !== requested.size)
        throw new CaptureError(
          'CAPTURE_INCOMPLETE',
          'Preview requires all requested images',
        )
      const directory = join(options.root, '.fastppt/renders', job.id)
      await mkdir(directory, { recursive: true })
      await writeFile(
        join(directory, '.fastppt-capture-owner.json'),
        JSON.stringify({ pid: process.pid, deadline: job.deadline }),
      )
      const artifacts: {
        kind: string
        file: string
        sha256: string
        slide?: number
      }[] = []
      let total = 0
      for (const image of result.images) {
        const data = Buffer.from(image.png, 'base64')
        total += data.length
        if (
          !data
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
          total > 128 * 1024 * 1024
        )
          throw new CaptureError(
            'CAPTURE_PAYLOAD_INVALID',
            'Invalid or oversized PNG payload',
          )
        const file = `slide-${String(image.slide).padStart(3, '0')}.png`
        await writeFile(join(directory, `${file}.partial`), data)
        await rename(join(directory, `${file}.partial`), join(directory, file))
        artifacts.push({
          kind: 'slidev-png',
          file,
          sha256: hash(data),
          slide: image.slide,
        })
      }
      if (result.pdf) {
        const data = Buffer.from(result.pdf, 'base64')
        if (
          data.length > 96 * 1024 * 1024 ||
          !data.subarray(0, 5).equals(Buffer.from('%PDF-'))
        )
          throw new CaptureError('CAPTURE_PAYLOAD_INVALID', 'Invalid PDF')
        await writeFile(join(directory, 'source.pdf'), data)
        artifacts.push({
          kind: 'slidev-pdf',
          file: 'source.pdf',
          sha256: hash(data),
        })
      }
      const publicJob = { ...job }
      delete publicJob.workerId
      delete publicJob.leaseToken
      delete publicJob.expiresAt
      const manifest = {
        schemaVersion: 1,
        capture: {
          ...publicJob,
          status: 'completed',
          completedPages: job.pages.length,
        },
        jobId: job.id,
        revision: job.binding.revision,
        binding: job.binding,
        requestedPages: job.pages,
        slideCount: job.slideCount,
        source: 'slidev',
        viewport: job.viewport,
        dpr: job.dpr,
        animationState: 'all-visible',
        pdfRepresentation: job.pdf ? 'rasterized-source-pages' : null,
        artifacts,
        diagnostics: result.diagnostics,
        verification: {
          structure: 'unverified',
          visual: 'source-rendered',
          applicationEditing: 'unverified',
        },
      }
      await manager.verify(job)
      if (job.parentJobId) {
        const path =
          job.kind === 'export'
            ? `/api/v1/exports/${job.parentJobId}/snapshot`
            : `/api/v1/inspections/${job.parentJobId}/result`
        const response = await app.inject({
          method: 'POST',
          url: path,
          headers: {
            'content-type': 'application/json',
            'x-fastppt-capture-lease': JSON.stringify({
              id: job.id,
              workerId: job.workerId,
              attempt: job.attempt,
              leaseToken: job.leaseToken,
            }),
          },
          payload: JSON.stringify(
            job.kind === 'export' ? result.snapshot : result.inspection,
          ),
        })
        if (response.statusCode >= 400)
          throw new CaptureError(
            'CAPTURE_COMMIT_FAILED',
            response.body.slice(0, 2000),
          )
      }
      await writeFile(
        join(directory, 'manifest.json.partial'),
        JSON.stringify(manifest, null, 2),
      )
      await rename(
        join(directory, 'manifest.json.partial'),
        join(directory, 'manifest.json'),
      )
      await rm(join(directory, '.fastppt-capture-owner.json'), { force: true })
      return {
        manifest,
        manifestPath: join(directory, 'manifest.json'),
        artifacts: artifacts.map((artifact) => ({
          ...artifact,
          path: join(directory, artifact.file),
        })),
      }
    },
  })
  async function enqueue(
    deckId: string,
    kind: CaptureJob['kind'],
    input: {
      provider?: CaptureJob['provider']
      parentJobId?: string
      pages?: number[] | undefined
      deadline?: number | undefined
      profileDigest?: string | null
      options?: unknown
      pdf?: boolean
      leaseId?: string | undefined
    } = {},
  ) {
    if (
      input.leaseId &&
      (!leases.has(input.leaseId) ||
        (leases.get(input.leaseId) ?? 0) < Date.now())
    )
      throw new CaptureError(
        'RUNTIME_LEASE_EXPIRED',
        'Command lease is no longer active',
      )
    const prepared = await options.prepare(deckId)
    const pages =
      input.pages ??
      Array.from({ length: prepared.slideCount }, (_, index) => index + 1)
    if (
      !pages.length ||
      pages.some(
        (page) =>
          !Number.isSafeInteger(page) || page < 1 || page > prepared.slideCount,
      ) ||
      new Set(pages).size !== pages.length
    )
      throw new CaptureError(
        'INVALID_PAGE_RANGE',
        'Pages must be unique and within the deck',
      )
    const deadline = Math.min(
      input.deadline ?? Date.now() + 900_000,
      Date.now() + 900_000,
    )
    if (deadline <= Date.now())
      throw new CaptureError('TIMEOUT', 'Capture deadline exceeded')
    if ((input.provider ?? 'headless') === 'headless') await options.ensureHeadlessWorker?.()
    const job = manager.enqueue({
      workspaceId: options.workspaceId,
      deckId,
      kind,
      provider: input.provider ?? 'headless',
      pdf: input.pdf ?? false,
      ...prepared,
      pages,
      deadline,
      binding: await options.binding(
        deckId,
        input.profileDigest ?? null,
        hash(JSON.stringify(input.options ?? {})),
      ),
      ...(input.parentJobId ? { parentJobId: input.parentJobId } : {}),
    })
    if (job.parentJobId) parents.set(job.parentJobId, job.id)
    if (input.leaseId) ownedCaptures.set(job.id, input.leaseId)
    return job
  }
  const capabilities = () => ({
    protocolVersion: RENDER_PROTOCOL_VERSION,
    instanceId: options.instanceId,
    workspaceId: options.workspaceId,
    workspaceRoot: options.root,
    startedAt: options.startedAt,
    pid: process.pid,
    temporary: options.temporary,
    snapshotVersions: [1, 2],
    captureProviders: ['headless', 'web', 'legacy-web'],
    activeTasks: manager.activeCount() + options.activeBusiness(),
    leases: leases.size,
    workers: [...manager.workers.values()].map(
      ({ id, provider, expiresAt, pid }) => ({ id, provider, expiresAt, pid }),
    ),
  })
  async function restore(id: string) {
    z.string().uuid().parse(id)
    const current = manager.get(id)
    if (current) return current
    try {
      return CaptureJobSchema.parse(
        JSON.parse(
          await readFile(
            join(options.root, '.fastppt/renders', id, 'terminal.json'),
            'utf8',
          ),
        ),
      )
    } catch {
      /* Completed evidence is stored separately. */
    }
    try {
      const manifest = JSON.parse(
        await readFile(
          join(options.root, '.fastppt/renders', id, 'manifest.json'),
          'utf8',
        ),
      ) as {
        capture: unknown
        artifacts: { file: string; kind: string; sha256: string }[]
      }
      const job = CaptureJobSchema.parse(manifest.capture)
      job.result = {
        manifest,
        manifestPath: join(
          options.root,
          '.fastppt/renders',
          id,
          'manifest.json',
        ),
        artifacts: manifest.artifacts.map((entry) => ({
          ...entry,
          path: join(options.root, '.fastppt/renders', id, entry.file),
        })),
      }
      manager.jobs.set(job.id, job)
      return job
    } catch {
      return undefined
    }
  }
  app.get('/api/v1/runtime/capabilities', capabilities)
  app.get<{ Params: { id: string } }>(
    '/api/v1/decks/:id/render-binding',
    async (request) => {
      authorized(request)
      return {
        ...(await options.binding(request.params.id, null, hash('{}'))),
        ...(await options.prepare(request.params.id)),
      }
    },
  )
  app.get<{ Params: { id: string } }>(
    '/api/v1/render/parents/:id',
    (request, reply) => {
      authorized(request)
      const job = manager.parent(request.params.id)
      return job
        ? { job: manager.get(job.id) }
        : reply.code(404).send({ error: 'Capture parent not found' })
    },
  )
  app.post('/api/v1/runtime/leases', (request) => {
    authorized(request)
    const id = randomUUID()
    leases.set(id, Date.now() + 15_000)
    return { id, instanceId: options.instanceId, expiresAt: leases.get(id) }
  })
  app.post<{ Params: { id: string } }>(
    '/api/v1/runtime/leases/:id',
    (request, reply) => {
      authorized(request)
      if (!leases.has(request.params.id))
        return reply.code(409).send({ error: 'Lease expired' })
      leases.set(request.params.id, Date.now() + 15_000)
      return { id: request.params.id }
    },
  )
  app.delete<{ Params: { id: string } }>(
    '/api/v1/runtime/leases/:id',
    (request) => {
      authorized(request)
      releaseLease(request.params.id)
      return { released: true }
    },
  )
  app.post('/api/v1/render/worker-credential', (request) => {
    authorized(request)
    const token = randomUUID() + randomUUID()
    workerGrants.set(token, Date.now() + 15000)
    return { token, expiresAt: workerGrants.get(token) }
  })
  app.post('/api/v1/render/workers', (request) => {
    const credential = String(request.headers.authorization ?? '').replace(
      /^Bearer /,
      '',
    )
    if (credential !== options.secret) {
      if ((workerGrants.get(credential) ?? 0) < Date.now())
        throw new CaptureError(
          'WORKER_CREDENTIAL_INVALID',
          'Worker registration credential expired',
        )
      workerGrants.delete(credential)
    }
    const input = z
      .object({
        provider: z.enum(['headless', 'web']),
        versions: z.array(z.number()),
        pid: z.number().int().positive().optional(),
      })
      .parse(request.body)
    if (credential !== options.secret && input.provider !== 'headless')
      throw new CaptureError(
        'WORKER_CREDENTIAL_INVALID',
        'Credential is scoped to headless registration',
      )
    const worker = manager.register(input.provider, input.versions, input.pid)
    if (worker.existing) return worker
    const token = randomUUID() + randomUUID()
    workerSessions.set(worker.id, token)
    return { ...worker, token }
  })
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/workers/:id/heartbeat',
    (request) => {
      workerAuthorized(request, request.params.id)
      return manager.workerHeartbeat(request.params.id)
    },
  )
  app.delete<{ Params: { id: string } }>(
    '/api/v1/render/workers/:id',
    (request) => {
      workerAuthorized(request, request.params.id)
      manager.unregister(request.params.id)
      workerSessions.delete(request.params.id)
      return { removed: true }
    },
  )
  app.post('/api/v1/render/claim', async (request) => {
    const input = z
      .object({
        workerId: z.string().uuid(),
        jobId: z.string().uuid().optional(),
      })
      .parse(request.body)
    workerAuthorized(request, input.workerId)
    return { job: await manager.claim(input.workerId, input.jobId) }
  })
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/web/claim/:id',
    async (request, reply) => {
      const id = parents.get(request.params.id),
        parent = id ? manager.get(id) : undefined
      if (!parent) return { job: null }
      if (parent.provider !== 'web')
        return reply
          .code(403)
          .send({ error: 'This task is not assigned to Web capture' })
      const worker = manager.register('web', [1, 2])
      const job = await manager.claim(worker.id, parent.id)
      if (!job) {
        manager.unregister(worker.id)
        return { job: null }
      }
      const token = randomUUID()
      webSessions.set(worker.id, token)
      return { job, token }
    },
  )
  function webLease(request: FastifyRequest) {
    const lease = CaptureLeaseSchema.parse(request.body)
    if (
      webSessions.get(lease.workerId) !==
      request.headers['x-fastppt-web-capture']
    )
      throw new CaptureError(
        'CAPTURE_LEASE_STALE',
        'Web capture session is invalid',
      )
    return lease
  }
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/web/jobs/:id/heartbeat',
    (request) => {
      const lease = webLease(request)
      return manager.heartbeat(request.params.id, lease)
    },
  )
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/web/jobs/:id/fail',
    (request) => {
      const lease = webLease(request)
      const { message } = z
        .object({ message: z.string().max(8000) })
        .parse(request.body)
      const job = manager.fail(request.params.id, lease, message)
      webSessions.delete(lease.workerId)
      manager.unregister(lease.workerId)
      return job
    },
  )
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/web/jobs/:id/complete',
    async (request) => {
      const lease = webLease(request)
      const input = CaptureLeaseSchema.extend({
        result: CaptureResultSchema,
      }).parse(request.body)
      const job = manager.authorize(request.params.id, lease)
      if (job.provider !== 'web')
        throw new CaptureError(
          'CAPTURE_LEASE_STALE',
          'Web cannot complete a headless capture',
        )
      const completed = await manager.complete(
        request.params.id,
        lease,
        input.result,
      )
      webSessions.delete(lease.workerId)
      manager.unregister(lease.workerId)
      return completed
    },
  )
  app.post<{ Params: { id: string } }>(
    '/api/v1/decks/:id/renders',
    async (request) => {
      authorized(request)
      const input = z
        .object({
          pages: z.array(z.number().int().positive()).optional(),
          deadline: z.number().optional(),
          provider: z.enum(['headless', 'web']).default('headless'),
          pdf: z.boolean().default(false),
        })
        .parse(request.body)
      return enqueue(request.params.id, 'preview', {
        ...input,
        leaseId: commandLease(request),
      })
    },
  )
  app.get<{ Params: { id: string } }>(
    '/api/v1/render/jobs/:id',
    async (request, reply) => {
      authorized(request)
      return (
        (await restore(request.params.id)) ??
        reply.code(404).send({ error: 'Capture job not found' })
      )
    },
  )
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/jobs/:id/heartbeat',
    (request) => {
      const input = CaptureLeaseSchema.extend({
        completedPages: z.number().int().nonnegative().optional(),
      }).parse(request.body)
      workerAuthorized(request, input.workerId)
      return manager.heartbeat(request.params.id, input, input.completedPages)
    },
  )
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/jobs/:id/complete',
    async (request) => {
      const input = CaptureLeaseSchema.extend({
        result: CaptureResultSchema,
      }).parse(request.body)
      workerAuthorized(request, input.workerId)
      return manager.complete(request.params.id, input, input.result)
    },
  )
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/jobs/:id/fail',
    (request) => {
      const input = CaptureLeaseSchema.extend({
        message: z.string().max(8000),
        code: z.string().default('CAPTURE_FAILED'),
      }).parse(request.body)
      workerAuthorized(request, input.workerId)
      return manager.fail(request.params.id, input, input.message, input.code)
    },
  )
  app.post<{ Params: { id: string } }>(
    '/api/v1/render/jobs/:id/cancel',
    (request) => {
      authorized(request)
      return manager.cancel(request.params.id) ?? { status: 'cancelled' }
    },
  )
  app.get<{ Params: { id: string; file: string } }>(
    '/api/v1/render/jobs/:id/artifacts/:file',
    async (request, reply) => {
      authorized(request)
      const job = await restore(request.params.id)
      if (
        !job ||
        job.status !== 'completed' ||
        !/^(?:manifest\.json|source\.pdf|slide-\d{3,4}\.png)$/.test(
          request.params.file,
        )
      )
        return reply.code(404).send()
      const data = await readFile(
        join(options.root, '.fastppt/renders', job.id, request.params.file),
      )
      return reply
        .type(
          request.params.file.endsWith('.png')
            ? 'image/png'
            : request.params.file.endsWith('.pdf')
              ? 'application/pdf'
              : 'application/json',
        )
        .send(data)
    },
  )
  const timer = setInterval(() => {
    manager.sweep()
    for (const [token, expiresAt] of workerGrants)
      if (expiresAt < Date.now()) workerGrants.delete(token)
    for (const id of workerSessions.keys())
      if (!manager.workers.has(id)) workerSessions.delete(id)
    for (const id of webSessions.keys())
      if (!manager.workers.has(id)) webSessions.delete(id)
    for (const [parent, id] of parents)
      if (!manager.jobs.has(id)) parents.delete(parent)
    for (const [id, expiresAt] of leases)
      if (expiresAt < Date.now()) releaseLease(id)
    for (const id of ownedCaptures.keys())
      if (!manager.jobs.has(id)) ownedCaptures.delete(id)
    if (leases.size || manager.activeCount() || options.activeBusiness()) {
      idleSince = Date.now()
      wasActive = true
    } else if (wasActive) {
      idleSince = Date.now()
      wasActive = false
    }
    if (options.temporary && Date.now() - idleSince > 5000) options.onIdle()
  }, 1000)
  timer.unref()
  app.addHook('onClose', () => {
    clearInterval(timer)
  })
  function authorizeParent(
    parentId: string,
    header: unknown,
    provider?: string,
  ) {
    const id = parents.get(parentId)
    if (!id) {
      if (provider === 'headless' || provider === 'web')
        throw new CaptureError(
          'CAPTURE_LEASE_REQUIRED',
          'Task has not acquired a capture lease',
        )
      return
    }
    let lease: ReturnType<typeof CaptureLeaseSchema.parse>
    try {
      const data =
        typeof header === 'string' ? (JSON.parse(header) as unknown) : null
      lease = CaptureLeaseSchema.parse(data)
    } catch {
      throw new CaptureError(
        'CAPTURE_LEASE_REQUIRED',
        'This task requires a current capture lease',
      )
    }
    manager.authorize(id, lease)
  }
  function releaseLease(id: string) {
    leases.delete(id)
    for (const [captureId, owner] of ownedCaptures) {
      if (owner !== id) continue
      const job = manager.get(captureId)
      if (job) {
        if (!manager.terminal(job)) manager.cancel(captureId)
        else options.cancelParent(job)
      }
      ownedCaptures.delete(captureId)
    }
  }
  return {
    manager,
    enqueue,
    authorizeParent,
    capabilities,
    authorized,
    commandLease,
  }
}
