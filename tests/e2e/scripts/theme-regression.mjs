/* global document, getComputedStyle */
// Run against the local Vite server; all product/gateway data is browser-fixtured.
// FASTPPT_THEME_URL=http://127.0.0.1:14319 node tests/e2e/scripts/theme-regression.mjs
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'

const base = process.env.FASTPPT_THEME_URL ?? 'http://127.0.0.1:14319'
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname))
const screenshots = process.env.FASTPPT_THEME_SCREENSHOTS
if (screenshots) await mkdir(screenshots, { recursive: true })
const now = '2026-01-01T00:00:00Z'
const user = {
  id: 'tester',
  name: '主题检查',
  email: 'theme@example.test',
  role: 'admin',
  enabled: true,
  subject: 'fixture',
}
const project = {
  id: 'demo',
  name: '明暗主题回归',
  revision: 1,
  payload: {},
  archived: false,
  updatedAt: now,
}
const summary = {
  id: 'conversation',
  harness: 'codex',
  title: '主题检查',
  preview: '',
  cwd: '/',
  createdAt: now,
  updatedAt: now,
  status: 'idle',
}
const session = {
  summary,
  messages: [
    {
      id: 'answer',
      role: 'assistant',
      content:
        '## 研究结果\n\n正文与说明应清楚可读。\n\n| 指标 | 结果 |\n| --- | --- |\n| 可读性 | 通过 |\n\n> 辅助说明同样需要清晰。',
    },
  ],
}
const fixtures = {
  '/api/session': user,
  '/api/projects': [project],
  '/api/projects/demo': project,
  '/api/admin/users': [
    user,
    { ...user, id: 'reader', name: '普通用户', role: 'user' },
  ],
  '/api/admin/settings': { registration: true },
  '/api/admin/audit': [
    { id: 1, action: 'settings.update', target: '注册设置', createdAt: now },
  ],
  '/api/v1/workspace': {
    id: 'demo',
    name: project.name,
    root: '/',
    readOnly: false,
    startedAt: now,
  },
  '/api/v1/application-state': { recentHarness: 'codex', pendingApprovals: [] },
  '/api/v1/workspace/files': [
    { name: 'slides.md', path: 'slides.md', type: 'file' },
  ],
  '/api/v1/workspace/files/content': {
    path: 'slides.md',
    content: '# 演示文稿\n\n主题切换不会丢失草稿。',
    revision: '1',
    size: 80,
    modifiedAt: now,
  },
  '/api/v1/themes': [],
  '/api/v1/decks': [],
  '/api/v1/harnesses': [],
  '/api/v1/managed/status': { registryVersion: 'fixture', skills: [], mcp: [] },
  '/api/v1/sessions': { data: [summary], nextCursor: null },
  '/api/v1/sessions/codex/conversation': session,
  '/api/v1/sessions/codex/conversation/resume': {
    harness: 'codex',
    sessionId: summary.id,
    cwd: '/',
  },
}

async function readable(page, selector, label) {
  const check = async () => {
    const results = await page.locator(selector).evaluateAll((elements) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')
      const rgba = (color) => {
        context.clearRect(0, 0, 1, 1)
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        return [...context.getImageData(0, 0, 1, 1).data].map(
          (value) => value / 255,
        )
      }
      const over = (front, back) =>
        front
          .slice(0, 3)
          .map((v, i) => v * front[3] + back[i] * (1 - front[3]))
          .concat(1)
      const luminance = (rgb) =>
        rgb
          .slice(0, 3)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      return elements
        .filter(
          (element) =>
            element.textContent.trim() &&
            element.getBoundingClientRect().width &&
            element.getBoundingClientRect().height &&
            !element.closest('[disabled]'),
        )
        .map((element) => {
          const parents = []
          for (let parent = element; parent; parent = parent.parentElement)
            parents.unshift(parent)
          const background = parents.reduce(
            (back, parent) =>
              over(rgba(getComputedStyle(parent).backgroundColor), back),
            [1, 1, 1, 1],
          )
          const foreground = over(
            rgba(getComputedStyle(element).color),
            background,
          )
          const [low, high] = [
            luminance(background),
            luminance(foreground),
          ].sort((a, b) => a - b)
          return {
            text: element.textContent.trim().slice(0, 50),
            color: getComputedStyle(element).color,
            background: background.slice(0, 3),
            ratio: (high + 0.05) / (low + 0.05),
          }
        })
    })
    assert.ok(results.length, `${label}: no visible elements checked`)
    assert.deepEqual(
      results.filter((result) => result.ratio < 4.5),
      [],
      `${label}: low contrast text`,
    )
  }
  // Let color transitions settle before measuring the destination palette.
  await expect(check).toPass({ timeout: 2500 })
}
async function theme(page, mode) {
  await expect(page.locator('html')).toHaveAttribute('data-fastui-theme', mode)
  assert.equal(
    await page
      .locator('html')
      .evaluate((el) => getComputedStyle(el).colorScheme),
    mode,
  )
}
async function snapshot(page, name) {
  if (screenshots)
    await page.screenshot({
      path: `${screenshots}/${name}.png`,
      fullPage: true,
    })
}

const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
    : {}),
})
try {
  for (const mode of ['light', 'dark']) {
    const context = await browser.newContext({
      colorScheme: mode,
      viewport: { width: 1440, height: 1000 },
    })
    const unknown = [],
      errors = []
    let settingsFail = false
    await context.route(
      (url) => url.pathname.startsWith('/api/'),
      async (route) => {
        const path = new URL(route.request().url()).pathname.replace(
          '/api/projects/demo/gateway',
          '',
        )
        if (path.endsWith('/runs/latest')) return route.fulfill({ status: 204 })
        if (path.endsWith('/profile'))
          return route.fulfill({
            status: 404,
            json: { error: 'No fixture profile' },
          })
        if (
          path === '/api/admin/settings' &&
          route.request().method() === 'PUT' &&
          settingsFail
        )
          return route.fulfill({
            status: 503,
            json: { error: '保存失败，请重试' },
          })
        if (Object.hasOwn(fixtures, path))
          return route.fulfill({ json: fixtures[path] })
        unknown.push(path)
        console.error('Unexpected fixture request:', path)
        return route.fulfill({
          status: 404,
          json: { error: 'Unexpected fixture request' },
        })
      },
    )
    await context.routeWebSocket(/\/api\/v1\/events/, (socket) =>
      socket.onMessage((data) => {
        const request = JSON.parse(data)
        socket.send(
          JSON.stringify({
            type: 'subscribed',
            topics: request.topics,
            sequence: 0,
          }),
        )
      }),
    )
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(base)
    await expect(page.locator('.product-tools')).toBeVisible()
    await theme(page, mode)
    await readable(
      page,
      'h1, h2, h3, .product-category, .product-description, .product-tools p, .product-primary-link, .product-footer',
      `${mode} home`,
    )
    const opposite = mode === 'dark' ? 'light' : 'dark'
    await page.emulateMedia({ colorScheme: opposite })
    await theme(page, opposite)
    await page.emulateMedia({ colorScheme: mode })
    await theme(page, mode)
    await snapshot(page, `${mode}-home`)
    await page.goto(`${base}/login`)
    await theme(page, mode)
    await readable(
      page,
      '.product-auth-card h1, .product-auth-card p, .product-auth-note, .product-primary-link',
      `${mode} login`,
    )
    await page.goto(`${base}/panel`)
    await expect(page.locator('.product-project-link')).toBeVisible()
    await readable(
      page,
      '.product-shell th, .product-project-link strong, .product-project-link small, .product-date, .product-section-title p, .product-row-actions button',
      `${mode} projects`,
    )
    assert.ok(
      (await page
        .locator('th')
        .first()
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 12,
    )
    await snapshot(page, `${mode}-projects`)
    await page.getByRole('button', { name: '新建项目', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '新建项目' })
    await expect(dialog).toBeVisible()
    await readable(
      page,
      'dialog h2, dialog label, dialog p, dialog button',
      `${mode} dialog`,
    )
    const sibling = await context.newPage()
    await sibling.goto(`${base}/login`)
    await sibling.getByRole('button', { name: /切换.*模式/ }).click()
    await theme(page, opposite)
    await readable(
      page,
      'dialog h2, dialog label, dialog p, dialog button',
      `${opposite} live dialog`,
    )
    await sibling.close()
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await page.getByRole('button', { name: /切换.*模式/ }).click()
    await theme(page, mode)
    await page.reload()
    await theme(page, mode)
    await page.getByRole('button', { name: '用户与权限', exact: true }).click()
    await expect(page.locator('.product-user-cell')).toHaveCount(2)
    await readable(
      page,
      'th, .product-user-cell strong, .product-user-cell small, .product-status, .product-user-actions button',
      `${mode} users`,
    )
    await page.getByRole('button', { name: '站点设置', exact: true }).click()
    settingsFail = true
    await page.getByRole('button', { name: /保存/ }).click()
    await expect(page.locator('.product-error').first()).toContainText(
      '保存失败',
    )
    await readable(
      page,
      '.product-error, .product-settings-card h2, .product-settings-card p, .product-setting-row small',
      `${mode} settings`,
    )
    await snapshot(page, `${mode}-settings`)
    await page.goto(`${base}/workspace?project=demo`)
    await expect(page.locator('.message-markdown table')).toBeVisible()
    await theme(page, mode)
    await readable(
      page,
      '.workspace-breadcrumb, .command-trigger, .message-markdown p, .message-markdown th, .message-markdown td, .message-markdown blockquote',
      `${mode} workspace`,
    )
    await snapshot(page, `${mode}-workspace`)
    await page.getByRole('button', { name: '打开命令面板' }).click()
    await expect(page.getByRole('dialog', { name: '命令面板' })).toBeVisible()
    await readable(page, 'dialog h2, dialog button', `${mode} command palette`)
    await page.keyboard.press('Escape')
    await page.getByRole('tab', { name: '编辑', exact: true }).click()
    await page
      .getByRole('button', { name: /slides\.md/ })
      .first()
      .click()
    await expect(page.locator('.cm-content')).toBeVisible()
    await page.locator('.cm-content').fill('# 未保存的草稿\n\n切换主题仍保留。')
    await page.getByRole('button', { name: /切换到.*模式/ }).click()
    await theme(page, opposite)
    await expect(page.locator('.cm-content')).toContainText('未保存的草稿')
    await readable(
      page,
      '.cm-gutters, .editor-toolbar .file-path',
      `${opposite} editor`,
    )
    await page.getByRole('button', { name: /切换到.*模式/ }).click()
    await theme(page, mode)
    await expect(page.locator('.cm-content')).toContainText('未保存的草稿')
    await snapshot(page, `${mode}-editor`)
    assert.deepEqual(errors, [])
    assert.deepEqual(unknown, [])
    await context.close()
    console.log(
      `${mode}: product, admin, dialog, workspace and editor theme checks passed`,
    )
  }
} finally {
  await browser.close()
}
