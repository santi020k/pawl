import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import AxeBuilder from '@axe-core/playwright'
import { createStaticPreviewServer, runRouteContract } from '@santi020k/site/verify'
import { chromium } from 'playwright-core'
import { routes } from './routes.mjs'

const server = createStaticPreviewServer('dist')
let browser
let baseURL

before(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  baseURL = `http://127.0.0.1:${server.address().port}`
  browser = await chromium.launch()
})

after(async () => {
  await browser?.close()
  server.close()
})

const openPage = async (t, width) => {
  const context = await browser.newContext({ baseURL, viewport: { width, height: 900 }, reducedMotion: 'reduce' })
  t.after(() => context.close())
  return context.newPage()
}

const focused = locator => locator.evaluate(element => document.activeElement === element)

const analyzeAccessibility = async page => {
  await page.evaluate(() => document.fonts.ready)
  const { violations } = await new AxeBuilder({ page }).analyze()
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ target, failureSummary }) => ({ id, target, failureSummary }))
  )
}

for (const width of [320, 1440]) {
  for (const colorScheme of ['light', 'dark']) {
    test(`${width}px, ${colorScheme}`, async t => {
      const page = await openPage(t, width)
      for (const route of routes) {
        await t.test(route, async () => {
          const report = await runRouteContract({ route, colorScheme, page, analyzeAccessibility })
          assert.equal(await page.locator('html').getAttribute('data-theme'), colorScheme)
          assert.equal(await page.getByRole('main').count(), 1)
          assert.equal(report.h1Count, 1)
          assert.equal(report.hasHorizontalOverflow, false)
          assert.deepEqual(report.consoleErrors, [])
          assert.deepEqual(report.violations, [])
        })
      }
    })
  }
}

test('keyboard navigation on a narrow screen', async t => {
  const page = await openPage(t, 320)

  await page.goto('/')
  await page.keyboard.press('Tab')
  assert.ok(await focused(page.getByRole('link', { name: 'Skip to content' })))
  await page.keyboard.press('Enter')
  assert.ok(await focused(page.getByRole('main')))

  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  await menu.press('Enter')
  assert.ok(await focused(page.getByRole('button', { name: 'Close', exact: true })))
  assert.deepEqual(await analyzeAccessibility(page), [])
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(await focused(menu))

  await page.getByRole('tab', { name: 'npm', exact: true }).first().press('ArrowRight')
  assert.equal(await page.getByRole('tab', { name: 'pnpm', selected: true }).count(), 2)

  const replay = page.getByRole('button', { name: 'Replay' })
  await replay.press('Enter')
  assert.ok(await focused(page.getByRole('button', { name: 'Show all' })))
  await page.keyboard.press('Enter')
  assert.ok(await focused(replay))
  assert.equal(await page.locator('[data-replay]').getAttribute('data-phase'), 'done')

  await page.goto('/guide/guards/')
  const table = page.getByRole('region', { name: 'Guards (table)' })
  await table.press('ArrowRight')
  await page.waitForFunction(() => document.querySelector('.table-scroll').scrollLeft > 0)
  assert.ok(await focused(table))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => document.querySelector('.table-scroll').tabIndex === -1)
})

test('search opens from the keyboard and returns focus on Escape', async t => {
  const page = await openPage(t, 1440)
  await page.goto('/guide/getting-started/')
  const search = page.getByRole('button', { name: /^Search/ })
  const input = page.getByRole('textbox', { name: 'Search' })
  await page.locator('site-search input[aria-label]').waitFor({ state: 'attached' })
  await search.press('Enter')
  assert.ok(await focused(input))
  assert.deepEqual(await analyzeAccessibility(page), [])
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(await focused(search))
})
