import { expect, it } from 'vitest'
import { runApplicationProcess } from '../src/application.js'

it('bounds application output and terminates its own process on deadline', async () => {
  await expect(
    runApplicationProcess(
      process.execPath,
      ['-e', 'process.stdout.write("ready")'],
      AbortSignal.timeout(3000),
    ),
  ).resolves.toMatchObject({ stdout: 'ready' })
  const started = Date.now()
  await expect(
    runApplicationProcess(
      process.execPath,
      ['-e', 'setInterval(()=>{},1000)'],
      AbortSignal.timeout(100),
    ),
  ).rejects.toMatchObject({ code: 'TIMEOUT' })
  expect(Date.now() - started).toBeLessThan(3000)
})
