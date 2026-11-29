import { createGateway } from '@fastppt/gateway/app'
import { loadGatewayConfig } from '@fastppt/config'
import type { RenderRuntimePaths } from '@fastppt/render-runtime'

const input = JSON.parse(
  process.env.FASTPPT_RUNTIME_STARTUP ?? '{}',
) as RenderRuntimePaths & { workspaceRoot: string }
delete process.env.FASTPPT_RUNTIME_STARTUP
const config = loadGatewayConfig(
  ['--workspace', input.workspaceRoot],
  process.cwd(),
  { themesRoot: input.themesRoot },
)
config.port = 0
config.exportTimeoutMs = 900_000
const app = await createGateway(config, {
  commonSkillRoot: input.commonSkillRoot,
  mcpServerEntry: input.mcpServerEntry,
  mcpRuntimeArgs: [],
  slidevRunnerPath: input.slidevRunnerPath,
  renderControlPath: input.controlPath,
  temporaryRuntime: true,
  watchThemes: false,
})
let closing = false
const shutdown = async () => {
  if (!closing) {
    closing = true
    await app.close()
  }
}
process.once('SIGINT', () => {
  void shutdown()
})
process.once('SIGTERM', () => {
  void shutdown()
})
await app.listen({ host: '127.0.0.1', port: 0 })
