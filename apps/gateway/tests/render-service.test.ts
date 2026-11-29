import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CaptureBinding } from '@fastppt/protocol'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'

import { registerRenderService } from '../src/render-service.js'

const binding: CaptureBinding = {
  revision: 'revision',
  themeDigest: null,
  masterDigest: null,
  themeRuleDigest: null,
  profileDigest: null,
  optionsDigest: 'options',
  dependenciesDigest: 'assets',
}
it('reclaims jobs owned by a command whose runtime lease expires', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  const root = await mkdtemp(join(tmpdir(), 'fastppt-command-expiry-')),
    app = Fastify(),
    cancelParent = vi.fn()
  const service = registerRenderService(app, {
    root,
    secret: 'root',
    workspaceId: 'w',
    instanceId: 'i',
    startedAt: new Date().toISOString(),
    temporary: false,
    binding: () => Promise.resolve(binding),
    prepare: () =>
      Promise.resolve({
        slideCount: 1,
        previewUrl: 'http://127.0.0.1:4317/',
        theme: 'auto',
      }),
    activeBusiness: () => 0,
    cancelParent,
    onIdle: () => {},
  })
  try {
    const lease = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/runtime/leases',
        headers: { authorization: 'Bearer root' },
        payload: {},
      })
    ).json<{ id: string }>()
    const task = await service.enqueue('deck', 'preview', { leaseId: lease.id })
    vi.advanceTimersByTime(17000)
    expect(service.manager.get(task.id)?.status).toBe('cancelled')
    expect(cancelParent).toHaveBeenCalledOnce()
    await expect(
      service.enqueue('deck', 'preview', { leaseId: lease.id }),
    ).rejects.toMatchObject({ code: 'RUNTIME_LEASE_EXPIRED' })
  } finally {
    await app.close()
    vi.useRealTimers()
    await rm(root, { recursive: true, force: true })
  }
})
it('scopes credentials, fences providers, commits idempotently and restores artifact evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-render-contract-')),
    secret = randomUUID()
  const create = () => {
    const app = Fastify()
    const service = registerRenderService(app, {
      root,
      secret,
      workspaceId: 'workspace',
      instanceId: 'instance',
      startedAt: new Date().toISOString(),
      temporary: false,
      binding: () => Promise.resolve(binding),
      prepare: () =>
        Promise.resolve({
          slideCount: 1,
          previewUrl: 'http://127.0.0.1:4317/preview/',
          theme: 'auto',
        }),
      activeBusiness: () => 0,
      cancelParent: () => {},
      onIdle: () => {},
    })
    return { app, service }
  }
  let { app, service } = create()
  const headers = { authorization: `Bearer ${secret}` }
  try {
    expect(
      (
        await app.inject({
          url: '/api/v1/runtime/leases',
          method: 'POST',
          payload: {},
        })
      ).statusCode,
    ).toBe(403)
    const grant = (
      await app.inject({
        url: '/api/v1/render/worker-credential',
        method: 'POST',
        headers,
        payload: {},
      })
    ).json<{ token: string }>()
    const registration = (
      await app.inject({
        url: '/api/v1/render/workers',
        method: 'POST',
        headers: { authorization: `Bearer ${grant.token}` },
        payload: { provider: 'headless', versions: [1, 2], pid: process.pid },
      })
    ).json<{ id: string; token: string }>()
    const workerHeaders = { authorization: `Bearer ${registration.token}` }
    expect(
      (
        await app.inject({
          url: '/api/v1/runtime/leases',
          method: 'POST',
          headers: workerHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(403)
    expect(
      (
        await app.inject({
          url: '/api/v1/render/workers',
          method: 'POST',
          headers: { authorization: `Bearer ${grant.token}` },
          payload: { provider: 'headless', versions: [2] },
        })
      ).statusCode,
    ).toBeGreaterThanOrEqual(400)
    const parentId = randomUUID(),
      task = await service.enqueue('deck', 'preview', { parentJobId: parentId })
    expect(() =>
      service.authorizeParent(parentId, undefined, 'headless'),
    ).toThrow('lease')
    expect(
      (
        await app.inject({
          url: `/api/v1/render/web/claim/${parentId}`,
          method: 'POST',
        })
      ).statusCode,
    ).toBe(403)
    const claim = (
      await app.inject({
        url: '/api/v1/render/claim',
        method: 'POST',
        headers: workerHeaders,
        payload: { workerId: registration.id },
      })
    ).json<{ job: { attempt: number; leaseToken: string } }>().job
    const payload = {
      workerId: registration.id,
      attempt: claim.attempt,
      leaseToken: claim.leaseToken,
      result: {
        images: [
          {
            slide: 1,
            png: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString(
              'base64',
            ),
          },
        ],
      },
    }
    // A standalone preview has no business snapshot endpoint.
    delete service.manager.jobs.get(task.id)!.parentJobId
    expect(
      (
        await app.inject({
          url: `/api/v1/render/jobs/${task.id}/complete`,
          method: 'POST',
          headers: workerHeaders,
          payload,
        })
      ).statusCode,
    ).toBe(200)
    expect(
      (
        await app.inject({
          url: `/api/v1/render/jobs/${task.id}/complete`,
          method: 'POST',
          headers: workerHeaders,
          payload,
        })
      ).statusCode,
    ).toBe(200)
    const manifest = JSON.parse(
      await readFile(
        join(root, '.fastppt/renders', task.id, 'manifest.json'),
        'utf8',
      ),
    ) as { capture: unknown; verification: unknown }
    expect(manifest.capture).not.toHaveProperty('leaseToken')
    expect(manifest.capture).not.toHaveProperty('workerId')
    expect(manifest.verification).toMatchObject({
      visual: 'source-rendered',
      applicationEditing: 'unverified',
    })
    await app.close()
    ;({ app, service } = create())
    expect(
      (
        await app.inject({ url: `/api/v1/render/jobs/${task.id}`, headers })
      ).json(),
    ).toMatchObject({ id: task.id, status: 'completed' })
    expect(
      (
        await app.inject({
          url: `/api/v1/render/jobs/${task.id}/artifacts/slide-001.png`,
          headers,
        })
      ).headers['content-type'],
    ).toBe('image/png')
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('accepts an owned Web capture and rejects an unleased completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fastppt-web-lease-')),
    app = Fastify()
  const service = registerRenderService(app, {
    root,
    secret: 'root',
    workspaceId: 'w',
    instanceId: 'i',
    startedAt: new Date().toISOString(),
    temporary: false,
    binding: () => Promise.resolve(binding),
    prepare: () =>
      Promise.resolve({
        slideCount: 1,
        previewUrl: 'http://127.0.0.1:4317/',
        theme: 'auto',
      }),
    activeBusiness: () => 0,
    cancelParent: () => {},
    onIdle: () => {},
  })
  try {
    const parentId = randomUUID(),
      task = await service.enqueue('deck', 'quality', {
        provider: 'web',
        parentJobId: parentId,
        pages: [1],
      })
    app.post(`/api/v1/inspections/${parentId}/result`, (request) => {
      service.authorizeParent(
        parentId,
        request.headers['x-fastppt-capture-lease'],
        'web',
      )
      return { accepted: true }
    })
    const claim = (
      await app.inject({
        url: `/api/v1/render/web/claim/${parentId}`,
        method: 'POST',
      })
    ).json<{
      job: { workerId: string; leaseToken: string; attempt: number }
      token: string
    }>()
    const payload = {
      workerId: claim.job.workerId,
      leaseToken: claim.job.leaseToken,
      attempt: claim.job.attempt,
      result: { images: [], inspection: { slide: 1 } },
    }
    expect(
      (
        await app.inject({
          url: `/api/v1/render/web/jobs/${task.id}/complete`,
          method: 'POST',
          payload,
        })
      ).statusCode,
    ).toBeGreaterThanOrEqual(400)
    expect(
      (
        await app.inject({
          url: `/api/v1/render/web/jobs/${task.id}/complete`,
          method: 'POST',
          headers: { 'x-fastppt-web-capture': claim.token },
          payload,
        })
      ).statusCode,
    ).toBe(200)
    expect(service.manager.activeCount()).toBe(0)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})
