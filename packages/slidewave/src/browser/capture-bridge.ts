import {
  isSlidewaveCaptureMessage,
  negotiateSnapshotVersion,
  SLIDEWAVE_CAPTURE_PROTOCOL_VERSION,
} from './protocol.js'
import type { SlidewaveCaptureMessage } from './protocol.js'

export function isCaptureMessageFromFrame(
  event: MessageEvent,
  frame: Window | null | undefined,
  previewUrl: string,
): event is MessageEvent<SlidewaveCaptureMessage> {
  return Boolean(
    frame &&
    event.source === frame &&
    event.origin === new URL(previewUrl).origin &&
    isSlidewaveCaptureMessage(event.data),
  )
}

export function postCaptureRequest(
  frame: Window,
  previewUrl: string,
  message: unknown,
): void {
  if (!isSlidewaveCaptureMessage(message))
    throw new Error('Invalid capture protocol message')
  frame.postMessage(message, new URL(previewUrl).origin)
}

/** Host-independent bridge: retain the real iframe parent, source and origin. */
export class CaptureBridge {
  readonly #frame: HTMLIFrameElement
  readonly #url: string
  readonly #pending = new Map<
    string,
    {
      resolve: (message: SlidewaveCaptureMessage) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
      progress?: (completed: number, total: number) => void
    }
  >()
  #versions: readonly number[] | undefined
  constructor(frame: HTMLIFrameElement, url: string) {
    this.#frame = frame
    this.#url = url
    window.addEventListener('message', this.#receive)
  }
  #receive = (event: MessageEvent) => {
    if (!isCaptureMessageFromFrame(event, this.#frame.contentWindow, this.#url))
      return
    const message = event.data
    if (message.type === 'fastppt.slidewave.capture.ready') {
      this.#versions = message.snapshotVersions ?? [1]
      return
    }
    if (!('requestId' in message)) return
    const pending = this.#pending.get(message.requestId)
    if (!pending) return
    if (message.type === 'fastppt.slidewave.capture.progress') {
      pending.progress?.(message.completed, message.total)
      return
    }
    clearTimeout(pending.timer)
    this.#pending.delete(message.requestId)
    if (message.type === 'fastppt.slidewave.capture.failed')
      pending.reject(new Error(message.error))
    else pending.resolve(message)
  }
  async ready(deadline: number): Promise<void> {
    while (!this.#versions && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25))
    if (!this.#versions) throw new Error('Capture runtime handshake timed out')
  }
  async request(
    kind: 'export' | 'overflow' | 'quality',
    options: {
      slide?: number
      theme?: 'academy' | 'landing' | 'auto'
      versions?: number[]
      deadline: number
      progress?: (completed: number, total: number) => void
    },
  ) {
    await this.ready(options.deadline)
    const version = negotiateSnapshotVersion(
      this.#versions,
      options.versions ?? [1, 2],
    )
    if (version === undefined)
      throw new Error('Capture runtime has no common snapshot version')
    const requestId = crypto.randomUUID()
    return new Promise<SlidewaveCaptureMessage>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.#pending.delete(requestId)
          reject(new Error('Capture request deadline exceeded'))
        },
        Math.max(1, options.deadline - Date.now()),
      )
      this.#pending.set(requestId, {
        resolve,
        reject,
        timer,
        ...(options.progress ? { progress: options.progress } : {}),
      })
      const common = { version: SLIDEWAVE_CAPTURE_PROTOCOL_VERSION, requestId }
      postCaptureRequest(
        this.#frame.contentWindow!,
        this.#url,
        kind === 'export'
          ? {
              ...common,
              type: 'fastppt.slidewave.capture.request',
              theme: options.theme ?? 'auto',
              snapshotVersion: version,
            }
          : {
              ...common,
              type:
                kind === 'quality'
                  ? 'fastppt.slidewave.quality.request'
                  : 'fastppt.slidewave.overflow.request',
              slide: options.slide ?? 1,
            },
      )
    })
  }
  dispose() {
    window.removeEventListener('message', this.#receive)
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Capture bridge disposed'))
    }
    this.#pending.clear()
  }
}
