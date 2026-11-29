import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  mkdtemp,
  writeFile,
  mkdir,
  readFile,
  readdir,
  stat,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
const option = (name) => {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}
const cli =
  option('--cli') ??
  fileURLToPath(
    new URL('../../../apps/cli/dist/runtime/cli.js', import.meta.url),
  )
const output =
  option('--output') ??
  (await mkdtemp(join(tmpdir(), 'fastppt-runtime-scenarios-')))
await mkdir(output, { recursive: true })
const root = join(output, 'workspace')
await mkdir(root)
const source =
  '---\ntheme: slidev-theme-xiaomi\n---\n\n# Original content\n\nHello world\n'
await writeFile(join(root, 'slides.md'), source)
const env = { ...process.env, FASTPPT_THEMES_ROOT: join(output, 'themes') }
delete env.DISPLAY
const samples = []
async function run(args, code = 0) {
  const child = spawn(
    process.env.FASTPPT_BUN ?? 'bun',
    [cli, ...args, '--dir', root, '--json', '--timeout', '60000'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let out = '',
    err = ''
  child.stdout.on('data', (x) => (out += x))
  child.stderr.on('data', (x) => (err += x))
  const status = await new Promise((done) => child.on('exit', done))
  const result = JSON.parse(out)
  samples.push({ args, status, result, stderr: err })
  await writeFile(
    join(output, 'scenarios.json'),
    JSON.stringify(samples, null, 2),
  )
  assert.equal(status, code, JSON.stringify(result))
  return result
}
const pending = await run(
  ['deck', 'export', '--review', '--result-version', '1'],
  1,
)
assert.equal(pending.status, 'review-required')
const id = pending.jobId
console.log('pending', id)
await new Promise((done) => setTimeout(done, 8000))
const status = await run(
  [
    'deck',
    'export-status',
    '--job',
    id,
    '--preview',
    'both',
    '--output',
    join(output, 'review'),
  ],
  1,
)
assert.equal(status.status, 'review-required')
assert.ok(status.artifacts.some((x) => x.kind === 'pptx-rendered-png'))
console.log('restored review artifacts')
const meta = JSON.parse(
  await readFile(join(root, '.fastppt/runtime/gateway.json'), 'utf8'),
)
const blocked = await fetch(`${meta.url}/api/v1/exports/${id}/download`)
assert.ok(!blocked.ok)
await run([
  'deck',
  'export-review',
  '--job',
  id,
  '--decision',
  'approve',
  '--output',
  join(output, 'approved.pptx'),
])
await stat(join(output, 'approved.pptx'))
console.log('approved')
const watch = spawn(
  process.env.FASTPPT_BUN ?? 'bun',
  [
    cli,
    'preview',
    'render',
    '--watch',
    '--output',
    join(output, 'watch'),
    '--dir',
    root,
    '--timeout',
    '30000',
    '--json',
  ],
  { env, stdio: ['ignore', 'pipe', 'pipe'] },
)
process.once('exit', () => {
  if (watch.exitCode === null) watch.kill('SIGINT')
})
let out = '',
  err = ''
watch.stdout.on('data', (x) => (out += x))
watch.stderr.on('data', (x) => (err += x))
const wait = async (predicate) => {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error('Watch condition timeout ' + err)
}
const manifest = async () => {
  try {
    return JSON.parse(
      await readFile(join(output, 'watch/manifest.json'), 'utf8'),
    )
  } catch {
    return undefined
  }
}
await wait(async () => Boolean(await manifest()))
const first = await manifest()
await writeFile(
  join(root, 'slides.md'),
  source.replace('Original content', 'Updated content'),
)
await wait(async () => {
  const current = await manifest()
  return current && current.revision !== first.revision && !current.stale
})
console.log('watch updated')
assert.ok(
  (await manifest()).diagnostics.pageText[0].text.includes('Updated content'),
  'Published screenshot content must match the new revision',
)
const latest = await manifest()
await writeFile(
  join(root, 'slides.md'),
  source + '\n<img src="./missing-image.svg" />\n',
)
await wait(async () => (await manifest())?.stale === true)
assert.equal((await manifest()).revision, latest.revision)
console.log('watch stale preserves success')
watch.kill('SIGINT')
const watchStatus = await new Promise((done) => watch.on('exit', done))
assert.equal(watchStatus, 130)
JSON.parse(out)
await writeFile(join(root, 'slides.md'), source)
samples.push({ watchStatus, stderr: err })
await writeFile(
  join(output, 'scenarios.json'),
  JSON.stringify(samples, null, 2),
)
await writeFile(
  join(root, 'slides.md'),
  source +
    '\n<p style="position:absolute;left:1400px;top:20px">Overflow acceptance</p>\n',
)
const quality = await run(
  ['deck', 'quality', '--all', '--result-version', '1'],
  1,
)
assert.equal(quality.status, 'failed')
const overflow = await run(['deck', 'overflow', '--slide', '1'], 1)
assert.equal(overflow.overflow, true)
await writeFile(join(root, 'slides.md'), source)
if (process.argv.includes('--chaos')) {
  await mkdir(join(root, 'components'), { recursive: true })
  await writeFile(
    join(root, 'components/SlowReady.vue'),
    '<script setup>import {ref,onMounted} from "vue";const ready=ref(false);onMounted(()=>setTimeout(()=>ready.value=true,8000))</script><template><p :data-fastppt-ready="String(ready)">{{ready?"Recovered worker":"Loading"}}</p></template>',
  )
  await writeFile(join(root, 'slides.md'), source + '\n<SlowReady />\n')
  const pending = run([
    'preview',
    'render',
    '--output',
    join(output, 'recovered'),
  ])
  let killed = false
  await wait(async () => {
    if (killed) return true
    try {
      const runtime = JSON.parse(
        await readFile(join(root, '.fastppt/runtime/gateway.json'), 'utf8'),
      )
      const capabilities = await fetch(
        runtime.url + '/api/v1/runtime/capabilities',
      ).then((response) => response.json())
      for (const name of await readdir(join(root, '.fastppt/renders'))) {
        if (!/^[a-f0-9-]{36}$/.test(name)) continue
        const job = await fetch(runtime.url + '/api/v1/render/jobs/' + name, {
          headers: { authorization: 'Bearer ' + runtime.renderToken },
        }).then((response) => response.json())
        if (['claimed', 'running'].includes(job.status)) {
          const worker = capabilities.workers.find(
            (worker) => worker.provider === 'headless',
          )
          if (worker?.pid) {
            process.kill(worker.pid, 'SIGKILL')
            killed = true
            return true
          }
        }
      }
    } catch {
      /* Runtime is starting. */
    }
    return false
  })
  const recovered = await pending
  const evidence = JSON.parse(
    await readFile(join(output, 'recovered/manifest.json'), 'utf8'),
  )
  assert.ok(evidence.capture.attempt >= 2)
  assert.ok(recovered.artifacts.length > 0)
  console.log('worker crash recovered with a fenced new attempt')
}
console.log(JSON.stringify({ status: 'passed', output }))
