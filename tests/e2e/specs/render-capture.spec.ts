import { test, expect } from '@playwright/test'

test('uses leased Web capture and keeps headless jobs away from legacy browser delegation', async ({
  page,
  request,
}) => {
  await page.goto('/')
  await expect(page.getByTitle('Slidev preview')).toBeVisible()
  const picker = page.getByLabel('Preview deck')
  await picker.click()
  await page.getByRole('option', { name: 'slides', exact: true }).click()
  const decks = (await (
    await request.get('http://127.0.0.1:4317/api/v1/decks')
  ).json()) as { id: string; entryFile: string }[]
  const deck = decks.find((deck) => deck.entryFile === 'slides.md')!
  const endpoint = `http://127.0.0.1:4317/api/v1/decks/${deck.id}/inspections/quality`
  const modern = (await (
    await request.post(endpoint, { data: { slide: 1, captureProvider: 'web' } })
  ).json()) as { id: string }
  await expect
    .poll(
      async () =>
        await (
          await request.get(
            `http://127.0.0.1:4317/api/v1/inspections/${modern.id}`,
          )
        ).json() as Promise<unknown>,
      { timeout: 60000 },
    )
    .toMatchObject({
      status: 'completed',
      result: { inspectionAvailable: true, slide: 1 },
    })
  const headless = (await (
    await request.post(endpoint, {
      data: { slide: 1, captureProvider: 'headless' },
    })
  ).json()) as { id: string }
  const pending = (await (
    await request.get('http://127.0.0.1:4317/api/v1/application-state')
  ).json()) as {
    pendingBrowserInspections: { id: string }[]
    pendingWebInspections: { id: string }[]
  }
  expect(
    [
      ...pending.pendingBrowserInspections,
      ...pending.pendingWebInspections,
    ].some((job) => job.id === headless.id),
  ).toBe(false)
  const completed = await request.post(
    `http://127.0.0.1:4317/api/v1/inspections/${headless.id}/result`,
    {
      data: { inspectionAvailable: true, slide: 1, slideCount: 1, issues: [] },
    },
  )
  expect(completed.status()).toBe(409)
})
