import type { CaptureJob } from '@fastppt/protocol'

declare global {
  interface Window {
    fastpptRender: (job: CaptureJob) => Promise<unknown>
  }
}
