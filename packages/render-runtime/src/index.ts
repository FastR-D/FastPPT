import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  access,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'

export class RenderRuntimeError extends Error {
  jobId?: string
  artifacts?: string[]
  constructor(
    readonly code: string,
    message: string,
    readonly stage = 'runtime',
    readonly retryable = false,
  ) {
    super(message)
  }
}
export interface RenderRuntimePaths {
  gatewayEntry: string
  workerEntry: string
  themesRoot: string
  commonSkillRoot: string
  mcpServerEntry: string
  slidevRunnerPath: string
  controlPath: string
}
export interface RuntimeMetadata {
  version: 1
  url: string
  pid: number
  startedAt: string
  instanceId: string
  workspaceId: string
  renderToken: string
  temporary: boolean
}
export function processExists(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}
export async function readRuntimeMetadata(
  root: string,
): Promise<RuntimeMetadata | undefined> {
  try {
    const value = JSON.parse(
      await readFile(join(root, '.fastppt/runtime/gateway.json'), 'utf8'),
    ) as RuntimeMetadata
    if (
      value.version !== 1 ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(value.url) ||
      !Number.isSafeInteger(value.pid) ||
      value.pid < 1
    )
      return undefined
    return value
  } catch {
    return undefined
  }
}
async function openLog(path: string) {
  if ((await stat(path).catch(() => ({ size: 0 }))).size > 4 * 1024 * 1024) {
    await rm(`${path}.1`, { force: true })
    await rename(path, `${path}.1`).catch(() => undefined)
  }
  return open(path, 'a', 0o600)
}
async function boundLog(path: string) {
  const handle = await open(path, 'r+')
  try {
    const info = await handle.stat()
    if (info.size <= 8 * 1024 * 1024) return
    const tail = Buffer.alloc(2 * 1024 * 1024)
    await handle.read(
      tail,
      0,
      tail.length,
      Math.max(0, info.size - tail.length),
    )
    await writeFile(`${path}.1`, tail, { mode: 0o600 })
    await handle.truncate(0)
  } finally {
    await handle.close()
  }
}
export class RuntimeCoordinator {
  deadline: number
  readonly signal: AbortSignal
  readonly #controller = new AbortController()
  readonly #options: {
    root: string
    paths: RenderRuntimePaths
    mode?: 'auto' | 'existing'
    capture?: 'headless' | 'web'
    browserPath?: string
    timeoutMs?: number
    signal?: AbortSignal
    persistent?: boolean
    progress?: (stage: string) => void
  }
  #runtime: RuntimeMetadata | undefined
  #leaseId: string | undefined
  #heartbeat: ReturnType<typeof setInterval> | undefined
  #preparing: Promise<RuntimeMetadata> | undefined
  #workerStarts = 0
  legacy = false
  readonly #captures = new Set<string>()
  readonly #exports = new Set<string>()
  readonly #ownerKey = randomUUID()
  constructor(options: RuntimeCoordinator['options']) {
    this.#options = options
    this.deadline = Date.now() + (options.timeoutMs ?? 900_000)
    this.signal = AbortSignal.any([
      this.#controller.signal,
      ...(!options.persistent
        ? [AbortSignal.timeout(options.timeoutMs ?? 900_000)]
        : []),
      ...(options.signal ? [options.signal] : []),
    ])
  }
  // Public structural type avoids coupling consumers to the Worker driver.
  get options() {
    return this.#options
  }
  renewDeadline(timeoutMs = this.#options.timeoutMs ?? 900_000) {
    this.deadline = Date.now() + timeoutMs
  }
  check() {
    if (this.#controller.signal.reason instanceof RenderRuntimeError)
      throw this.#controller.signal.reason
    if (this.signal.aborted || Date.now() >= this.deadline)
      throw new RenderRuntimeError(
        this.#options.signal?.aborted ? 'CANCELLED' : 'TIMEOUT',
        'Command deadline exceeded or command cancelled',
        'runtime',
      )
  }
  async delay(ms = 150) {
    this.check()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        done,
        Math.min(ms, Math.max(1, this.deadline - Date.now())),
      )
      const abort = () => {
        clearTimeout(timer)
        reject(
          this.#controller.signal.reason instanceof RenderRuntimeError
            ? this.#controller.signal.reason
            : new RenderRuntimeError(
                this.#options.signal?.aborted ? 'CANCELLED' : 'TIMEOUT',
                this.#options.signal?.aborted
                  ? 'Command interrupted'
                  : 'Command deadline exceeded',
                'runtime',
              ),
        )
      }
      const signal = this.signal
      function done() {
        signal.removeEventListener('abort', abort)
        resolve()
      }
      signal.addEventListener('abort', abort, { once: true })
    })
    this.check()
  }
  async prepare(): Promise<RuntimeMetadata> {
    this.#preparing ??= this.#prepare()
    return this.#preparing
  }
  async #prepare() {
    this.check()
    const root = await realpath(this.#options.root)
    const directory = join(root, '.fastppt/runtime')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const lock = join(directory, 'startup.lock')
    let locked = false
    while (!locked) {
      this.check()
      try {
        await mkdir(lock)
        await writeFile(
          join(lock, 'owner.json'),
          JSON.stringify({ pid: process.pid, nonce: randomUUID() }),
        )
        locked = true
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause
        try {
          const owner = JSON.parse(
            await readFile(join(lock, 'owner.json'), 'utf8'),
          ) as { pid: number }
          if (!processExists(owner.pid))
            await rm(lock, { recursive: true, force: true })
        } catch {
          if (
            Date.now() -
              (await stat(lock).catch(() => ({ mtimeMs: Date.now() })))
                .mtimeMs >
            10_000
          )
            await rm(lock, { recursive: true, force: true })
        }
        await this.delay()
      }
    }
    try {
      let runtime = await readRuntimeMetadata(root)
      if (runtime && processExists(runtime.pid)) {
        await this.#verify(runtime, root)
      } else {
        if (this.#options.mode === 'existing')
          throw new RenderRuntimeError(
            'RUNTIME_REQUIRED',
            'No compatible Gateway is running; use --runtime auto',
          )
        this.#options.progress?.('Starting temporary Gateway')
        await access(this.#options.paths.gatewayEntry)
        const log = await openLog(join(directory, 'gateway.log'))
        const child = spawn(
          process.execPath,
          [this.#options.paths.gatewayEntry],
          {
            detached: true,
            stdio: ['ignore', log.fd, log.fd],
            env: {
              ...process.env,
              FASTPPT_RUNTIME_STARTUP: JSON.stringify({
                ...this.#options.paths,
                workspaceRoot: root,
              }),
            },
          },
        )
        child.unref()
        await log.close()
        let failure: Error | undefined
        child.on('error', (error) => {
          failure = error
        })
        while (true) {
          this.check()
          if (failure || child.exitCode !== null)
            throw new RenderRuntimeError(
              'RUNTIME_START_FAILED',
              `Temporary Gateway failed. See ${join(directory, 'gateway.log')}`,
            )
          runtime = await readRuntimeMetadata(root)
          if (runtime && runtime.pid === child.pid) {
            try {
              await this.#verify(runtime, root)
              break
            } catch (cause) {
              if (
                cause instanceof RenderRuntimeError &&
                cause.code === 'RUNTIME_INCOMPATIBLE'
              )
                throw cause
            }
          }
          await this.delay()
        }
      }
      this.#runtime = runtime!
      if (this.legacy) return runtime
      const lease = await this.request<{ id: string }>(
        '/api/v1/runtime/leases',
        {},
        'POST',
        false,
      )
      this.#leaseId = lease.id
      this.#heartbeat = setInterval(() => {
        void fetch(`${this.#runtime!.url}/api/v1/runtime/leases/${lease.id}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.#runtime!.renderToken}` },
          signal: AbortSignal.timeout(3000),
        })
          .then(async (response) => {
            if (!response.ok)
              throw new RenderRuntimeError(
                'RUNTIME_LEASE_EXPIRED',
                'Runtime lease expired',
              )
            await Promise.all(
              ['gateway.log', 'worker.log'].map((name) =>
                boundLog(
                  join(this.#options.root, '.fastppt/runtime', name),
                ).catch(() => undefined),
              ),
            )
            if (this.#options.capture !== 'web' && Date.now() < this.deadline)
              await this.#ensureWorker()
          })
          .catch((cause) => this.#controller.abort(cause))
      }, 3000)
      this.#heartbeat.unref()
      if (this.#options.capture !== 'web') await this.#ensureWorker()
      return runtime
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
  }
  async #verify(runtime: RuntimeMetadata, root: string) {
    let response: Response
    try {
      response = await fetch(`${runtime.url}/api/v1/runtime/capabilities`, {
        signal: AbortSignal.any([this.signal, AbortSignal.timeout(3000)]),
      })
    } catch {
      throw new RenderRuntimeError(
        'RUNTIME_UNAVAILABLE',
        'Registered Gateway is not responding; it was not replaced or stopped',
        'runtime',
        true,
      )
    }
    if (response.status === 404) {
      if (
        this.#options.capture === 'web' &&
        this.#options.mode === 'existing'
      ) {
        const workspace = (await fetch(`${runtime.url}/api/v1/workspace`, {
          signal: AbortSignal.any([this.signal, AbortSignal.timeout(3000)]),
        }).then((response) => response.json())) as { root?: string }
        if (workspace.root !== root)
          throw new RenderRuntimeError(
            'RUNTIME_INCOMPATIBLE',
            'Legacy Gateway belongs to a different workspace',
          )
        this.legacy = true
        return
      }
      throw new RenderRuntimeError(
        'RUNTIME_INCOMPATIBLE',
        'This Gateway does not support headless rendering; upgrade it or explicitly use --capture web --runtime existing',
      )
    }
    const value = (await response.json()) as {
      protocolVersion: number
      instanceId: string
      workspaceId: string
      workspaceRoot: string
      pid: number
      startedAt: string
    }
    const workspaceId = createHash('sha256')
      .update(root)
      .digest('hex')
      .slice(0, 20)
    if (
      !response.ok ||
      value.protocolVersion !== 1 ||
      value.instanceId !== runtime.instanceId ||
      value.workspaceId !== workspaceId ||
      value.workspaceRoot !== root ||
      value.pid !== runtime.pid ||
      value.startedAt !== runtime.startedAt ||
      !runtime.renderToken
    )
      throw new RenderRuntimeError(
        'RUNTIME_INCOMPATIBLE',
        'Gateway identity, workspace or render protocol does not match runtime metadata',
      )
  }
  async #ensureWorker() {
    this.check()
    const capabilities = await this.request<{
      workers: { provider: string }[]
    }>('/api/v1/runtime/capabilities', undefined, 'GET', false)
    if (capabilities.workers.some((worker) => worker.provider === 'headless'))
      return
    if (++this.#workerStarts > 3)
      throw new RenderRuntimeError(
        'WORKER_START_FAILED',
        'Render Worker could not stay available; inspect .fastppt/runtime/worker.log',
      )
    this.#options.progress?.('Starting Render Worker')
    const log = await openLog(
      join(this.#options.root, '.fastppt/runtime/worker.log'),
    )
    const runtime = this.#runtime!
    const credential = await this.request<{ token: string }>(
      '/api/v1/render/worker-credential',
      {},
      'POST',
      false,
    )
    const child = spawn(process.execPath, [this.#options.paths.workerEntry], {
      detached: true,
      stdio: ['ignore', log.fd, log.fd],
      env: {
        ...process.env,
        FASTPPT_RENDER_WORKER: JSON.stringify({
          url: runtime.url,
          secret: credential.token,
          instanceId: runtime.instanceId,
          ...(this.#options.browserPath
            ? { browserPath: this.#options.browserPath }
            : {}),
        }),
      },
    })
    child.unref()
    await log.close()
    let failed: Error | undefined
    child.on('error', (cause) => {
      failed = cause
    })
    while (true) {
      this.check()
      if (failed || child.exitCode !== null)
        throw new RenderRuntimeError(
          'BROWSER_UNAVAILABLE',
          `Render Worker failed to launch. Run fastppt doctor --scope render. Log: ${join(this.#options.root, '.fastppt/runtime/worker.log')}`,
        )
      const value = await this.request<{ workers: { provider: string }[] }>(
        '/api/v1/runtime/capabilities',
        undefined,
        'GET',
        false,
      )
      if (value.workers.some((worker) => worker.provider === 'headless')) return
      await this.delay()
    }
  }
  async request<T = Record<string, unknown>>(
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
    prepare = true,
  ): Promise<T> {
    if (prepare) await this.prepare()
    this.check()
    const response = await fetch(`${this.#runtime!.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#runtime!.renderToken}`,
        ...(this.#leaseId ? { 'x-fastppt-runtime-lease': this.#leaseId } : {}),
        ...(this.#runtime!.instanceId
          ? { 'x-fastppt-runtime-instance': this.#runtime!.instanceId }
          : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([
        this.signal,
        AbortSignal.timeout(Math.max(1, this.deadline - Date.now())),
      ]),
    })
    const value = (
      response.status === 204 ? {} : await response.json()
    ) as T & { error?: unknown }
    if (!response.ok) {
      const error = value.error as
        { code?: string; message?: string; retryable?: boolean } | undefined
      throw new RenderRuntimeError(
        typeof error?.code === 'string' ? error.code : 'GATEWAY_REQUEST_FAILED',
        error?.message ?? JSON.stringify(value.error ?? value),
        path,
        error?.retryable ?? response.status >= 500,
      )
    }
    return value
  }
  async bytes(path: string) {
    await this.prepare()
    this.check()
    const response = await fetch(new URL(path, this.#runtime!.url), {
      headers: {
        authorization: `Bearer ${this.#runtime!.renderToken}`,
        ...(this.#runtime!.instanceId
          ? { 'x-fastppt-runtime-instance': this.#runtime!.instanceId }
          : {}),
      },
      signal: AbortSignal.any([
        this.signal,
        AbortSignal.timeout(Math.max(1, this.deadline - Date.now())),
      ]),
    })
    if (!response.ok)
      throw new RenderRuntimeError(
        'ARTIFACT_DOWNLOAD_FAILED',
        `${response.status}: ${await response.text()}`,
        'download',
      )
    const data = Buffer.from(await response.arrayBuffer())
    this.check()
    return data
  }
  async trackCapture(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id))
      throw new RenderRuntimeError('INVALID_CAPTURE_ID', 'Invalid capture id')
    this.#captures.add(id)
    const directory = join(this.#options.root, '.fastppt/renders', id)
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, `.fastppt-command-${this.#ownerKey}.json`),
      JSON.stringify({ pid: process.pid, deadline: this.deadline }),
    )
  }
  async finishCapture(id: string) {
    this.#captures.delete(id)
    await rm(
      join(
        this.#options.root,
        '.fastppt/renders',
        id,
        `.fastppt-command-${this.#ownerKey}.json`,
      ),
      { force: true },
    )
  }
  trackExport(id: string) {
    this.#exports.add(id)
  }
  finishExport(id: string) {
    this.#exports.delete(id)
  }
  async releaseCaptures() {
    const runtime = this.#runtime
    if (!runtime) return
    await Promise.all(
      [...this.#captures].map((id) =>
        fetch(`${runtime.url}/api/v1/render/jobs/${id}/cancel`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${runtime.renderToken}`,
            'x-fastppt-runtime-instance': runtime.instanceId,
          },
          signal: AbortSignal.timeout(3000),
        }).catch(() => undefined),
      ),
    )
    await Promise.all([...this.#captures].map((id) => this.finishCapture(id)))
  }
  async dispose() {
    if (this.#heartbeat) clearInterval(this.#heartbeat)
    if (!this.#runtime) return
    const runtime = this.#runtime
    // Cleanup gets its own small bounded window after the operation's deadline.
    const request = async (path: string, method = 'POST') =>
      fetch(`${runtime.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${runtime.renderToken}` },
        signal: AbortSignal.timeout(3000),
      }).catch(() => undefined)
    await this.releaseCaptures()
    await Promise.all(
      [...this.#exports].map((id) => request(`/api/v1/exports/${id}/cancel`)),
    )
    if (this.#leaseId)
      await request(`/api/v1/runtime/leases/${this.#leaseId}`, 'DELETE')
    this.#runtime = undefined
  }
}
export { RenderClient } from './client.js'
export { deliverFiles, atomicJson } from './delivery.js'
