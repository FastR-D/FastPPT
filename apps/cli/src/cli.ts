#!/usr/bin/env bun

import { spawn } from 'node:child_process'
import { access, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { createGateway } from '@fastppt/gateway/app'
import { loadGatewayConfig } from '@fastppt/config'

import { CLI_HELP, parseCliArguments } from './arguments.js'
import { resolveCliRuntimePaths } from './paths.js'
import { installBundledThemes } from './themes.js'
import {
  CORE_HELP,
  isCoreCommand,
  parseCoreArguments,
} from './core-arguments.js'
import { coreResultFailed, runCoreCommand } from './core.js'
import {
  displayResult,
  humanResult,
  openArtifact,
  renderDoctor,
  NEW_RENDER_COMMANDS,
} from './render.js'

interface GatewayRuntime {
  version: number
  url: string
  pid: number
  startedAt: string
  instanceId?: string
}

async function packageVersion(packageRoot: string): Promise<string> {
  const manifest = JSON.parse(
    await readFile(join(packageRoot, 'package.json'), 'utf8'),
  ) as { version?: unknown }
  return typeof manifest.version === 'string' ? manifest.version : 'unknown'
}

async function workspaceDirectory(input: string): Promise<string> {
  const resolved = await realpath(input)
  if (!(await stat(resolved)).isDirectory())
    throw new Error(`Workspace is not a directory: ${resolved}`)
  return resolved
}

function processExists(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return !(
      cause instanceof Error &&
      'code' in cause &&
      cause.code === 'ESRCH'
    )
  }
}

async function readRuntime(
  workspaceRoot: string,
): Promise<GatewayRuntime | undefined> {
  try {
    const value = JSON.parse(
      await readFile(
        join(workspaceRoot, '.fastppt', 'runtime', 'gateway.json'),
        'utf8',
      ),
    ) as Partial<GatewayRuntime>
    if (
      value.version !== 1 ||
      typeof value.url !== 'string' ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(value.url) ||
      typeof value.pid !== 'number' ||
      typeof value.startedAt !== 'string'
    )
      return undefined
    return {
      version: value.version,
      url: value.url,
      pid: value.pid,
      startedAt: value.startedAt,
      ...(value.instanceId ? { instanceId: value.instanceId } : {}),
    }
  } catch {
    return undefined
  }
}

async function requestJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5_000) })
  const body: unknown = await response.json()
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
  return body
}

async function gatewayStatus(workspaceRoot: string): Promise<{
  running: boolean
  workspaceRoot: string
  runtime?: GatewayRuntime
  health?: unknown
  message: string
}> {
  const runtime = await readRuntime(workspaceRoot)
  if (!runtime)
    return {
      running: false,
      workspaceRoot,
      message: 'No Gateway is registered for this workspace.',
    }
  if (!processExists(runtime.pid))
    return {
      running: false,
      workspaceRoot,
      runtime,
      message: `The registered Gateway process ${runtime.pid} is no longer running.`,
    }
  try {
    const health = await requestJson(`${runtime.url}/health`)
    return {
      running: true,
      workspaceRoot,
      runtime,
      health,
      message: `Gateway is running at ${runtime.url}.`,
    }
  } catch (cause) {
    return {
      running: false,
      workspaceRoot,
      runtime,
      message: `Process ${runtime.pid} exists but its health endpoint is unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
    }
  }
}

function printValue(value: unknown, json: boolean): void {
  process.stdout.write(
    json ? `${JSON.stringify(value, null, 2)}\n` : `${String(value)}\n`,
  )
}

function openWebApp(): void {
  const target = 'https://fastppt.vercel.app'
  const command =
    process.platform === 'darwin'
      ? { file: 'open', args: [target] }
      : process.platform === 'win32'
        ? { file: 'cmd', args: ['/c', 'start', '', target] }
        : { file: 'xdg-open', args: [target] }
  const child = spawn(command.file, command.args, {
    detached: true,
    stdio: 'ignore',
  })
  child.on('error', () => undefined)
  child.unref()
}

async function runStatus(workspaceInput: string, json: boolean): Promise<void> {
  const root = await workspaceDirectory(workspaceInput)
  const status = await gatewayStatus(root)
  printValue(json ? status : status.message, json)
  if (!status.running) process.exitCode = 1
}

async function runDoctor(
  workspaceInput: string,
  json: boolean,
  paths: ReturnType<typeof resolveCliRuntimePaths>,
): Promise<void> {
  const checks: Array<{
    name: string
    status: 'ok' | 'error'
    message: string
  }> = []
  try {
    const installed = await installBundledThemes({
      bundledThemesRoot: paths.bundledThemesRoot,
      themesRoot: paths.themesRoot,
      version: await packageVersion(paths.packageRoot),
    })
    checks.push({
      name: 'theme-installation',
      status: 'ok',
      message: `${installed.themeCount} bundled themes available in ${paths.themesRoot}`,
    })
  } catch (cause) {
    checks.push({
      name: 'theme-installation',
      status: 'error',
      message: cause instanceof Error ? cause.message : String(cause),
    })
  }
  let root: string | undefined
  try {
    root = await workspaceDirectory(workspaceInput)
    await access(root)
    checks.push({ name: 'workspace', status: 'ok', message: root })
  } catch (cause) {
    checks.push({
      name: 'workspace',
      status: 'error',
      message: cause instanceof Error ? cause.message : String(cause),
    })
  }
  for (const [name, path] of [
    ['bundled-themes', paths.bundledThemesRoot],
    ['themes', paths.themesRoot],
    ['skill', paths.commonSkillRoot],
    ['mcp-server', paths.mcpServerEntry],
    ['slidev-runner', paths.slidevRunnerPath],
  ] as const) {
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
  if (root) {
    const status = await gatewayStatus(root)
    if (status.running && status.runtime) {
      try {
        const readiness = await requestJson(`${status.runtime.url}/ready`)
        const ready =
          typeof readiness === 'object' &&
          readiness !== null &&
          'status' in readiness &&
          readiness.status === 'ok'
        checks.push({
          name: 'gateway-readiness',
          status: ready ? 'ok' : 'error',
          message: JSON.stringify(readiness),
        })
      } catch (cause) {
        checks.push({
          name: 'gateway-readiness',
          status: 'error',
          message: cause instanceof Error ? cause.message : String(cause),
        })
      }
    } else {
      checks.push({
        name: 'gateway-readiness',
        status: 'error',
        message: status.message,
      })
    }
  }
  const ok = checks.every((check) => check.status === 'ok')
  if (json) printValue({ ok, checks }, true)
  else {
    for (const check of checks)
      process.stdout.write(
        `${check.status === 'ok' ? '✓' : '✗'} ${check.name}: ${check.message}\n`,
      )
  }
  if (!ok) process.exitCode = 1
}

async function runStop(workspaceInput: string, json: boolean): Promise<void> {
  const root = await workspaceDirectory(workspaceInput)
  const status = await gatewayStatus(root)
  if (
    !status.running ||
    !status.runtime ||
    !processExists(status.runtime.pid)
  ) {
    printValue(json ? status : status.message, json)
    process.exitCode = 1
    return
  }
  const identity = (await requestJson(
    `${status.runtime.url}/api/v1/runtime/capabilities`,
  )) as { instanceId?: string; pid?: number; workspaceRoot?: string }
  if (
    !status.runtime.instanceId ||
    identity.instanceId !== status.runtime.instanceId ||
    identity.pid !== status.runtime.pid ||
    identity.workspaceRoot !== root
  )
    throw new Error(
      'Gateway identity could not be verified; no process was stopped.',
    )
  process.kill(status.runtime.pid, 'SIGTERM')
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && processExists(status.runtime.pid))
    await new Promise((resolve) => setTimeout(resolve, 100))
  const stopped = !processExists(status.runtime.pid)
  const result = {
    stopped,
    pid: status.runtime.pid,
    message: stopped
      ? `Stopped Gateway process ${status.runtime.pid}.`
      : `Gateway process ${status.runtime.pid} did not stop within 5 seconds.`,
  }
  printValue(json ? result : result.message, json)
  if (!stopped) process.exitCode = 1
}

async function runDiagnose(
  workspaceInput: string,
  json: boolean,
): Promise<void> {
  const root = await workspaceDirectory(workspaceInput)
  const status = await gatewayStatus(root)
  if (!status.running || !status.runtime) throw new Error(status.message)
  const decks = await requestJson(`${status.runtime.url}/api/v1/decks`)
  if (!Array.isArray(decks))
    throw new Error('Gateway returned an invalid deck list.')
  const narrationProviders = await requestJson(
    `${status.runtime.url}/api/v1/narration/providers`,
  )
  const deckList: unknown[] = decks
  const reports = await Promise.all(
    deckList.map(async (deck) => {
      if (
        !deck ||
        typeof deck !== 'object' ||
        !('id' in deck) ||
        typeof deck.id !== 'string' ||
        !deck.id
      )
        return { deck, deckId: 'unknown', error: 'Invalid deck summary.' }
      const id = deck.id
      try {
        return {
          deck,
          deckId: id,
          capabilities: await requestJson(
            `${status.runtime!.url}/api/v1/decks/${encodeURIComponent(id)}/export-capabilities`,
          ),
        }
      } catch (cause) {
        return {
          deck,
          deckId: id,
          error: cause instanceof Error ? cause.message : String(cause),
        }
      }
    }),
  )
  const human = [
    `narration: ${JSON.stringify(narrationProviders)}`,
    ...reports.map((item) => {
      if ('error' in item) return `${item.deckId}: ERROR ${item.error}`
      const deckId = item.deckId
      const capabilities = item.capabilities as {
        capabilities?: Record<string, string>
        warnings?: string[]
        blocks?: string[]
      }
      const states = Object.entries(capabilities.capabilities ?? {})
        .map(([name, value]) => `${name}=${value}`)
        .join(' ')
      const blocks = capabilities.blocks?.length
        ? ` blocks=${capabilities.blocks.join(',')}`
        : ''
      const warnings = capabilities.warnings?.length
        ? ` warnings=${capabilities.warnings.length}`
        : ''
      return `${deckId}: ${states}${blocks}${warnings}`.trim()
    }),
  ].join('\n')
  printValue(
    json ? { workspaceRoot: root, narrationProviders, reports } : human,
    json,
  )
  const blocked = reports.some((report) => {
    if ('error' in report) return true
    const capabilities = report.capabilities
    return (
      typeof capabilities === 'object' &&
      capabilities !== null &&
      'blocks' in capabilities &&
      Array.isArray(capabilities.blocks) &&
      capabilities.blocks.length > 0
    )
  })
  if (blocked) process.exitCode = 1
}

async function runStart(
  input: ReturnType<typeof parseCliArguments>,
  paths: ReturnType<typeof resolveCliRuntimePaths>,
): Promise<void> {
  const workspaceRoot = await workspaceDirectory(input.workspaceRoot)
  const version = await packageVersion(paths.packageRoot)
  const themes = await installBundledThemes({
    bundledThemesRoot: paths.bundledThemesRoot,
    themesRoot: paths.themesRoot,
    version,
  })
  if (themes.updated)
    process.stdout.write(
      `Installed ${themes.themeCount} bundled themes in ${paths.themesRoot}.\n`,
    )
  const existing = await gatewayStatus(workspaceRoot)
  if (existing.running) throw new Error(existing.message)
  const config = loadGatewayConfig(
    ['--workspace', workspaceRoot],
    process.cwd(),
    { themesRoot: paths.themesRoot },
  )
  config.port = input.port
  const app = await createGateway(config, {
    watchThemes: false,
    commonSkillRoot: paths.commonSkillRoot,
    mcpServerEntry: paths.mcpServerEntry,
    mcpRuntimeArgs: [],
    slidevRunnerPath: paths.slidevRunnerPath,
    ...(paths.controlPath ? { renderControlPath: paths.controlPath } : {}),
  })
  let closing = false
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return
    closing = true
    app.log.info({ signal }, 'Shutting down FastPPT backend')
    await app.close()
  }
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))

  try {
    await app.listen({ host: config.host, port: config.port })
  } catch (cause) {
    await app.close()
    throw cause
  }
  app.log.info(
    {
      workspaceRoot: config.workspaceRoot,
      gateway: `http://${config.host}:${String(config.port)}`,
      web: 'https://fastppt.vercel.app',
    },
    'FastPPT is ready',
  )
  if (input.open) openWebApp()
}

async function main(): Promise<void> {
  const paths = resolveCliRuntimePaths(import.meta.url)
  const argv = process.argv.slice(2)
  if (isCoreCommand(argv)) {
    const input = parseCoreArguments(argv, process.cwd())
    if (input.help) {
      process.stdout.write(CORE_HELP)
      return
    }
    const value = await runCoreCommand(input, paths)
    const newCommand = NEW_RENDER_COMMANDS.has(input.command)
    process.stdout.write(
      !input.json && (input.human || newCommand)
        ? `${humanResult(value)}\n`
        : `${JSON.stringify(value, null, 2)}\n`,
    )
    if (!input.json) {
      await displayResult(
        value,
        typeof input.parameters.display === 'string'
          ? input.parameters.display
          : 'auto',
      )
    }
    if (input.parameters.open) {
      const entry = (value as { artifacts?: { path: string }[] }).artifacts?.[0]
        ?.path
      if (entry) openArtifact(entry)
    }
    if (coreResultFailed(value)) process.exitCode = 1
    if (
      value &&
      typeof value === 'object' &&
      'status' in value &&
      value.status === 'cancelled'
    )
      process.exitCode = 130
    return
  }
  const input = parseCliArguments(process.argv.slice(2), process.cwd())
  if (input.help) {
    process.stdout.write(CLI_HELP + '\n' + CORE_HELP)
    return
  }
  if (input.version) {
    process.stdout.write(`${await packageVersion(paths.packageRoot)}\n`)
    return
  }
  switch (input.command) {
    case 'status':
      await runStatus(input.workspaceRoot, input.json)
      break
    case 'doctor':
      if (input.scope === 'render') {
        const value = await renderDoctor(
          paths,
          await workspaceDirectory(input.workspaceRoot),
          input.browserPath,
        )
        process.stdout.write(
          `${input.json ? JSON.stringify(value, null, 2) : value.checks.map((check) => `${check.status}: ${check.name}: ${check.message}`).join('\n')}\n`,
        )
        if (!value.ok) process.exitCode = 1
      } else await runDoctor(input.workspaceRoot, input.json, paths)
      break
    case 'stop':
      await runStop(input.workspaceRoot, input.json)
      break
    case 'diagnose':
      await runDiagnose(input.workspaceRoot, input.json)
      break
    case 'start':
      await runStart(input, paths)
      break
  }
}

const commandStartedAt = Date.now()
main().catch((cause: unknown) => {
  const message = cause instanceof Error ? cause.message : String(cause)
  const detail = cause as {
    code?: string
    stage?: string
    retryable?: boolean
    jobId?: string
    artifacts?: string[]
  }
  const error = {
    code:
      typeof detail.code === 'string'
        ? detail.code
        : cause instanceof Error &&
            ['TimeoutError', 'AbortError'].includes(cause.name)
          ? 'TIMEOUT'
          : 'COMMAND_FAILED',
    stage: detail.stage ?? 'command',
    retryable: detail.retryable ?? false,
    message,
    jobId: detail.jobId,
    artifacts: detail.artifacts,
  }
  const argv = process.argv.slice(2),
    versioned =
      NEW_RENDER_COMMANDS.has(`${argv[0]} ${argv[1]}`) ||
      argv.includes('--result-version') ||
      argv.some((value) => value.startsWith('--result-version='))
  if (process.argv.includes('--json'))
    process.stdout.write(
      `${JSON.stringify(versioned ? { schemaVersion: 1, command: `${argv[0]} ${argv[1]}`, status: detail.code === 'CANCELLED' ? 'cancelled' : 'failed', artifacts: [], verification: { structure: 'unverified', visual: 'unverified', applicationEditing: 'unverified' }, warnings: [], timings: { totalMs: Date.now() - commandStartedAt }, error } : { error })}\n`,
    )
  else process.stderr.write(`FastPPT command failed: ${message}\n`)
  process.exitCode = detail.code === 'CANCELLED' ? 130 : 1
})
