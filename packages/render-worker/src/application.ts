import { spawn } from 'node:child_process'
import {
  mkdtemp,
  mkdir,
  readFile,
  copyFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import JSZip from 'jszip'
import {
  atomicJson,
  deliverFiles,
  RenderRuntimeError,
} from '@fastppt/render-runtime'
import { artifact, fileHash, imageOverview } from './images.js'
import { parsePdfWordBoxes } from './comparison.js'

export async function runApplicationProcess(
  command: string,
  args: string[],
  signal: AbortSignal,
) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    let stdout = '',
      stderr = '',
      settled = false
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    let escalation: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      if (child.pid && child.exitCode === null) {
        try {
          process.kill(
            process.platform === 'win32' ? child.pid : -child.pid,
            'SIGTERM',
          )
          escalation = setTimeout(() => {
            if (child.pid && child.exitCode === null)
              try {
                if (process.platform === 'win32') {
                  const killer = spawn(
                    'taskkill',
                    ['/PID', String(child.pid), '/T', '/F'],
                    { stdio: 'ignore' },
                  )
                  killer.on('error', () => undefined)
                } else process.kill(-child.pid, 'SIGKILL')
              } catch {
                /* The owned process has exited. */
              }
          }, 2000)
          escalation.unref()
        } catch {
          /* The isolated child may already have exited. */
        }
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 8_000_000) stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 8_000_000) stderr += String(chunk)
    })
    child.once('error', (cause) => {
      if (settled) return
      settled = true
      if (escalation) clearTimeout(escalation)
      signal.removeEventListener('abort', stop)
      reject(cause)
    })
    child.once('close', (code) => {
      if (settled) return
      settled = true
      if (escalation) clearTimeout(escalation)
      signal.removeEventListener('abort', stop)
      if (signal.aborted)
        reject(
          new RenderRuntimeError(
            'TIMEOUT',
            'Application render cancelled or timed out',
            'application',
          ),
        )
      else if (code !== 0)
        reject(new Error(`${command} exited ${code}: ${stderr.slice(-2000)}`))
      else resolve({ stdout, stderr })
    })
    if (signal.aborted) stop()
  })
}
export async function probeApplication(signal = AbortSignal.timeout(10_000)) {
  const commands =
    process.platform === 'darwin'
      ? ['libreoffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice']
      : process.platform === 'win32'
        ? [
            'soffice',
            join(
              process.env.ProgramFiles ?? 'C:\\Program Files',
              'LibreOffice/program/soffice.exe',
            ),
            join(
              process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
              'LibreOffice/program/soffice.exe',
            ),
          ]
        : ['libreoffice', 'soffice']
  const diagnostics: string[] = []
  for (const command of commands)
    try {
      const version = await runApplicationProcess(
        command,
        ['--version'],
        signal,
      )
      await runApplicationProcess('pdftoppm', ['-v'], signal)
      await runApplicationProcess('pdfinfo', ['-v'], signal)
      await runApplicationProcess('pdftotext', ['-v'], signal)
      return {
        available: true,
        command,
        version: (version.stdout || version.stderr).trim(),
      }
    } catch (cause) {
      diagnostics.push(
        `${command}: ${cause instanceof Error ? cause.message : String(cause)}`.slice(
          0,
          2000,
        ),
      )
      /* Try another explicitly supported application executable. */
    }
  return {
    available: false,
    diagnostics,
    message:
      'LibreOffice, pdfinfo and pdftoppm are required for actual PPTX previews; install LibreOffice and Poppler, then retry. No Slidev image was substituted.',
  }
}

export async function renderApplication(input: {
  source: string
  output: string
  overwrite: boolean
  timeoutMs: number
  pages?: number[] | undefined
  signal?: AbortSignal
  format?: string
  cacheRoot?: string
}) {
  const signal = AbortSignal.any([
    AbortSignal.timeout(input.timeoutMs),
    ...(input.signal ? [input.signal] : []),
  ])
  const engine = await probeApplication(signal)
  if (!engine.available || !engine.command)
    throw new RenderRuntimeError(
      'APPLICATION_UNAVAILABLE',
      engine.message ?? 'Application unavailable',
      'application',
    )
  const cache = input.cacheRoot ?? tmpdir()
  await mkdir(cache, { recursive: true })
  const directory = await mkdtemp(join(cache, 'application-'))
  await writeFile(
    join(directory, '.fastppt-capture-owner.json'),
    JSON.stringify({
      pid: process.pid,
      deadline: Date.now() + input.timeoutMs,
    }),
  )
  let completed = false
  const workspace = join(directory, 'work')
  await mkdir(workspace)
  try {
    const source = await readFile(input.source)
    const sourceHash = fileHash(source)
    const zip = await JSZip.loadAsync(source)
    const pptxPages = Object.keys(zip.files).filter((file) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(file),
    ).length
    if (!pptxPages)
      throw new RenderRuntimeError(
        'INVALID_PPTX',
        'Source has no PPTX slides',
        'application',
      )
    await writeFile(join(workspace, 'source.pptx'), source)
    await runApplicationProcess(
      engine.command,
      [
        `-env:UserInstallation=${pathToFileURL(join(directory, 'profile')).href}`,
        '--headless',
        '--norestore',
        '--nodefault',
        '--nofirststartwizard',
        '--convert-to',
        'pdf',
        '--outdir',
        workspace,
        join(workspace, 'source.pptx'),
      ],
      signal,
    )
    const pdf = join(workspace, 'source.pdf')
    const info = await runApplicationProcess('pdfinfo', [pdf], signal)
    const slideCount = Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1])
    if (slideCount !== pptxPages)
      throw new RenderRuntimeError(
        'APPLICATION_PAGE_COUNT_MISMATCH',
        `PPTX has ${pptxPages} slides, application PDF has ${slideCount}`,
        'application',
      )
    const pages =
      input.pages ?? Array.from({ length: slideCount }, (_, index) => index + 1)
    if (
      pages.some((page) => page < 1 || page > slideCount) ||
      new Set(pages).size !== pages.length
    )
      throw new RenderRuntimeError(
        'INVALID_PAGE_RANGE',
        'Requested page is outside the actual PPTX',
        'input',
      )
    const pageEntries = []
    for (const page of pages) {
      const file = `slide-${String(page).padStart(3, '0')}.png`
      await runApplicationProcess(
        'pdftoppm',
        [
          '-f',
          String(page),
          '-l',
          String(page),
          '-singlefile',
          '-png',
          '-scale-to-x',
          '1280',
          '-scale-to-y',
          '-1',
          pdf,
          join(directory, basename(file, '.png')),
        ],
        signal,
      )
      const text = await runApplicationProcess(
        'pdftotext',
        ['-f', String(page), '-l', String(page), '-layout', pdf, '-'],
        signal,
      )
      const geometry = await runApplicationProcess(
        'pdftotext',
        ['-f', String(page), '-l', String(page), '-bbox-layout', pdf, '-'],
        signal,
      )
      pageEntries.push({
        slide: page,
        file,
        text: text.stdout.slice(0, 50000),
        textSha256: fileHash(text.stdout),
        words: parsePdfWordBoxes(geometry.stdout),
      })
    }
    await imageOverview(directory, pageEntries)
    await copyFile(pdf, join(directory, 'presentation.pdf'))
    const fonts = await runApplicationProcess('pdffonts', [pdf], signal).catch(
      () => ({ stdout: 'unavailable', stderr: '' }),
    )
    const fontSet = await runApplicationProcess(
      'fc-list',
      ['--format=%{family}\n'],
      signal,
    ).catch(() => ({ stdout: 'unavailable', stderr: '' }))
    const artifacts = []
    for (const page of pages) {
      artifacts.push(
        await artifact(
          directory,
          `slide-${String(page).padStart(3, '0')}.png`,
          'pptx-rendered-png',
          page,
        ),
      )
      artifacts.push(
        await artifact(
          directory,
          `thumb-${String(page).padStart(3, '0')}.png`,
          'pptx-rendered-thumbnail',
          page,
        ),
      )
    }
    artifacts.push(
      await artifact(directory, 'overview.png', 'pptx-contact-sheet'),
      await artifact(directory, 'presentation.pdf', 'pptx-rendered-pdf'),
    )
    const published = artifacts.map((entry) => ({
      ...entry,
      path: join(input.output, basename(entry.path)),
    }))
    const warnings = [
      'Static LibreOffice rendering verifies this application environment; application editing, animation playback and other applications remain unverified.',
    ]
    await atomicJson(join(directory, 'manifest.json'), {
      schemaVersion: 1,
      source: 'pptx-application',
      sourcePptx: input.source,
      sourcePptxSha256: sourceHash,
      engine: { name: 'LibreOffice', version: engine.version },
      locale: process.env.LC_ALL ?? process.env.LANG ?? 'unknown',
      fontSetSha256:
        fontSet.stdout === 'unavailable'
          ? null
          : fileHash(fontSet.stdout.split('\n').sort().join('\n')),
      pdfFonts: fonts.stdout,
      pages: pageEntries.map(({ slide, text, textSha256, words }) => ({
        slide,
        text,
        textSha256,
        words,
      })),
      slideCount,
      requestedPages: pages,
      artifacts: published,
      warnings,
      verification: {
        structure: 'page-count-checked',
        visual: 'application-rendered',
        applicationEditing: 'unverified',
      },
    })
    if (fileHash(await readFile(input.source)) !== sourceHash)
      throw new RenderRuntimeError(
        'APPLICATION_SOURCE_CHANGED',
        'Source PPTX changed during application rendering',
        'application',
      )
    await deliverFiles(
      [
        ...artifacts.map((entry) => ({
          source: entry.path,
          target: join(input.output, basename(entry.path)),
          sha256: entry.sha256,
        })),
        {
          source: join(directory, 'manifest.json'),
          target: join(input.output, 'manifest.json'),
        },
      ],
      input.overwrite,
      () => {
        if (signal.aborted)
          throw new RenderRuntimeError(
            'TIMEOUT',
            'Application render deadline exceeded',
            'application',
          )
      },
    )
    completed = true
    return {
      slideCount,
      artifacts: [
        ...published,
        await artifact(
          input.output,
          'manifest.json',
          'application-render-manifest',
        ),
      ],
      warnings,
    }
  } catch (cause) {
    throw new RenderRuntimeError(
      cause instanceof RenderRuntimeError
        ? cause.code
        : 'APPLICATION_RENDER_FAILED',
      `${cause instanceof Error ? cause.message : String(cause)}. Diagnostic staging: ${directory}`,
      'application',
    )
  } finally {
    await rm(join(directory, '.fastppt-capture-owner.json'), { force: true })
    if (completed) await rm(directory, { recursive: true, force: true })
    else if (!signal.aborted)
      await rm(join(directory, 'profile'), { recursive: true, force: true })
  }
}
