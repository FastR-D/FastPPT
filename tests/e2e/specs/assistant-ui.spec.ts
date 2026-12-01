import { expect, test } from '@playwright/test'

test('keeps the conversation, keyboard input and attachments in the workspace assistant', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/workspace?project=e2e')
  const log = page.getByRole('log', { name: '演示文稿对话' })
  const input = page.getByRole('textbox', { name: '演示文稿需求' })
  await expect(input).toBeEnabled()

  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '添加图片' }).click()
  await (await chooser).setFiles({
    name: 'diagram.png',
    mimeType: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  })
  await expect(page.getByRole('button', { name: /移除附件 diagram/ })).toBeVisible()
  await page.getByRole('button', { name: /移除附件 diagram/ }).click()

  const prompt = 'Make a diagram slide'
  await input.fill(prompt)
  await input.press('Shift+Enter')
  await expect(input).toHaveValue(prompt + '\n')
  await input.press('Control+Enter')
  await expect(log.getByText(prompt, { exact: true })).toHaveCount(1)
  await expect(log.getByText('Completed with fastppt-theme-academy', { exact: true })).toBeVisible()
  await expect(log.getByText(/Search animations for creative visual effects/)).toHaveCount(0)
  await expect(log.getByText(/Streaming fastppt-theme/)).toHaveCount(0)
  await expect(input).toHaveValue('')
  await page.locator('.agent-panel').screenshot({ path: testInfo.outputPath('assistant.png') })

  await page.reload()
  await expect(log.getByText(prompt, { exact: true })).toHaveCount(1)
  await expect(log.getByText('Completed with fastppt-theme-academy', { exact: true })).toBeVisible()
  await input.fill('Check the slide formatting [require review]')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const approval = log.locator('.approval-card').filter({ hasText: '确认格式检查' })
  await expect(approval.getByText('pnpm lint', { exact: true })).toBeVisible()
  const submission = page.waitForRequest(request => request.url().includes('/approvals/') && request.method() === 'POST')
  await approval.getByRole('button', { name: '本会话允许' }).click()
  expect((await submission).postDataJSON()).toEqual({ decision: 'approve-for-session' })
  await expect(approval).toHaveCount(0)
  await expect(input).toBeEnabled()
  expect(errors).toEqual([])
})


test('keeps project actions reachable on a narrow portal', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route(/\/api\/projects\?scope=all$/, route => route.fulfill({ json: [{
    id: 'e2e',
    name: '演示项目',
    myRole: 'owner',
    canWrite: true,
    canInvite: true,
    canManage: true,
    archived: false,
    updatedAt: '2026-12-01T00:00:00Z',
  }] }))
  await page.route('**/api/teams', route => route.fulfill({ json: [] }))
  await page.goto('/panel')
  await expect(page.getByRole('heading', { name: '全部项目', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '演示项目', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '管理项目', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('mobile-portal.png') })
  await page.getByRole('button', { name: '管理项目', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '管理项目', exact: true }).getByRole('heading', { name: '归属与可见性', exact: true })).toBeVisible()
})
