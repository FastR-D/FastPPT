import { runWorker } from './worker.js'

const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
process.once('SIGTERM', () => controller.abort())
const input = JSON.parse(process.env.FASTPPT_RENDER_WORKER ?? '{}') as {
  url: string
  secret: string
  instanceId: string
  browserPath?: string
}
delete process.env.FASTPPT_RENDER_WORKER
await runWorker({ ...input, signal: controller.signal }).catch((cause) => {
  if (!controller.signal.aborted) {
    process.stderr.write(`${String(cause)}\n`)
    process.exitCode = 1
  }
})
