import { spawn } from 'node:child_process'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'

import {
  RuntimeCoordinator,
  RenderClient,
  RenderRuntimeError,
  deliverFiles,
  atomicJson,
  readRuntimeMetadata,
} from '@fastppt/render-runtime'
import {
  imageOverview,
  imageDiff,
  artifact,
  fileHash,
  probeBrowser,
  installBrowser,
  checkWritableCache,
  probeApplication,
  compareWordGeometry,
  fontComparison,
} from '@fastppt/render-worker'
import type { WordBox } from '@fastppt/render-worker'
import type { CaptureJob, RenderResult } from '@fastppt/protocol'

import { parseSlides } from './core-arguments.js'
import type { CoreArguments } from './core-arguments.js'
import type { CliRuntimePaths } from './paths.js'

export const RENDER_COMMANDS = new Set([
  'preview render',
  'deck export',
  'deck quality',
  'deck overflow',
  'deck export-status',
  'deck export-review',
  'deck generate',
  'session status',
  'session wait',
  'render install',
  'render status',
])
export const NEW_RENDER_COMMANDS = new Set([
  'preview render',
  'render install',
  'render status',
  'session wait',
  'deck export-status',
  'deck export-review',
])
function outputPath(input: CoreArguments, value: string) {
  const target = resolve(input.cwd, value),
    internal = relative(join(input.workspaceRoot, '.fastppt'), target)
  if (
    internal === '' ||
    (!internal.startsWith(`..${sep}`) &&
      internal !== '..' &&
      !isAbsolute(internal))
  )
    throw new RenderRuntimeError(
      'INVALID_OUTPUT',
      'User output must be outside the internal .fastppt directory',
      'delivery',
    )
  return target
}

function textParameter(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  throw new RenderRuntimeError(
    'INVALID_ARGUMENT',
    'Expected a string parameter',
    'input',
  )
}
export function coordinatorPaths(paths: CliRuntimePaths) {
  return {
    ...paths,
    gatewayEntry:
      paths.gatewayEntry ??
      join(paths.packageRoot, 'runtime/runtime-gateway.js'),
    workerEntry:
      paths.workerEntry ?? join(paths.packageRoot, 'runtime/render-worker.js'),
    controlPath:
      paths.controlPath ?? join(paths.packageRoot, 'runtime/render-control.js'),
  }
}
export async function renderDoctor(
  paths: CliRuntimePaths,
  root: string,
  explicit?: string,
) {
  const engine = await probeBrowser(explicit)
  const checks = [
    {
      name: 'browser',
      status: engine.available ? 'ok' : 'error',
      message: engine.message,
    },
  ]
  try {
    await checkWritableCache(join(root, '.fastppt/runtime'))
    checks.push({
      name: 'cache',
      status: 'ok',
      message: 'Runtime cache is writable',
    })
  } catch (cause) {
    checks.push({ name: 'cache', status: 'error', message: String(cause) })
  }
  const runtime = await readRuntimeMetadata(root)
  try {
    const directory = join(paths.packageRoot, 'node_modules/@fastppt/fonts')
    await access(join(directory, 'src/registry.mjs'))
    const files = (await readdir(join(directory, 'assets/fonts'))).filter(
      (file) => /\.(ttf|otf|woff2?)$/i.test(file),
    )
    if (!files.length) throw new Error('Bundled font assets are empty')
    checks.push({
      name: 'fonts',
      status: 'ok',
      message: `${files.length} bundled font files available`,
    })
  } catch (cause) {
    checks.push({ name: 'fonts', status: 'error', message: String(cause) })
  }
  for (const [name, path] of Object.entries(coordinatorPaths(paths)).filter(
    ([name]) =>
      [
        'gatewayEntry',
        'workerEntry',
        'controlPath',
        'slidevRunnerPath',
      ].includes(name),
  )) {
    try {
      await access(path)
      checks.push({ name, status: 'ok', message: path })
    } catch {
      checks.push({
        name,
        status: 'error',
        message: `Missing runtime asset: ${path}`,
      })
    }
  }
  const application = await probeApplication()
  let workers: unknown = []
  if (runtime)
    try {
      const response = await fetch(
        `${runtime.url}/api/v1/runtime/capabilities`,
        { signal: AbortSignal.timeout(2000) },
      )
      const value = (await response.json()) as {
        instanceId?: string
        workers?: unknown
      }
      if (value.instanceId === runtime.instanceId) workers = value.workers ?? []
    } catch {
      /* A render doctor does not require a running Gateway. */
    }
  return {
    ok: checks.every((check) => check.status === 'ok'),
    checks,
    engine,
    application,
    workers,
    runtime: runtime
      ? { url: runtime.url, pid: runtime.pid, instanceId: runtime.instanceId }
      : null,
    runtimeAssets: coordinatorPaths(paths),
  }
}
export function selectedPages(
  parameters: Record<string, unknown>,
  count: number,
  defaultAll = false,
) {
  const pages =
    parameters.all ||
    (defaultAll &&
      parameters.slide === undefined &&
      parameters.slides === undefined)
      ? Array.from({ length: count }, (_, index) => index + 1)
      : parameters.slides
        ? parseSlides(textParameter(parameters.slides))
        : [Number(parameters.slide ?? 1)]
  if (
    pages.some(
      (page) => page < 1 || page > count || !Number.isSafeInteger(page),
    )
  )
    throw new RenderRuntimeError(
      'INVALID_PAGE_RANGE',
      `Requested page exceeds deck size (${count})`,
      'input',
    )
  return pages
}
function result(
  command: string,
  started: number,
  patch: Partial<RenderResult> = {},
): RenderResult {
  return {
    schemaVersion: 1,
    command,
    status: 'completed',
    artifacts: [],
    warnings: [],
    verification: {
      structure: 'unverified',
      visual: 'unverified',
      applicationEditing: 'unverified',
    },
    timings: { totalMs: Date.now() - started },
    ...patch,
  }
}
async function deliverPreview(
  runtime: RuntimeCoordinator,
  job: CaptureJob,
  output: string,
  overwrite: boolean,
) {
  const directory = join(
    runtime.options.root,
    '.fastppt/renders',
    `${job.id}-delivery`,
  )
  await mkdir(directory, { recursive: true })
  const manifest = job.result!.manifest as {
    artifacts: { file: string; sha256: string; slide: number; kind: string }[]
    [key: string]: unknown
  }
  for (const entry of manifest.artifacts) {
    if (!/^(?:slide-\d{3,4}\.png|source\.pdf)$/.test(entry.file))
      throw new Error('Invalid render artifact name')
    const data = await runtime.bytes(
      `/api/v1/render/jobs/${job.id}/artifacts/${entry.file}`,
    )
    if (fileHash(data) !== entry.sha256)
      throw new RenderRuntimeError(
        'ARTIFACT_DIGEST_MISMATCH',
        'Render artifact digest mismatch',
        'download',
      )
    await writeFile(join(directory, entry.file), data)
  }
  await imageOverview(
    directory,
    manifest.artifacts
      .filter((entry) => entry.kind === 'slidev-png')
      .map((entry) => ({ slide: entry.slide, file: entry.file })),
  )
  const artifacts = []
  for (const file of (await readdir(directory)).sort()) {
    const original = manifest.artifacts.find((entry) => entry.file === file)
    artifacts.push(
      await artifact(
        directory,
        file,
        file === 'overview.png'
          ? 'slidev-contact-sheet'
          : file.startsWith('thumb-')
            ? 'slidev-thumbnail'
            : (original?.kind ?? 'slidev-png'),
        original?.slide,
      ),
    )
  }
  const published = artifacts.map((entry) => ({
    ...entry,
    path: join(output, basename(entry.path)),
  }))
  await atomicJson(join(directory, 'manifest.json'), {
    ...manifest,
    artifacts: published,
    stale: false,
  })
  await deliverFiles(
    [
      ...artifacts.map((entry) => ({
        source: entry.path,
        target: join(output, basename(entry.path)),
        sha256: entry.sha256,
      })),
      {
        source: join(directory, 'manifest.json'),
        target: join(output, 'manifest.json'),
      },
    ],
    overwrite,
    () => runtime.check(),
  )
  return [
    ...published,
    { ...(await artifact(output, 'manifest.json', 'render-manifest')) },
  ]
}

export async function runRenderCommand(
  input: CoreArguments,
  paths: CliRuntimePaths,
  parameters: Record<string, unknown>,
): Promise<unknown> {
  const started = input.startedAt ?? Date.now(),
    command = input.command,
    root = await import('node:fs/promises').then((fs) =>
      fs.realpath(input.workspaceRoot),
    )
  const controller = new AbortController()
  const interrupted = () =>
    controller.abort(
      new RenderRuntimeError('CANCELLED', 'Command interrupted', 'cancel'),
    )
  process.once('SIGINT', interrupted)
  process.once('SIGTERM', interrupted)
  const progress = (stage: string) => {
    if (process.stderr.isTTY && !input.json) process.stderr.write(`${stage}\n`)
  }
  const browser =
    typeof parameters.browserPath === 'string'
      ? resolve(input.cwd, parameters.browserPath)
      : undefined
  let runtime: RuntimeCoordinator | undefined
  let activeJobId: string | undefined
  const retained: string[] = []
  try {
    if (command === 'render install') {
      const installed = await (browser
        ? probeBrowser(
            browser,
            Math.max(1, input.timeoutMs - (Date.now() - started)),
          )
        : installBrowser(
            AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(
                Math.max(1, input.timeoutMs - (Date.now() - started)),
              ),
            ]),
          ))
      return result(command, started, {
        status: installed.available ? 'completed' : 'failed',
        data: installed,
        warnings: [installed.message],
      })
    }
    if (command === 'render status') {
      const doctor = await renderDoctor(paths, root, browser)
      return result(command, started, {
        status: doctor.ok ? 'completed' : 'failed',
        data: doctor,
        warnings: doctor.checks
          .filter((check) => check.status === 'error')
          .map((check) => check.message),
      })
    }
    if (command === 'preview render' && parameters.watch && parameters.filePath)
      throw new RenderRuntimeError(
        'INVALID_ARGUMENT',
        '--watch requires a Slidev source path',
        'input',
      )
    if (
      command === 'preview render' &&
      parameters.engine &&
      !parameters.filePath
    )
      throw new RenderRuntimeError(
        'INVALID_ARGUMENT',
        '--engine libreoffice requires --file <pptx>',
        'input',
      )
    if (parameters.filePath && command === 'preview render')
      return await runApplicationPreview(
        input,
        parameters,
        started,
        controller.signal,
      )
    if (
      command === 'deck generate' &&
      (!['codex', 'claude'].includes(
        textParameter(parameters.harness, 'codex'),
      ) ||
        typeof parameters.prompt !== 'string' ||
        !parameters.prompt.trim() ||
        !parameters.profile ||
        typeof parameters.profile !== 'object')
    )
      throw new RenderRuntimeError(
        'INVALID_ARGUMENT',
        'deck generate requires prompt, profile and harness (codex or claude). Supply a SessionDeckProfile via --input-file.',
        'input',
      )
    const requiresBrowser =
      ![
        'deck export-status',
        'deck export-review',
        'deck generate',
        'session status',
        'session wait',
      ].includes(command) && parameters.capture !== 'web'
    if (requiresBrowser) {
      progress('Checking render engine')
      const probe = await probeBrowser(
        browser,
        Math.max(1, input.timeoutMs - (Date.now() - started)),
      )
      if (!probe.available)
        throw new RenderRuntimeError(
          'BROWSER_UNAVAILABLE',
          probe.message,
          'engine',
        )
    }
    runtime = new RuntimeCoordinator({
      root,
      paths: coordinatorPaths(paths),
      mode: parameters.runtime === 'existing' ? 'existing' : 'auto',
      capture: requiresBrowser ? 'headless' : 'web',
      timeoutMs: Math.max(1, input.timeoutMs - (Date.now() - started)),
      signal: controller.signal,
      persistent: parameters.watch === true,
      progress,
      ...(browser ? { browserPath: browser } : {}),
    })
    await runtime.prepare()
    const client = new RenderClient(
      runtime,
      parameters.capture === 'web' ? 'web' : 'headless',
    )
    const path = textParameter(parameters.path ?? 'slides.md')
    if (command === 'deck generate') {
      const harness = textParameter(parameters.harness, 'codex')
      const session = await runtime.request<{ sessionId: string }>(
        '/api/v1/sessions',
        {
          harness,
          cwd: root,
          profile: parameters.profile,
          ...(parameters.title ? { title: parameters.title } : {}),
        },
      )
      if (!session.sessionId)
        throw new RenderRuntimeError(
          'GENERATION_DISPATCH_FAILED',
          'Gateway did not return a session id',
          'generation',
        )
      try {
        const run = await runtime.request(
          `/api/v1/sessions/${harness}/${encodeURIComponent(session.sessionId)}/messages`,
          { content: parameters.prompt },
        )
        return { harness, sessionId: session.sessionId, run, status: 'started' }
      } catch (cause) {
        throw new RenderRuntimeError(
          'GENERATION_DISPATCH_FAILED',
          `Session ${session.sessionId} was created but generation dispatch failed: ${String(cause)}`,
          'generation',
        )
      }
    }
    if (command === 'session status') {
      const harness = textParameter(parameters.harness, 'codex'),
        sessionId = textParameter(parameters.sessionId)
      if (!sessionId || !['codex', 'claude'].includes(harness))
        throw new RenderRuntimeError(
          'INVALID_ARGUMENT',
          'session status requires --session and --harness codex|claude',
          'input',
        )
      const endpoint = `/api/v1/sessions/${harness}/${encodeURIComponent(sessionId)}`
      const [session, run] = await Promise.all([
        runtime.request(endpoint),
        runtime.request(`${endpoint}/runs/latest`),
      ])
      return { session, run }
    }
    if (command === 'session wait') {
      const sessionId = textParameter(parameters.sessionId ?? ''),
        harness = textParameter(parameters.harness ?? 'codex')
      if (!sessionId || !['codex', 'claude'].includes(harness))
        throw new RenderRuntimeError(
          'INVALID_ARGUMENT',
          'session wait requires --session and --harness codex|claude',
          'input',
        )
      while (true) {
        const endpoint = `/api/v1/sessions/${harness}/${encodeURIComponent(sessionId)}`
        const [session, run] = await Promise.all([
          runtime.request<{ summary: { status: string } }>(endpoint),
          runtime.request<{ status?: string }>(`${endpoint}/runs/latest`),
        ])
        if (session.summary.status === 'waiting-approval')
          return result(command, started, {
            status: 'needs-input',
            data: { session, run },
          })
        if (run.status && run.status !== 'running')
          return result(command, started, {
            status:
              run.status === 'completed'
                ? 'completed'
                : run.status === 'cancelled'
                  ? 'cancelled'
                  : 'failed',
            data: { session, run },
          })
        if (session.summary.status === 'failed')
          return result(command, started, {
            status: 'failed',
            data: { session, run },
          })
        await runtime.delay(500)
      }
    }
    if (command === 'deck export-status' || command === 'deck export-review') {
      const jobId = textParameter(parameters.jobId ?? '')
      activeJobId = jobId
      if (!jobId)
        throw new RenderRuntimeError(
          'INVALID_ARGUMENT',
          '--job is required',
          'input',
        )
      if (command === 'deck export-review') {
        if (!['approve', 'reject'].includes(textParameter(parameters.decision)))
          throw new RenderRuntimeError(
            'INVALID_ARGUMENT',
            '--decision approve|reject is required',
            'input',
          )
        const job = await runtime.request<{
          status: string
          outputName: string
        }>(`/api/v1/exports/${encodeURIComponent(jobId)}/review`, {
          approved: parameters.decision === 'approve',
        })
        if (job.status === 'completed' && parameters.output) {
          const output = outputPath(input, textParameter(parameters.output))
          const bytes = await runtime.bytes(`/api/v1/exports/${jobId}/download`)
          const temporary = join(
            root,
            '.fastppt/exports/cli',
            jobId,
            job.outputName,
          )
          await mkdir(dirname(temporary), { recursive: true })
          await writeFile(temporary, bytes)
          await deliverFiles(
            [{ source: temporary, target: output, sha256: fileHash(bytes) }],
            parameters.overwrite === true,
            () => runtime!.check(),
          )
          return result(command, started, {
            jobId,
            status: 'completed',
            data: job,
            artifacts: [
              { kind: 'editable-pptx', path: output, sha256: fileHash(bytes) },
            ],
          })
        }
        return result(command, started, {
          jobId,
          status: job.status === 'completed' ? 'completed' : 'failed',
          data: job,
        })
      }
      const job = await runtime.request<{
        status: string
        captureJobId?: string
        outputName: string
      }>(`/api/v1/exports/${encodeURIComponent(jobId)}`)
      const artifacts = []
      if (parameters.preview) {
        const output = outputPath(
          input,
          textParameter(parameters.output ?? `review-${jobId}`),
        )
        if (['slidev', 'both'].includes(textParameter(parameters.preview))) {
          if (!job.captureJobId)
            throw new RenderRuntimeError(
              'REVIEW_ARTIFACTS_UNAVAILABLE',
              'This legacy export has no source screenshots',
              'review',
            )
          const capture = await runtime.request<CaptureJob>(
            `/api/v1/render/jobs/${job.captureJobId}`,
          )
          artifacts.push(
            ...(await deliverPreview(
              runtime,
              capture,
              parameters.preview === 'both' ? join(output, 'slidev') : output,
              parameters.overwrite === true,
            )),
          )
        }
        if (['pptx', 'both'].includes(textParameter(parameters.preview))) {
          const bytes = await runtime.bytes(
            `/api/v1/exports/${jobId}/${job.status === 'review-required' ? 'review-source' : 'download'}`,
          )
          const staging = join(
            root,
            '.fastppt/renders',
            `review-${jobId}`,
            job.outputName,
          )
          await mkdir(dirname(staging), { recursive: true })
          await writeFile(staging, bytes)
          await atomicJson(
            join(dirname(staging), '.fastppt-review-source.json'),
            { exportId: jobId },
          )
          const preview = await runApplicationPreview(
            input,
            {
              ...parameters,
              filePath: staging,
              output:
                parameters.preview === 'both' ? join(output, 'pptx') : output,
            },
            started,
            controller.signal,
          )
          artifacts.push(...preview.artifacts)
          if (parameters.preview === 'both')
            artifacts.push(
              ...(await comparePreviews(
                join(output, 'slidev'),
                join(output, 'pptx'),
                output,
                parameters.overwrite === true,
              )),
            )
        }
      }
      return result(command, started, {
        jobId,
        status:
          job.status === 'review-required'
            ? 'review-required'
            : job.status === 'completed'
              ? 'completed'
              : 'partial',
        data: job,
        artifacts,
      })
    }
    const binding = await client.binding(path)
    const count = Number(binding.slideCount)
    if (command === 'preview render') {
      const output = outputPath(
        input,
        textParameter(parameters.output ?? 'preview'),
      )
      if (parameters.capture === 'web')
        throw new RenderRuntimeError(
          'UNSUPPORTED_CAPTURE',
          'PNG preview requires --capture headless; web remains available for inspections and PPTX capture',
          'input',
        )
      if (parameters.watch)
        return await watchPreview(
          input,
          parameters,
          runtime,
          client,
          path,
          count,
          output,
          started,
        )
      const job = await client.preview(
        path,
        selectedPages(parameters, count, true),
        ['pdf', 'both'].includes(textParameter(parameters.format)),
      )
      activeJobId = job.id
      retained.push(textParameter(job.result?.manifestPath))
      const artifacts = await deliverPreview(
        runtime,
        job,
        output,
        parameters.overwrite === true,
      )
      return result(command, started, {
        jobId: job.id,
        revision: job.binding.revision,
        slideCount: job.slideCount,
        artifacts,
        verification: {
          structure: 'unverified',
          visual: 'source-rendered',
          applicationEditing: 'unverified',
        },
      })
    }
    if (command === 'deck quality' || command === 'deck overflow') {
      const kind = command === 'deck quality' ? 'quality' : 'overflow'
      const pages = selectedPages(parameters, count)
      const reports = []
      for (const slide of pages) {
        progress(`Inspecting ${slide}/${count}`)
        reports.push({ slide, [kind]: await client.inspect(path, kind, slide) })
        const current = await client.binding(path)
        if (
          [
            'revision',
            'dependenciesDigest',
            'themeDigest',
            'masterDigest',
            'themeRuleDigest',
          ].some((key) => current[key] !== binding[key])
        )
          throw new RenderRuntimeError(
            'CAPTURE_STALE',
            'Deck inputs changed during the multi-page inspection',
            'inspection',
            true,
          )
      }
      const data =
        pages.length === 1 && !parameters.all && !parameters.slides
          ? reports[0]![kind]
          : {
              inspectionAvailable: true,
              slideCount: count,
              requestedPages: pages,
              completedPages: pages,
              revision: binding.revision,
              slides: reports,
            }
      const failed = reports.some((report) => {
        const value = report[kind] as {
          overflow?: boolean
          inspectionAvailable?: boolean
          issues?: { severity: string }[]
        }
        return (
          value.overflow ||
          value.inspectionAvailable === false ||
          value.issues?.some((issue) => issue.severity === 'error')
        )
      })
      return parameters.resultVersion
        ? result(command, started, {
            status: failed ? 'failed' : 'completed',
            slideCount: count,
            revision: String(binding.revision),
            data,
          })
        : data
    }
    if (command === 'deck export') {
      const output = parameters.output
        ? outputPath(input, textParameter(parameters.output))
        : undefined
      const outputName = textParameter(
        parameters.outputName ??
          (output ? basename(output) : 'presentation.pptx'),
      )
      if (!outputName.toLowerCase().endsWith('.pptx'))
        throw new RenderRuntimeError(
          'INVALID_ARGUMENT',
          'PPTX output must have a .pptx extension',
          'input',
        )
      const extra: Record<string, unknown> = {}
      for (const key of ['review', 'reviewPolicy', 'profileDigest', 'options'])
        if (parameters[key] !== undefined) extra[key] = parameters[key]
      const job = await client.export(path, outputName, extra)
      activeJobId = job.id
      if (job.status === 'review-required')
        return parameters.resultVersion
          ? result(command, started, {
              status: 'review-required',
              jobId: job.id,
              data: job,
              warnings: [
                `Review required: fastppt deck export-status --job ${job.id}; fastppt deck export-review --job ${job.id} --decision approve|reject`,
              ],
            })
          : {
              ...job,
              reviewCommand: `fastppt deck export-review --job ${job.id} --decision approve|reject`,
            }
      progress('Verifying and saving PPTX')
      const bytes = await runtime.bytes(`/api/v1/exports/${job.id}/download`)
      const internal = join(
        root,
        '.fastppt/exports/cli',
        job.id,
        job.outputName,
      )
      await mkdir(dirname(internal), { recursive: true })
      await writeFile(internal, bytes)
      retained.push(internal)
      const target = output ?? internal
      if (output)
        await deliverFiles(
          [{ source: internal, target, sha256: fileHash(bytes) }],
          parameters.overwrite === true,
          () => runtime!.check(),
        )
      const artifacts = [
        { kind: 'editable-pptx', path: target, sha256: fileHash(bytes) },
      ]
      const warnings: string[] = []
      let status: 'completed' | 'partial' = 'completed'
      if (parameters.preview) {
        const previewRoot = join(
          dirname(target),
          `${basename(target, '.pptx')}.preview`,
        )
        try {
          if (['slidev', 'both'].includes(textParameter(parameters.preview))) {
            const capture = await runtime.request<CaptureJob>(
              `/api/v1/render/jobs/${String(job.captureId)}`,
            )
            artifacts.push(
              ...(await deliverPreview(
                runtime,
                capture,
                parameters.preview === 'both'
                  ? join(previewRoot, 'slidev')
                  : previewRoot,
                parameters.overwrite === true,
              )),
            )
          }
          if (['pptx', 'both'].includes(textParameter(parameters.preview))) {
            const application = await runApplicationPreview(
              input,
              {
                ...parameters,
                filePath: target,
                output:
                  parameters.preview === 'both'
                    ? join(previewRoot, 'pptx')
                    : previewRoot,
              },
              started,
              controller.signal,
            )
            artifacts.push(...application.artifacts)
            if (parameters.preview === 'both')
              artifacts.push(
                ...(await comparePreviews(
                  join(previewRoot, 'slidev'),
                  join(previewRoot, 'pptx'),
                  previewRoot,
                  parameters.overwrite === true,
                )),
              )
          }
        } catch (cause) {
          if (controller.signal.aborted) throw controller.signal.reason
          status = 'partial'
          warnings.push(
            `PPTX saved, additional preview failed: ${String(cause)}`,
          )
        }
      }
      if (parameters.resultVersion)
        return result(command, started, {
          status,
          jobId: job.id,
          revision: String(binding.revision),
          slideCount: count,
          artifacts,
          warnings,
          verification: {
            structure: 'passed',
            visual: artifacts.some(
              (entry) => entry.kind === 'pptx-rendered-png',
            )
              ? 'application-rendered'
              : 'unverified',
            applicationEditing: 'unverified',
          },
        })
      return {
        ...job,
        status,
        path: target,
        artifacts,
        ...(warnings.length ? { previewWarnings: warnings } : {}),
      }
    }
    throw new RenderRuntimeError('UNSUPPORTED_COMMAND', command, 'input')
  } catch (cause) {
    const error = controller.signal.aborted
      ? new RenderRuntimeError('CANCELLED', 'Command interrupted', 'cancel')
      : cause instanceof RenderRuntimeError
        ? cause
        : cause instanceof Error &&
            ['AbortError', 'TimeoutError'].includes(cause.name)
          ? new RenderRuntimeError(
              'TIMEOUT',
              'Command deadline exceeded',
              'runtime',
            )
          : new RenderRuntimeError(
              'RENDER_FAILED',
              cause instanceof Error ? cause.message : String(cause),
              'render',
            )
    if (activeJobId) error.jobId ??= activeJobId
    error.artifacts ??= retained.filter(Boolean)
    throw error
  } finally {
    await runtime?.dispose()
    process.removeListener('SIGINT', interrupted)
    process.removeListener('SIGTERM', interrupted)
  }
}

async function watchPreview(
  input: CoreArguments,
  parameters: Record<string, unknown>,
  runtime: RuntimeCoordinator,
  client: RenderClient,
  path: string,
  count: number,
  output: string,
  started: number,
) {
  let previous = '',
    last: RenderResult | undefined,
    hasOutput = false,
    lastError = ''
  while (!runtime.signal.aborted) {
    runtime.renewDeadline(input.timeoutMs)
    try {
      const binding = await client.binding(path)
      const signature = JSON.stringify(binding)
      if (signature !== previous) {
        await runtime.delay(250)
        const job = await client.preview(
          path,
          selectedPages(parameters, Number(binding.slideCount) || count, true),
          ['pdf', 'both'].includes(textParameter(parameters.format)),
        )
        const latest = await client.binding(path)
        if (
          [
            'revision',
            'dependenciesDigest',
            'themeDigest',
            'masterDigest',
            'themeRuleDigest',
          ].some(
            (key) =>
              latest[key] !== job.binding[key as keyof typeof job.binding],
          )
        )
          continue
        const artifacts = await deliverPreview(
          runtime,
          job,
          output,
          hasOutput || parameters.overwrite === true,
        )
        hasOutput = true
        previous = JSON.stringify(latest)
        await runtime.finishCapture(job.id)
        lastError = ''
        last = result(input.command, started, {
          jobId: job.id,
          revision: job.binding.revision,
          slideCount: job.slideCount,
          artifacts,
        })
        process.stderr.write(
          `Preview updated: ${job.binding.revision} → ${join(output, 'overview.png')}\n`,
        )
      }
    } catch (cause) {
      if (runtime.signal.aborted) break
      if (String(cause) !== lastError) {
        lastError = String(cause)
        if (last) {
          const manifestPath = join(output, 'manifest.json')
          const manifest = JSON.parse(
            await readFile(manifestPath, 'utf8'),
          ) as Record<string, unknown>
          await atomicJson(manifestPath, {
            ...manifest,
            stale: true,
            lastError,
          })
        }
        process.stderr.write(`Preview stale: ${lastError}\n`)
      }
    } finally {
      await runtime.releaseCaptures()
    }
    await runtime.delay(250).catch(() => undefined)
  }
  if (last)
    for (const entry of last.artifacts)
      if (entry.kind === 'render-manifest')
        entry.sha256 = fileHash(await readFile(entry.path))
  return result(input.command, started, {
    ...last,
    status: 'cancelled',
    warnings: lastError ? [`Preview is stale: ${lastError}`] : [],
  })
}

// Application adapters and comparison retain separate evidence from source PNGs.
async function runApplicationPreview(
  input: CoreArguments,
  parameters: Record<string, unknown>,
  started: number,
  signal?: AbortSignal,
): Promise<RenderResult> {
  const { renderApplication } = await import('@fastppt/render-worker')
  const source = resolve(input.cwd, textParameter(parameters.filePath))
  const output = outputPath(
    input,
    textParameter(parameters.output ?? `${basename(source, '.pptx')}.preview`),
  )
  const data = await renderApplication({
    source,
    output,
    cacheRoot: join(input.workspaceRoot, '.fastppt/renders'),
    overwrite: parameters.overwrite === true,
    timeoutMs: Math.max(1, input.timeoutMs - (Date.now() - started)),
    pages: parameters.slides
      ? parseSlides(textParameter(parameters.slides))
      : parameters.slide
        ? [Number(parameters.slide)]
        : undefined,
    ...(signal ? { signal } : {}),
  })
  return result(input.command, started, {
    slideCount: data.slideCount,
    artifacts: data.artifacts,
    verification: {
      structure: 'unverified',
      visual: 'application-rendered',
      applicationEditing: 'unverified',
    },
    warnings: data.warnings,
  })
}
async function comparePreviews(
  source: string,
  application: string,
  output: string,
  overwrite: boolean,
) {
  const left = JSON.parse(
    await readFile(join(source, 'manifest.json'), 'utf8'),
  ) as {
    diagnostics?: {
      pageText?: { slide: number; text: string; words?: WordBox[] }[]
      fonts?: string[]
    }
    revision: string
    artifacts: { kind: string; path: string; sha256: string; slide?: number }[]
  }
  const right = JSON.parse(
    await readFile(join(application, 'manifest.json'), 'utf8'),
  ) as {
    sourcePptxSha256: string
    pdfFonts?: string
    pages?: { slide: number; text: string; words?: WordBox[] }[]
    artifacts: { kind: string; path: string; sha256: string; slide?: number }[]
  }
  const staging = await mkdtemp(join(tmpdir(), 'fastppt-difference-'))
  try {
    const comparisons = []
    const files = []
    for (const page of left.artifacts.filter(
      (entry) => entry.kind === 'slidev-png',
    )) {
      const match = right.artifacts.find(
        (entry) =>
          entry.kind === 'pptx-rendered-png' && entry.slide === page.slide,
      )
      if (!match) {
        comparisons.push({
          slide: page.slide,
          status: 'missing-application-page',
        })
        continue
      }
      if (
        fileHash(await readFile(page.path)) !== page.sha256 ||
        fileHash(await readFile(match.path)) !== match.sha256
      )
        throw new RenderRuntimeError(
          'ARTIFACT_DIGEST_MISMATCH',
          'Preview image changed before comparison',
          'comparison',
        )
      const file = `diff-${String(page.slide).padStart(3, '0')}.png`
      const metrics = await imageDiff(
        page.path,
        match.path,
        join(staging, file),
      )
      files.push(file)
      const sourceText =
        left.diagnostics?.pageText?.find((entry) => entry.slide === page.slide)
          ?.text ?? ''
      const renderedText = (
        right.pages?.find((entry) => entry.slide === page.slide)?.text ?? ''
      )
        .normalize('NFKC')
        .replace(/\s/g, '')
        .toLowerCase()
      const tokens = [
        ...new Set(
          sourceText
            .normalize('NFKC')
            .match(
              /[\p{Script=Han}]{2,}|[A-Za-z][A-Za-z0-9_-]{2,}|\d+(?:\.\d+)?%?/gu,
            ) ?? [],
        ),
      ]
      const missingText = tokens
        .filter((token) => !renderedText.includes(token.toLowerCase()))
        .slice(0, 40)
      const geometry = compareWordGeometry(
        left.diagnostics?.pageText?.find((entry) => entry.slide === page.slide)
          ?.words,
        right.pages?.find((entry) => entry.slide === page.slide)?.words,
      )
      const orderScores = (right.pages ?? [])
        .map((entry) => ({
          slide: entry.slide,
          score:
            tokens.filter((token) =>
              entry.text
                .normalize('NFKC')
                .replace(/\s/g, '')
                .toLowerCase()
                .includes(token.toLowerCase()),
            ).length / Math.max(1, tokens.length),
        }))
        .sort((a, b) => b.score - a.score)
      const samePage =
        orderScores.find((entry) => entry.slide === page.slide)?.score ?? 0
      const pageOrder =
        orderScores[0] &&
        orderScores[0].slide !== page.slide &&
        orderScores[0].score > samePage + 0.3
          ? 'possible-page-order-mismatch'
          : 'no-mismatch-detected'
      comparisons.push({
        slide: page.slide,
        ...metrics,
        missingText,
        geometry,
        pageOrder,
        flags: [
          ...(missingText.length ? ['possible-missing-content'] : []),
          ...(geometry.shiftedWords.length ? ['possible-position-shift'] : []),
          ...(geometry.outsidePage.length ? ['possible-page-clipping'] : []),
          ...(pageOrder === 'possible-page-order-mismatch' ? [pageOrder] : []),
          ...(metrics.changedPixelRatio > 0.25
            ? ['large-visual-difference-review-position-clipping-and-fonts']
            : []),
        ],
      })
    }
    await atomicJson(join(staging, 'difference.json'), {
      schemaVersion: 1,
      source: 'slidev-vs-libreoffice',
      sourceRevision: left.revision,
      sourcePptxSha256: right.sourcePptxSha256,
      status: 'needs-human',
      comparisons,
      fontEvidence: fontComparison(
        left.diagnostics?.fonts ?? [],
        right.pdfFonts ?? 'unavailable',
      ),
      applicationEditing: 'unverified',
    })
    files.push('difference.json')
    await deliverFiles(
      files.map((file) => ({
        source: join(staging, file),
        target: join(output, file),
      })),
      overwrite,
    )
    return Promise.all(
      files.map((file) =>
        artifact(
          output,
          file,
          file === 'difference.json'
            ? 'render-difference-report'
            : 'render-difference-png',
        ),
      ),
    )
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
export function humanResult(value: unknown): string {
  if (!value || typeof value !== 'object') return String(value)
  const data = value as Record<string, unknown>
  const artifacts = Array.isArray(data.artifacts)
    ? (data.artifacts as { kind: string; path: string }[])
    : []
  return [
    textParameter(
      data.status,
      data.available === false ? 'unavailable' : 'completed',
    ),
    ...artifacts.map((entry) => `${entry.kind}: ${entry.path}`),
    ...(typeof data.path === 'string' ? [data.path] : []),
    ...(Array.isArray(data.warnings) ? data.warnings.map(String) : []),
  ].join('\n')
}
export async function displayResult(value: unknown, mode = 'auto') {
  if (mode === 'none' || !process.stdout.isTTY || process.env.CI) return
  const supported = process.env.KITTY_WINDOW_ID
    ? 'kitty'
    : ['iTerm.app', 'WezTerm'].includes(process.env.TERM_PROGRAM ?? '')
      ? 'iterm'
      : undefined
  if (!supported) return
  const artifacts =
    (value as { artifacts?: { kind: string; path: string }[] })?.artifacts ?? []
  const image = artifacts.find((entry) => entry.kind.includes('contact-sheet'))
  if (!image) return
  try {
    const bytes = await readFile(image.path)
    if (bytes.length > 8 * 1024 * 1024) return
    const data = bytes.toString('base64')
    if (supported === 'iterm')
      process.stdout.write(`\x1b]1337;File=inline=1:${data}\x07\n`)
    else
      for (let offset = 0; offset < data.length; offset += 4096) {
        const more = offset + 4096 < data.length ? 1 : 0
        process.stdout.write(
          `\x1b_G${offset === 0 ? 'f=100,a=T,' : ''}m=${more};${data.slice(offset, offset + 4096)}\x1b\\`,
        )
      }
    process.stdout.write('\n')
  } catch {
    /* File delivery is independent of optional terminal display. */
  }
}
export function openArtifact(path: string) {
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'explorer.exe'
        : 'xdg-open'
  const child = spawn(command, [path], { stdio: 'ignore', detached: true })
  child.on('error', () => undefined)
  child.unref()
}
