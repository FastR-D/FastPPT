import type { CaptureJob } from '@fastppt/protocol'
import type { RuntimeCoordinator } from './index.js'
import { RenderRuntimeError } from './index.js'
import { parseSlidevDocument } from '@fastppt/markdown/parser'

export class RenderClient {
  constructor(
    readonly runtime: RuntimeCoordinator,
    readonly provider: 'headless' | 'web' = 'headless',
  ) {}
  async deck(path = 'slides.md') {
    const decks =
      await this.runtime.request<
        { id: string; entryFile: string; revision: string }[]
      >('/api/v1/decks')
    const deck = decks.find(
      (deck) => deck.entryFile === path.replaceAll('\\', '/'),
    )
    if (!deck)
      throw new RenderRuntimeError(
        'DECK_NOT_FOUND',
        `Gateway does not manage deck: ${path}`,
        'input',
      )
    return deck
  }
  async binding(path: string) {
    const deck = await this.deck(path)
    if (this.runtime.legacy) {
      const file = await this.runtime.request<{ content: string }>(
        `/api/v1/workspace/files/content?path=${encodeURIComponent(path)}`,
      )
      return {
        revision: deck.revision,
        slideCount: parseSlidevDocument(file.content).length,
        legacy: true,
      }
    }
    return this.runtime.request<Record<string, unknown>>(
      `/api/v1/decks/${deck.id}/render-binding`,
    )
  }
  async preview(path: string, pages?: number[], pdf = false) {
    const deck = await this.deck(path)
    const job = await this.runtime.request<CaptureJob>(
      `/api/v1/decks/${deck.id}/renders`,
      {
        provider: this.provider,
        pdf,
        deadline: this.runtime.deadline,
        ...(pages ? { pages } : {}),
      },
    )
    return this.waitCapture(job.id)
  }
  async waitCapture(id: string) {
    await this.runtime.trackCapture(id)
    let previous = ''
    while (true) {
      const job = await this.runtime.request<CaptureJob>(
        `/api/v1/render/jobs/${id}`,
      )
      const stage = `${job.kind}: ${job.status}, ${job.completedPages}/${job.pages.length} pages (attempt ${job.attempt})`
      if (stage !== previous) {
        this.runtime.options.progress?.(stage)
        previous = stage
      }
      if (job.status === 'completed') return job
      if (['failed', 'cancelled'].includes(job.status)) {
        const error = new RenderRuntimeError(
          job.error?.code ?? 'CAPTURE_FAILED',
          job.error?.message ?? 'Capture cancelled',
          'capture',
          job.error?.retryable ?? false,
        )
        error.jobId = job.id
        throw error
      }
      await this.runtime.delay()
    }
  }
  async inspect(path: string, kind: 'quality' | 'overflow', slide = 1) {
    const deck = await this.deck(path)
    const job = await this.runtime.request<{ id: string }>(
      `/api/v1/decks/${deck.id}/inspections/${kind}`,
      {
        slide,
        captureProvider: this.provider,
        deadline: this.runtime.deadline,
      },
    )
    if (this.runtime.legacy) {
      while (true) {
        const current = await this.runtime.request<{
          status: string
          result: Record<string, unknown>
          error?: string
        }>(`/api/v1/inspections/${job.id}`)
        if (current.status === 'completed') return current.result
        if (current.status === 'failed')
          throw new RenderRuntimeError(
            'INSPECTION_FAILED',
            current.error ?? 'Legacy inspection failed',
            'inspection',
          )
        await this.runtime.delay()
      }
    }
    const capture = await this.runtime.request<{ job: CaptureJob }>(
      `/api/v1/render/parents/${job.id}`,
    )
    await this.waitCapture(capture.job.id)
    const completed = await this.runtime.request<{
      status: string
      result: Record<string, unknown>
      error?: string
    }>(`/api/v1/inspections/${job.id}`)
    if (completed.status !== 'completed')
      throw new RenderRuntimeError(
        'INSPECTION_FAILED',
        completed.error ?? 'Inspection failed',
        'inspection',
      )
    await this.runtime.finishCapture(capture.job.id)
    return completed.result
  }
  async export(
    path: string,
    outputName: string,
    extra: Record<string, unknown> = {},
  ) {
    const deck = await this.deck(path)
    const job = await this.runtime.request<{ id: string }>(
      `/api/v1/decks/${deck.id}/exports`,
      {
        ...extra,
        format: 'editable-pptx',
        outputName,
        captureProvider: this.runtime.legacy ? 'legacy-web' : this.provider,
        deadline: this.runtime.deadline,
      },
    )
    this.runtime.trackExport(job.id)
    if (this.runtime.legacy)
      return { ...(await this.waitExport(job.id)), captureId: undefined }
    const capture = await this.runtime.request<{ job: CaptureJob }>(
      `/api/v1/render/parents/${job.id}`,
    )
    await this.waitCapture(capture.job.id)
    const completed = await this.waitExport(job.id)
    return { ...completed, captureId: capture.job.id }
  }
  async waitExport(
    id: string,
  ): Promise<
    Record<string, unknown> & { id: string; status: string; outputName: string }
  > {
    let previous = ''
    while (true) {
      const job = await this.runtime.request<
        Record<string, unknown> & {
          id: string
          status: string
          outputName: string
          error?: { code?: string; message: string }
        }
      >(`/api/v1/exports/${id}`)
      const stage = `PPTX: ${typeof job.phase === 'string' ? job.phase : job.status}${typeof job.progress === 'number' ? ` (${job.progress}%)` : ''}`
      if (stage !== previous) {
        this.runtime.options.progress?.(stage)
        previous = stage
      }
      if (!['queued', 'running'].includes(job.status)) {
        this.runtime.finishExport(id)
        if (!['completed', 'review-required'].includes(job.status)) {
          const error = new RenderRuntimeError(
            job.error?.code ?? 'EXPORT_FAILED',
            job.error?.message ?? `Export ${job.status}`,
            'export',
          )
          error.jobId = id
          throw error
        }
        return job
      }
      await this.runtime.delay()
    }
  }
}
