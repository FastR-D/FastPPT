import { access, mkdir, writeFile, rm } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright'

export function browserPath(explicit?: string) {
  return (
    explicit ?? process.env.FASTPPT_BROWSER_PATH ?? chromium.executablePath()
  )
}
export async function probeBrowser(explicit?: string, timeoutMs = 15000) {
  const path = browserPath(explicit)
  try {
    await access(path)
    const browser = await chromium.launch({
      executablePath: path,
      headless: true,
      chromiumSandbox: true,
      timeout: Math.max(1, Math.min(15000, timeoutMs)),
    })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(Math.max(1, Math.min(15000, timeoutMs)))
      await page.setContent(
        '<!doctype html><p style="font:20px sans-serif">FastPPT 渲染探针</p>',
      )
      const box = await page.locator('p').boundingBox()
      if (!box || box.height < 1) throw new Error('Browser layout probe failed')
      const version = browser.version()
      return {
        available: true,
        path,
        version,
        sandbox: true,
        message: 'Browser launch and layout probe passed',
      }
    } finally {
      await browser.close()
    }
  } catch (cause) {
    return {
      available: false,
      path,
      message: `${cause instanceof Error ? cause.message : String(cause)}. Run fastppt render install; on Linux inspect missing system libraries with the Playwright install-deps instructions (no sudo is run automatically).`,
    }
  }
}
export async function installBrowser(signal?: AbortSignal) {
  // Playwright owns pinned browser revisions and validates its downloaded archive.
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const cli = join(
    dirname(require.resolve('playwright/package.json')),
    'cli.js',
  )
  await new Promise<void>((done, reject) => {
    const child = spawn(process.execPath, [cli, 'install', 'chromium'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    const cancel = () => {
      if (child.pid && child.exitCode === null) {
        try {
          process.kill(
            process.platform === 'win32' ? child.pid : -child.pid,
            'SIGTERM',
          )
        } catch {
          /* Installer already exited. */
        }
      }
    }
    signal?.addEventListener('abort', cancel, { once: true })
    child.stdout.on('data', (chunk: Buffer) => process.stderr.write(chunk))
    child.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk))
    child.on('error', reject)
    child.on('exit', (code) => {
      signal?.removeEventListener('abort', cancel)
      if (signal?.aborted) {
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error('Browser installation cancelled'),
        )
        return
      }
      if (code === 0) done()
      else reject(new Error(`Browser installation failed (${code})`))
    })
    if (signal?.aborted) cancel()
  })
  const status = await probeBrowser()
  if (!status.available) throw new Error(status.message)
  const marker = join(dirname(status.path), '.fastppt-verified.json')
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    createReadStream(status.path)
      .on('data', (chunk: Buffer) => {
        hash.update(chunk)
      })
      .on('end', resolve)
      .on('error', reject)
  })
  const executableSha256 = hash.digest('hex')
  await mkdir(dirname(marker), { recursive: true })
  await writeFile(
    marker,
    JSON.stringify({
      ...status,
      executableSha256,
      verifiedAt: new Date().toISOString(),
    }),
  )
  return { ...status, executableSha256 }
}
export async function checkWritableCache(path: string) {
  await mkdir(path, { recursive: true })
  const probe = join(path, `.probe-${process.pid}`)
  await writeFile(probe, 'probe')
  await rm(probe)
}
