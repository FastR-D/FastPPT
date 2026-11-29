import { createHash, randomUUID } from 'node:crypto'

import { CaptureJobSchema, CaptureResultSchema } from '@fastppt/protocol'
import type {
  CaptureBinding,
  CaptureJob,
  CaptureResult,
} from '@fastppt/protocol'

export class CaptureError extends Error {
  readonly statusCode: number
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message)
    this.statusCode =
      code === 'CAPTURE_NOT_FOUND'
        ? 404
        : code.includes('CREDENTIAL')
          ? 403
          : code.startsWith('INVALID')
            ? 400
            : code === 'CAPTURE_PAYLOAD_TOO_LARGE'
              ? 413
              : 409
  }
}
type Lease = { workerId: string; leaseToken: string; attempt: number }
export type CaptureWorker = {
  id: string
  provider: 'headless' | 'web'
  versions: number[]
  expiresAt: number
  pid?: number
}
interface CaptureManagerOptions {
  now?: () => number
  leaseMs?: number
  verify: (job: CaptureJob) => Promise<CaptureBinding>
  commit: (
    job: CaptureJob,
    result: CaptureResult,
  ) => Promise<Record<string, unknown>>
  onTerminal?: (job: CaptureJob) => void
}

/** Atomic ownership lives here; notifications never grant permission to submit. */
export class CaptureJobManager {
  readonly jobs = new Map<string, CaptureJob>()
  readonly workers = new Map<string, CaptureWorker>()
  readonly #commits = new Map<string, Promise<CaptureJob>>()
  readonly #options: CaptureManagerOptions
  constructor(options: CaptureManagerOptions) {
    this.#options = options
  }
  now() {
    return this.#options.now?.() ?? Date.now()
  }
  register(provider: 'headless' | 'web', versions: number[], pid?: number) {
    this.sweep()
    if (!versions.some((version) => [1, 2].includes(version)))
      throw new CaptureError(
        'SNAPSHOT_INCOMPATIBLE',
        'No common snapshot version',
      )
    const existing = [...this.workers.values()].find(
      (worker) => worker.provider === provider && provider === 'headless',
    )
    if (existing) return { ...existing, existing: true }
    const worker: CaptureWorker = {
      id: randomUUID(),
      provider,
      versions,
      expiresAt: this.now() + 15_000,
      ...(pid ? { pid } : {}),
    }
    this.workers.set(worker.id, worker)
    return { ...worker, existing: false }
  }
  workerHeartbeat(id: string) {
    const worker = this.workers.get(id)
    if (!worker || worker.expiresAt < this.now())
      throw new CaptureError(
        'WORKER_EXPIRED',
        'Worker registration expired',
        true,
      )
    worker.expiresAt = this.now() + 15_000
    return worker
  }
  unregister(id: string) {
    this.workers.delete(id)
    this.sweep()
  }
  enqueue(
    input: Omit<
      CaptureJob,
      | 'id'
      | 'status'
      | 'createdAt'
      | 'attempt'
      | 'completedPages'
      | 'dpr'
      | 'theme'
      | 'viewport'
      | 'snapshotVersions'
    > &
      Partial<
        Pick<CaptureJob, 'dpr' | 'theme' | 'viewport' | 'snapshotVersions'>
      >,
  ) {
    this.sweep()
    if (
      [...this.jobs.values()].filter((job) => !this.terminal(job)).length >= 32
    )
      throw new CaptureError(
        'CAPTURE_QUEUE_FULL',
        'Capture queue is full',
        true,
      )
    const job = CaptureJobSchema.parse({
      ...input,
      id: randomUUID(),
      status: 'queued',
      createdAt: new Date(this.now()).toISOString(),
      attempt: 0,
      completedPages: 0,
    })
    this.jobs.set(job.id, job)
    return structuredClone(job)
  }
  terminal(job: CaptureJob) {
    return ['completed', 'failed', 'cancelled'].includes(job.status)
  }
  activeCount() {
    this.sweep()
    return [...this.jobs.values()].filter((job) => !this.terminal(job)).length
  }
  get(id: string) {
    this.sweep()
    const job = this.jobs.get(id)
    return job ? structuredClone(job) : undefined
  }
  parent(id: string) {
    return [...this.jobs.values()].find((job) => job.parentJobId === id)
  }
  async claim(workerId: string, jobId?: string) {
    this.sweep()
    const worker = this.workerHeartbeat(workerId)
    if (
      [...this.jobs.values()].some((job) =>
        ['claimed', 'running'].includes(job.status),
      )
    )
      return null
    const job = [...this.jobs.values()].find(
      (job) =>
        job.status === 'queued' &&
        job.provider === worker.provider &&
        (!jobId || job.id === jobId),
    )
    if (!job) return null
    if (
      !job.snapshotVersions.some((version) => worker.versions.includes(version))
    ) {
      this.failJob(
        job,
        'SNAPSHOT_INCOMPATIBLE',
        'Worker and capture job have no common snapshot version',
      )
      return null
    }
    job.status = 'claimed'
    job.workerId = workerId
    job.leaseToken = randomUUID()
    job.attempt++
    job.lastHeartbeatAt = this.now()
    job.expiresAt = Math.min(
      job.deadline,
      this.now() + (this.#options.leaseMs ?? 15_000),
    )
    try {
      await this.verify(job)
    } catch (cause) {
      this.failJob(job, 'CAPTURE_STALE', String(cause))
      throw cause
    }
    return structuredClone(job)
  }
  authorize(id: string, lease: Lease) {
    this.sweep()
    const job = this.jobs.get(id)
    if (!job)
      throw new CaptureError('CAPTURE_NOT_FOUND', 'Capture job was not found')
    if (
      job.workerId !== lease.workerId ||
      job.leaseToken !== lease.leaseToken ||
      job.attempt !== lease.attempt ||
      job.status === 'cancelled' ||
      job.status === 'failed'
    )
      throw new CaptureError(
        'CAPTURE_LEASE_STALE',
        'Capture lease is no longer current',
      )
    return job
  }
  heartbeat(id: string, lease: Lease, completedPages?: number) {
    const job = this.authorize(id, lease)
    if (this.terminal(job)) return structuredClone(job)
    this.workerHeartbeat(lease.workerId)
    job.status = 'running'
    job.lastHeartbeatAt = this.now()
    job.expiresAt = Math.min(
      job.deadline,
      this.now() + (this.#options.leaseMs ?? 15_000),
    )
    if (completedPages !== undefined)
      job.completedPages = Math.max(
        job.completedPages,
        Math.min(job.pages.length, completedPages),
      )
    return structuredClone(job)
  }
  async verify(job: CaptureJob) {
    if (
      JSON.stringify(await this.#options.verify(job)) !==
      JSON.stringify(job.binding)
    )
      throw new CaptureError(
        'CAPTURE_STALE',
        'Source, theme, master, rules or dependencies changed during capture',
        true,
      )
  }
  async complete(
    id: string,
    lease: Lease,
    input: unknown,
  ): Promise<CaptureJob> {
    const result = CaptureResultSchema.parse(input)
    if (Buffer.byteLength(JSON.stringify(result)) > 256 * 1024 * 1024)
      throw new CaptureError(
        'CAPTURE_PAYLOAD_TOO_LARGE',
        'Capture payload exceeds 256 MiB',
      )
    const digest = createHash('sha256')
      .update(JSON.stringify(result))
      .digest('hex')
    const job = this.authorize(id, lease)
    if (job.status === 'completed') {
      if (job.resultDigest !== digest)
        throw new CaptureError(
          'CAPTURE_RESULT_CONFLICT',
          'Duplicate result has a different digest',
        )
      return structuredClone(job)
    }
    const existing = this.#commits.get(id)
    if (existing) {
      await existing
      return this.complete(id, lease, result)
    }
    const commit = (async () => {
      try {
        await this.verify(job)
        this.authorize(id, lease)
        job.result = await this.#options.commit(structuredClone(job), result)
        await this.verify(job)
        this.authorize(id, lease)
        job.status = 'completed'
        job.resultDigest = digest
        job.completedPages = job.pages.length
        this.#options.onTerminal?.(job)
        return structuredClone(job)
      } catch (cause) {
        this.failJob(
          job,
          cause instanceof CaptureError ? cause.code : 'CAPTURE_FAILED',
          cause instanceof Error ? cause.message : String(cause),
        )
        throw cause
      }
    })()
    this.#commits.set(id, commit)
    try {
      return await commit
    } finally {
      this.#commits.delete(id)
    }
  }
  fail(id: string, lease: Lease, message: string, code = 'CAPTURE_FAILED') {
    const job = this.authorize(id, lease)
    this.failJob(job, code, message)
    return structuredClone(job)
  }
  cancel(id: string) {
    const job = this.jobs.get(id)
    if (job && !this.terminal(job)) {
      job.status = 'cancelled'
      this.#options.onTerminal?.(job)
    }
    return job
  }
  failJob(job: CaptureJob, code: string, message: string) {
    if (this.terminal(job)) return
    job.status = 'failed'
    job.error = {
      code,
      stage: 'capture',
      message,
      retryable: ['CAPTURE_STALE', 'WORKER_EXPIRED'].includes(code),
      jobId: job.id,
    }
    this.#options.onTerminal?.(job)
  }
  sweep() {
    const now = this.now()
    for (const worker of this.workers.values())
      if (worker.expiresAt < now) this.workers.delete(worker.id)
    for (const job of this.jobs.values()) {
      if (this.terminal(job)) continue
      if (job.deadline <= now) {
        this.failJob(job, 'TIMEOUT', 'Capture deadline exceeded')
        continue
      }
      if (
        ['claimed', 'running'].includes(job.status) &&
        ((job.expiresAt ?? 0) < now || !this.workers.has(job.workerId!))
      ) {
        if (job.attempt >= 3)
          this.failJob(
            job,
            'WORKER_EXPIRED',
            'Capture worker failed after three attempts',
          )
        else {
          job.status = 'queued'
          delete job.workerId
          delete job.leaseToken
          job.completedPages = 0
        }
      }
    }
    if (this.jobs.size > 512)
      for (const job of this.jobs.values()) {
        if (this.jobs.size <= 512) break
        if (this.terminal(job)) this.jobs.delete(job.id)
      }
  }
}
