import { describe, expect, it, vi } from 'vitest'
import { CaptureJobManager } from '../src/capture-jobs.js'
import type { CaptureBinding } from '@fastppt/protocol'

const binding: CaptureBinding = {
  revision: 'r1',
  themeDigest: 't',
  masterDigest: null,
  themeRuleDigest: null,
  profileDigest: null,
  optionsDigest: 'o',
  dependenciesDigest: 'd1',
}
function fixture() {
  let now = 1000
  let current = { ...binding }
  const commit = vi.fn(() => Promise.resolve({ accepted: true }))
  const onTerminal = vi.fn()
  const manager = new CaptureJobManager({
    now: () => now,
    leaseMs: 500,
    verify: () => Promise.resolve(current),
    commit,
    onTerminal,
  })
  const enqueue = () =>
    manager.enqueue({
      workspaceId: 'workspace',
      deckId: 'deck',
      kind: 'quality',
      provider: 'headless',
      pages: [1],
      slideCount: 1,
      previewUrl: 'http://127.0.0.1:4317/preview/',
      deadline: 30000,
      binding,
      pdf: false,
    })
  return {
    manager,
    enqueue,
    commit,
    onTerminal,
    advance: (amount: number) => {
      now += amount
    },
    change: () => {
      current = { ...binding, dependenciesDigest: 'd2' }
    },
  }
}
const lease = (job: {
  workerId?: string | undefined
  leaseToken?: string | undefined
  attempt: number
}) => ({
  workerId: job.workerId!,
  leaseToken: job.leaseToken!,
  attempt: job.attempt,
})
describe('capture ownership and content fencing', () => {
  it('atomically assigns one owner and serializes captures', async () => {
    const { manager, enqueue } = fixture()
    const first = enqueue()
    enqueue()
    const worker = manager.register('headless', [1, 2])
    const claims = await Promise.all([
      manager.claim(worker.id),
      manager.claim(worker.id),
    ])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(claims.find(Boolean)!.id).toBe(first.id)
  })
  it('retries an expired attempt while rejecting the prior token', async () => {
    const { manager, enqueue, advance } = fixture()
    const job = enqueue()
    const worker = manager.register('headless', [2])
    const first = (await manager.claim(worker.id))!
    advance(501)
    manager.sweep()
    const second = (await manager.claim(worker.id))!
    expect(second.attempt).toBe(2)
    expect(second.leaseToken).not.toBe(first.leaseToken)
    await expect(
      manager.complete(job.id, lease(first), { images: [], inspection: {} }),
    ).rejects.toMatchObject({ code: 'CAPTURE_LEASE_STALE' })
  })
  it('commits identical results once and rejects conflicting repeated submissions', async () => {
    const { manager, enqueue, commit } = fixture()
    const job = enqueue()
    const worker = manager.register('headless', [1, 2])
    const claimed = (await manager.claim(worker.id))!
    const body = { images: [], inspection: { slide: 1 } }
    await Promise.all([
      manager.complete(job.id, lease(claimed), body),
      manager.complete(job.id, lease(claimed), body),
    ])
    expect(commit).toHaveBeenCalledTimes(1)
    await expect(
      manager.complete(job.id, lease(claimed), {
        images: [],
        inspection: { slide: 2 },
      }),
    ).rejects.toMatchObject({ code: 'CAPTURE_RESULT_CONFLICT' })
  })
  it('rejects changed assets even when the Markdown revision is unchanged', async () => {
    const { manager, enqueue, change, commit } = fixture()
    const job = enqueue()
    const worker = manager.register('headless', [2])
    const claimed = (await manager.claim(worker.id))!
    change()
    await expect(
      manager.complete(job.id, lease(claimed), { images: [], inspection: {} }),
    ).rejects.toMatchObject({ code: 'CAPTURE_STALE' })
    expect(commit).not.toHaveBeenCalled()
    expect(manager.get(job.id)?.status).toBe('failed')
  })
  it('fences cancellation and bounds retries/deadlines', async () => {
    const { manager, enqueue, advance } = fixture()
    const worker = manager.register('headless', [2])
    const cancelled = enqueue()
    const claimed = (await manager.claim(worker.id))!
    manager.cancel(cancelled.id)
    await expect(
      manager.complete(cancelled.id, lease(claimed), { images: [] }),
    ).rejects.toMatchObject({ code: 'CAPTURE_LEASE_STALE' })
    const retry = enqueue()
    for (let attempt = 0; attempt < 3; attempt++) {
      await manager.claim(worker.id)
      advance(501)
      manager.sweep()
    }
    expect(manager.get(retry.id)?.error?.code).toBe('WORKER_EXPIRED')
    const expired = enqueue()
    advance(30000)
    expect(manager.get(expired.id)?.error?.code).toBe('TIMEOUT')
  })
  it('keeps providers and snapshot versions explicit', async () => {
    const { manager } = fixture()
    const job = manager.enqueue({
      workspaceId: 'w',
      deckId: 'd',
      kind: 'quality',
      provider: 'web',
      pages: [1],
      slideCount: 1,
      previewUrl: 'http://127.0.0.1:1',
      deadline: 30000,
      binding,
      pdf: false,
    })
    const headless = manager.register('headless', [2])
    expect(await manager.claim(headless.id)).toBeNull()
    const web = manager.register('web', [1])
    expect((await manager.claim(web.id))?.id).toBe(job.id)
  })
})
