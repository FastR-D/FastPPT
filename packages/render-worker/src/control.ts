import { CaptureBridge } from '@fastppt/slidewave/browser'
import type { CaptureJob } from '@fastppt/protocol'

declare global {
  interface Window {
    fastpptRender: (job: CaptureJob) => Promise<unknown>
  }
}

let bridge: CaptureBridge | undefined
window.fastpptRender = async (job) => {
  bridge?.dispose()
  const frame = document.querySelector<HTMLIFrameElement>('#capture')!
  const url = new URL(job.previewUrl)
  // The proxy URL is supplied by the same Gateway; never navigate elsewhere.
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:')
    throw new Error('Invalid preview origin')
  const preview = new URL(
    'overview',
    `${url.origin}${url.pathname.replace(/\/?$/, '/')}`,
  )
  preview.searchParams.set('embedded', 'true')
  bridge = new CaptureBridge(frame, preview.toString())
  frame.src = preview.toString()
  await bridge.ready(Math.min(job.deadline, Date.now() + 30_000))
  if (job.kind === 'preview') return { ready: true }
  const response = await bridge.request(job.kind, {
    deadline: job.deadline,
    slide: job.pages[0] ?? 1,
    theme: job.theme,
    versions: job.snapshotVersions,
  })
  if (response.type === 'fastppt.slidewave.capture.completed')
    return { snapshot: response.snapshot }
  if (
    response.type === 'fastppt.slidewave.overflow.completed' ||
    response.type === 'fastppt.slidewave.quality.completed'
  )
    return { inspection: response.result }
  throw new Error(`Unexpected capture response: ${response.type}`)
}
