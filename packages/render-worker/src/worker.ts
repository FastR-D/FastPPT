import type {} from './control-types.js'
import { chromium } from 'playwright'
import type { BrowserContext, Frame } from 'playwright'
import { CaptureJobSchema } from '@fastppt/protocol'
import type { CaptureJob, CaptureResult } from '@fastppt/protocol'
import { browserPath } from './engine.js'
import sharp from 'sharp'

export async function runWorker(options: {
  url: string
  secret: string
  instanceId: string
  browserPath?: string
  signal: AbortSignal
}) {
  let credential = options.secret
  let currentDeadline = Date.now() + 15000
  const request = async (path: string, body?: unknown, method = 'POST') => {
    const response = await fetch(new URL(path, options.url), {
      method,
      headers: {
        authorization: `Bearer ${credential}`,
        'x-fastppt-runtime-instance': options.instanceId,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([
        options.signal,
        AbortSignal.timeout(
          Math.max(1, Math.min(900000, currentDeadline - Date.now())),
        ),
      ]),
    })
    if (!response.ok)
      throw new Error(`${response.status} ${await response.text()}`)
    return (await response.json()) as Record<string, unknown>
  }
  const browser = await chromium.launch({
    executablePath: browserPath(options.browserPath),
    headless: true,
    chromiumSandbox: true,
    timeout: 15000,
  })
  const registration = await request('/api/v1/render/workers', {
    provider: 'headless',
    versions: [1, 2],
    pid: process.pid,
  }).catch(async (cause) => {
    await browser.close()
    throw cause
  })
  if (registration.existing) {
    await browser.close()
    return
  }
  credential = String(registration.token)
  const workerId = String(registration.id)
  const workerHeartbeat = setInterval(() => {
    void request(`/api/v1/render/workers/${workerId}/heartbeat`, {}).catch(error => {process.stderr.write(`Render heartbeat failed: ${String(error).slice(0,1000)}\n`);return browser.close()})
  }, 3000)
  workerHeartbeat.unref()
  let context: BrowserContext | undefined
  let idleSince = Date.now()
  try {
    while (!options.signal.aborted && browser.isConnected()) {
      currentDeadline = Date.now() + 15000
      const capabilities = await request(
        '/api/v1/runtime/capabilities',
        undefined,
        'GET',
      )
      if (capabilities.instanceId !== options.instanceId)
        throw new Error('Gateway instance changed')
      if (
        Number(capabilities.leases) > 0 ||
        Number(capabilities.activeTasks) > 0
      )
        idleSince = Date.now()
      else if (Date.now() - idleSince > 5000) break
      const response = await request('/api/v1/render/claim', { workerId })
      if (!response.job) {
        await new Promise((resolve) => setTimeout(resolve, 150))
        continue
      }
      const job = CaptureJobSchema.parse(response.job)
      const started = Date.now()
      currentDeadline = job.deadline
      const lease = {
        workerId,
        leaseToken: job.leaseToken!,
        attempt: job.attempt,
      }
      let leaseFailure = false
      const heartbeat = setInterval(() => {
        void request(`/api/v1/render/jobs/${job.id}/heartbeat`, lease)
          .then((value) => {
            if (value.status === 'cancelled' || value.status === 'failed') {
              leaseFailure = true
              void context?.close()
            }
          })
          .catch((error) => {
            process.stderr.write(`Capture lease failed: ${String(error).slice(0,1000)}\n`)
            leaseFailure = true
            void context?.close()
          })
      }, 3000)
      try {
        await request(`/api/v1/render/jobs/${job.id}/heartbeat`, lease)
        context = await browser.newContext({
          viewport: job.viewport,
          deviceScaleFactor: job.dpr,
          locale: 'en-US',
          colorScheme: 'light',
          reducedMotion: 'reduce',
        })
        const page = await context.newPage()
        page.on('pageerror', (error) => {
          process.stderr.write(
            `Capture ${job.id}: ${error.message.slice(0, 2000)}\n`,
          )
          void context?.close()
        })
        page.setDefaultTimeout(
          Math.max(1, Math.min(90_000, job.deadline - Date.now())),
        )
        const missingResources: string[] = []
        page.on('requestfailed', (request) => {
          if (request.failure()?.errorText.includes('ERR_ABORTED')) return
          if (
            ['image', 'font', 'script', 'stylesheet', 'fetch', 'xhr'].includes(
              request.resourceType(),
            ) &&
            missingResources.length < 200
          )
            missingResources.push(
              `${request.url()}: ${request.failure()?.errorText ?? 'failed'}`,
            )
        })
        page.on('response', (response) => {
          if (
            response.status() >= 400 &&
            ['image', 'font', 'script', 'stylesheet', 'fetch', 'xhr'].includes(
              response.request().resourceType(),
            ) &&
            missingResources.length < 200
          ) {
            missingResources.push(`${response.url()}: ${response.status()}`)
            process.stderr.write(`Capture resource unavailable: ${response.status()} ${response.url()}\n`)
            void context?.close()
          }
        })
        await page.goto(
          new URL('/api/v1/render/control', options.url).toString(),
        )
        await page.waitForFunction(
          () => typeof window.fastpptRender === 'function',
        )
        const result = (await page.evaluate(
          async (input) => await window.fastpptRender(input),
          job,
        )) as CaptureResult
        const bridgeCompleted = Date.now()
        const frame = page
          .frames()
          .find((frame) => frame.url().includes('/overview'))
        if (!frame) throw new Error('Capture iframe did not load')
        await stableFrame(frame, job)
        const stableCompleted = Date.now()
        const fonts = await frame.evaluate(() =>
          [
            ...new Set(
              [...document.querySelectorAll<HTMLElement>('.slidev-page *')].map(
                (node) => getComputedStyle(node).fontFamily,
              ),
            ),
          ].slice(0, 200),
        )
        if (missingResources.length)
          throw new Error(
            `Required resources failed: ${missingResources.slice(0, 12).join('; ')}`,
          )
        result.images = []
        if (['preview', 'export'].includes(job.kind)) {
          const pages = frame.locator('.slidev-page.disable-view-transition')
          if ((await pages.count()) !== job.slideCount)
            throw new Error(
              'Rendered page count differs from the captured revision',
            )
          for (const slide of job.pages) {
            if (Date.now() > job.deadline || leaseFailure)
              throw new Error('Capture deadline or lease expired')
            const root = pages.nth(slide - 1)
            await root.evaluate((element) => {
              const node = element as HTMLElement
              let background = getComputedStyle(node).backgroundColor
              let backing = node.parentElement
              while (
                (background === 'transparent' ||
                  background === 'rgba(0, 0, 0, 0)') &&
                backing
              ) {
                background = getComputedStyle(backing).backgroundColor
                backing = backing.parentElement
              }
              node.dataset.fastpptOriginalStyle =
                node.getAttribute('style') ?? ''
              let ancestor = node.parentElement
              let child: HTMLElement = node
              while (ancestor) {
                for (const sibling of ancestor.children) {
                  if (sibling === child || !(sibling instanceof HTMLElement))
                    continue
                  sibling.dataset.fastpptOriginalStyle =
                    sibling.getAttribute('style') ?? ''
                  sibling.style.setProperty('display', 'none', 'important')
                }
                ancestor.dataset.fastpptOriginalStyle =
                  ancestor.getAttribute('style') ?? ''
                ancestor.style.transform = 'none'
                ancestor.style.scale = '1'
                ancestor.style.overflow = 'visible'
                ancestor.style.filter = 'none'
                ancestor.style.perspective = 'none'
                ancestor.style.contain = 'none'
                child = ancestor
                ancestor = ancestor.parentElement
              }
              const width = node.offsetWidth,
                height = node.offsetHeight
              Object.assign(node.style, {
                position: 'fixed',
                left: '0',
                top: '0',
                margin: '0',
                transform: 'none',
                scale: '1',
                backgroundColor:
                  background === 'transparent' ||
                  background === 'rgba(0, 0, 0, 0)'
                    ? 'white'
                    : background,
                width: `${width}px`,
                height: `${height}px`,
                zIndex: '2147483647',
              })
            })
            const png = await root.screenshot({
              type: 'png',
              animations: 'disabled',
            })
            await frame.evaluate(() => {
              for (const element of document.querySelectorAll<HTMLElement>(
                '[data-fastppt-original-style]',
              )) {
                element.setAttribute(
                  'style',
                  element.dataset.fastpptOriginalStyle!,
                )
                delete element.dataset.fastpptOriginalStyle
              }
            })
            result.images.push({ slide, png: png.toString('base64') })
            await request(`/api/v1/render/jobs/${job.id}/heartbeat`, {
              ...lease,
              completedPages: result.images.length,
            })
          }
        }
        const pageText = await frame.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '.slidev-page.disable-view-transition',
            ),
          ].map((page, index) => {
            const canvas = page.getBoundingClientRect(),
              words: {
                text: string
                x: number
                y: number
                width: number
                height: number
              }[] = []
            const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
            while (walker.nextNode() && words.length < 2000) {
              const node = walker.currentNode
              if (
                !node.parentElement ||
                getComputedStyle(node.parentElement).visibility === 'hidden'
              )
                continue
              for (const match of (node.textContent ?? '').matchAll(/\S+/gu)) {
                const range = document.createRange()
                range.setStart(node, match.index)
                range.setEnd(node, match.index + match[0].length)
                const box = range.getBoundingClientRect()
                if (box.width > 0 && box.height > 0)
                  words.push({
                    text: match[0],
                    x: (box.x - canvas.x) / canvas.width,
                    y: (box.y - canvas.y) / canvas.height,
                    width: box.width / canvas.width,
                    height: box.height / canvas.height,
                  })
                if (words.length >= 2000) break
              }
            }
            return {
              slide: index + 1,
              text: (page.innerText ?? page.textContent ?? '').slice(0, 50000),
              words,
            }
          }),
        )
        result.diagnostics = {
          missingResources,
          fonts,
          pageText,
          browserVersion: browser.version(),
          locale: 'en-US',
          timings: {
            bridgeMs: bridgeCompleted - started,
            stabilityMs: stableCompleted - bridgeCompleted,
            captureMs: Date.now() - stableCompleted,
            totalMs: Date.now() - started,
          },
        }
        if (job.pdf && result.images.length) {
          const metadata = await sharp(
            Buffer.from(result.images[0]!.png, 'base64'),
          ).metadata()
          const pdfPage = await context.newPage()
          await pdfPage.setContent(
            `<style>@page{size:${metadata.width}px ${metadata.height}px;margin:0}body{margin:0}img{display:block;width:100%;page-break-after:always}img:last-child{page-break-after:auto}</style>${result.images.map((image) => `<img src="data:image/png;base64,${image.png}">`).join('')}`,
          )
          result.pdf = (
            await pdfPage.pdf({
              preferCSSPageSize: true,
              printBackground: true,
            })
          ).toString('base64')
          await pdfPage.close()
        }
        await request(`/api/v1/render/jobs/${job.id}/complete`, {
          ...lease,
          result,
        })
      } catch (cause) {
        process.stderr.write(
          `Capture ${job.id} failed: ${String(cause).slice(0, 4000)}\n`,
        )
        await request(`/api/v1/render/jobs/${job.id}/fail`, {
          ...lease,
          code: Date.now() > job.deadline ? 'TIMEOUT' : 'CAPTURE_FAILED',
          message: (cause instanceof Error
            ? cause.message
            : String(cause)
          ).slice(0, 8000),
        }).catch(() => undefined)
      } finally {
        clearInterval(heartbeat)
        await context?.close().catch(() => undefined)
        context = undefined
      }
    }
  } finally {
    clearInterval(workerHeartbeat)
    await context?.close().catch(() => undefined)
    await browser.close()
    await fetch(new URL(`/api/v1/render/workers/${workerId}`, options.url), {
      method: 'DELETE',
      headers: { authorization: `Bearer ${credential}` },
      signal: AbortSignal.timeout(3000),
    }).catch(() => undefined)
  }
}

async function stableFrame(frame: Frame, job: CaptureJob) {
  await frame.waitForFunction(
    (count) => {
      if (document.querySelector('vite-error-overlay'))
        throw new Error('Slidev compilation failed; inspect the Gateway log')
      const pages = [
        ...document.querySelectorAll<HTMLElement>(
          '.slidev-page.disable-view-transition',
        ),
      ]
      return (
        pages.length === count &&
        pages.every((page) => {
          const box = page.getBoundingClientRect()
          return box.width > 0 && box.height > 0
        })
      )
    },
    job.slideCount,
    { timeout: Math.max(1, Math.min(90000, job.deadline - Date.now())) },
  )
  await frame.evaluate(async (deadline) => {
    await document.fonts.ready
    await Promise.all(
      [...document.images].map(async (image) => {
        if (!image.complete) await image.decode()
        if (!image.naturalWidth)
          throw new Error(`Image failed to decode: ${image.currentSrc}`)
      }),
    )
    await Promise.all(
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-fastppt-ready="false"]',
        ),
      ].map(async (element) => {
        while (element.dataset.fastpptReady === 'false') {
          if (Date.now() >= deadline)
            throw new Error('Async component readiness timed out')
          await new Promise((resolve) => requestAnimationFrame(resolve))
        }
      }),
    )
    let previous = ''
    let stable = 0
    while (stable < 8) {
      if (Date.now() >= deadline) throw new Error('Layout did not stabilize')
      const next = JSON.stringify(
        [
          ...document.querySelectorAll<HTMLElement>(
            '.slidev-page, .slidev-page *',
          ),
        ].map((element) => {
          const box = element.getBoundingClientRect()
          return [
            box.x,
            box.y,
            box.width,
            box.height,
            element.textContent?.length,
          ]
        }),
      )
      stable = previous === next ? stable + 1 : 0
      previous = next
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }, job.deadline)
}
