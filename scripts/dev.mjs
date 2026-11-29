import { spawnDevProcess, terminateDevProcess } from './dev-process.mjs'

const executable = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const serverEnv = {
  ...process.env,
  FASTPPT_LISTEN: process.env.FASTPPT_LISTEN ?? '127.0.0.1:4318',
  FASTPPT_PUBLIC_URL: process.env.FASTPPT_PUBLIC_URL ?? 'http://127.0.0.1:4319',
  FASTPPT_STATIC_DIR: process.env.FASTPPT_STATIC_DIR ?? 'apps/web/dist',
}
const children = [
  spawnDevProcess('go', ['run', './cmd/fastppt'], {
    cwd: process.cwd(), env: serverEnv, stdio: 'inherit',
  }),
  spawnDevProcess(executable, ['--filter', '@fastppt/web', 'dev'], {
    cwd: process.cwd(), env: process.env, stdio: 'inherit',
  }),
]
process.stdout.write(
  'FastPPT Go product service and web development server are starting.\n' +
  '  API: http://127.0.0.1:4318\n' +
  '  Web: http://127.0.0.1:4319\n',
)

let stopping = false
async function stop(exitCode) {
  if (stopping) return
  stopping = true
  await Promise.all(children.map((child) => terminateDevProcess(child)))
  process.exitCode = exitCode
}

process.once('SIGINT', () => void stop(130))
process.once('SIGTERM', () => void stop(143))
for (const child of children) {
  child.once('error', (error) => {
    process.stderr.write(`Failed to start FastPPT: ${error.message}\n`)
    void stop(1)
  })
  child.once('exit', (code, signal) => {
    if (!stopping) void stop(signal ? 1 : (code ?? 1))
  })
}
