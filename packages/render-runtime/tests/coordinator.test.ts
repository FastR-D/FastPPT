import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { RuntimeCoordinator } from '../src/index.js'

it('shares an identified runtime, preserves independent command leases and rejects identity drift', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-coordinator-'))
  const identity = {
    protocolVersion: 1,
    instanceId: 'instance',
    workspaceRoot: root,
    workspaceId: createHash('sha256').update(root).digest('hex').slice(0, 20),
    pid: process.pid,
    startedAt: new Date().toISOString(),
    workers: [],
  }
  const deleted: string[] = [],
    leases = new Set<string>()
  let drift = false,
    legacy = false
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json')
    if (request.url === '/api/v1/runtime/capabilities') {
      if (legacy) {
        response.statusCode = 404
        response.end('{}')
      } else
        response.end(
          JSON.stringify({
            ...identity,
            ...(drift ? { instanceId: 'foreign' } : {}),
          }),
        )
      return
    }
    if (request.url === '/api/v1/workspace') {
      response.end(JSON.stringify({ root }))
      return
    }
    if (request.url === '/api/v1/runtime/leases') {
      const id = String(leases.size + 1)
      leases.add(id)
      response.end(JSON.stringify({ id }))
      return
    }
    if (
      request.url?.startsWith('/api/v1/runtime/leases/') &&
      request.method === 'DELETE'
    ) {
      deleted.push(request.url)
      response.end('{}')
      return
    }
    response.statusCode = 409
    response.end(
      JSON.stringify({
        error: {
          code: 'CAPTURE_STALE',
          message: 'Assets changed',
          retryable: true,
        },
      }),
    )
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port
  await mkdir(join(root, '.fastppt/runtime'), { recursive: true })
  await writeFile(
    join(root, '.fastppt/runtime/gateway.json'),
    JSON.stringify({
      version: 1,
      url: `http://127.0.0.1:${port}`,
      ...identity,
      renderToken: 'private',
      temporary: false,
    }),
  )
  const paths = {
    gatewayEntry: 'unused',
    workerEntry: 'unused',
    themesRoot: 'unused',
    commonSkillRoot: 'unused',
    mcpServerEntry: 'unused',
    slidevRunnerPath: 'unused',
    controlPath: 'unused',
  }
  const create = (
    mode: 'auto' | 'existing' = 'auto',
    capture: 'web' | 'headless' = 'web',
  ) => new RuntimeCoordinator({ root, paths, capture, mode, timeoutMs: 2000 })
  const first = create(),
    second = create()
  try {
    const [a, b] = await Promise.all([first.prepare(), second.prepare()])
    expect(a.instanceId).toBe(b.instanceId)
    expect(leases.size).toBe(2)
    await first.dispose()
    expect(deleted).toHaveLength(1)
    await expect(second.request('/changed')).rejects.toMatchObject({
      code: 'CAPTURE_STALE',
      retryable: true,
    })
    drift = true
    await expect(create().prepare()).rejects.toMatchObject({
      code: 'RUNTIME_INCOMPATIBLE',
    })
    drift = false
    legacy = true
    await expect(
      create('existing', 'headless').prepare(),
    ).rejects.toMatchObject({ code: 'RUNTIME_INCOMPATIBLE' })
    const old = create('existing')
    await old.prepare()
    expect(old.legacy).toBe(true)
    await old.dispose()
    await second.dispose()
    expect(deleted).toHaveLength(2)
  } finally {
    await first.dispose()
    await second.dispose()
    await new Promise<void>((done) => server.close(() => done()))
    await rm(root, { recursive: true, force: true })
  }
})
