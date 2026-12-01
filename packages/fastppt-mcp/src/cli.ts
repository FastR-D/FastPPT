#!/usr/bin/env bun

import { basename, dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import { createFastPptRuntime } from './runtime.js'

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const input = z
  .object({
    workspaceRoot: z.string().min(1),
    themesRoot: z.string().min(1),
    commonSkillRoot: z.string().min(1),
  })
  .parse({
    workspaceRoot: argument('--workspace'),
    themesRoot: argument('--themes-root'),
    commonSkillRoot: argument('--common-skill-root'),
  })

const moduleDirectory = dirname(fileURLToPath(import.meta.url))
const runtimeDirectory=argument('--runtime-gateway')?dirname(resolve(argument('--runtime-gateway')!)):basename(moduleDirectory)==='runtime'?moduleDirectory:undefined
const runtime = await createFastPptRuntime({
  workspaceRoot: resolve(input.workspaceRoot),
  workspaceOnly: process.argv.includes('--workspace-only'),
  themesRoot: resolve(input.themesRoot),
  commonSkillRoot: resolve(input.commonSkillRoot),
  ...(runtimeDirectory?{renderRuntimePaths:{gatewayEntry:resolve(argument('--runtime-gateway')??join(runtimeDirectory,'runtime-gateway.js')),workerEntry:resolve(argument('--render-worker')??join(runtimeDirectory,'render-worker.js')),controlPath:resolve(argument('--render-control')??join(runtimeDirectory,'render-control.js')),themesRoot:resolve(input.themesRoot),commonSkillRoot:resolve(input.commonSkillRoot),mcpServerEntry:fileURLToPath(import.meta.url),slidevRunnerPath:resolve(runtimeDirectory,'../runner.mjs')}}:{}),
  extractorPath: resolve(
    moduleDirectory,
    basename(moduleDirectory) === 'runtime'
      ? '../scripts/extract-theme.mjs'
      : '../../../scripts/extract-theme.mjs',
  ),
})
await runtime.server.connect(new StdioServerTransport())
