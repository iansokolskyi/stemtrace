import { expect, type Locator, type Page, test } from '@playwright/test'
import { reallocationFlow, serveFlow } from './fixtures/flow-graphs'
import { flowListRoots } from './fixtures/flows-list'
import { setupMockApi } from './fixtures/mock-api'
import { createAnomaly, createFailedTask, type MockWorker } from './fixtures/mock-data'
import { mockOverview, spikeScenario, spikeTasks } from './fixtures/overview'
import { openTask, successTask, tokenColour } from './fixtures/task-page'

/**
 * The type scale and weight roles (restyle PR 3): every page title is one `PageHeader` at
 * 22 px / 600, section heads are 15 px / 600 and sub-headings are muted 12 px / 500. Mock mode
 * only: the Overview numbers come from `fixtures/overview.ts`.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-mode fixtures')

const PAGES = ['/', '/executions', '/workers', '/anomalies', '/registry', '/flows']

async function open(page: Page, path: string, withAnomaly = false): Promise<void> {
  const api = await setupMockApi(page)
  api.clearTasks()
  const scenario = spikeScenario()
  api.addTasks(spikeTasks(scenario).tasks)
  // A sub-heading exists only where two lists share the card.
  if (withAnomaly) {
    api.setAnomalies([createAnomaly('unregistered', { name: 'billing.tasks.sync_invoices' })])
  }
  await mockOverview(page, scenario)
  await page.goto(path)
}

async function expectTitleStyle(page: Page): Promise<void> {
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toHaveCSS('font-size', '22px')
  await expect(title).toHaveCSS('font-weight', '600')
  await expect(title).toHaveCSS('letter-spacing', '-0.33px')
}

async function expectSummaryOnTitleRow(page: Page, summary: Locator): Promise<void> {
  await expect(summary).toBeVisible()
  const title = await page.getByRole('heading', { level: 1 }).boundingBox()
  const box = await summary.boundingBox()
  const mid = (box?.y ?? 0) + (box?.height ?? 0) / 2
  expect(mid).toBeGreaterThanOrEqual(title?.y ?? 0)
  expect(mid).toBeLessThanOrEqual((title?.y ?? 0) + (title?.height ?? 0))
}

for (const path of PAGES) {
  test(`page title on ${path} is 22 px, weight 600, tracked -0.015em`, async ({ page }) => {
    await open(page, path)
    await expectTitleStyle(page)
  })

  test(`header on ${path} holds a title and controls, with no summary line`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await open(page, path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 }).locator('xpath=../p')).toHaveCount(0)
  })
}

test.describe('Overview heading levels', () => {
  test('section head, sub-heading and exception class differ in level', async ({ page }) => {
    await open(page, '/', true)
    const wrong = page.getByRole('heading', { name: 'What’s wrong', level: 2 })
    await expect(wrong).toHaveCSS('font-size', '15px')
    await expect(wrong).toHaveCSS('font-weight', '600')

    const sub = page.getByRole('heading', { name: 'Failures', level: 3 })
    await expect(sub).toHaveCSS('font-size', '13px')
    await expect(sub).toHaveCSS('font-weight', '500')
    await expect(sub).toHaveCSS('color', await tokenColour(page, 'ink'))

    const table = page.getByRole('table', { name: 'Failures' })
    const exception = table.getByRole('button').first()
    await expect(exception).toHaveCSS('font-family', /Inter Variable/)
    await expect(exception).toHaveCSS('font-size', '13px')
    await expect(exception).toHaveCSS('font-weight', '500')
    await expect(exception).toHaveCSS('color', await tokenColour(page, 'ink'))
    await expect(exception).not.toHaveCSS('font-family', /Mono/)

    // Secondary line: 12 px / 400 muted.
    const message = page.getByTestId('failure-message').first()
    await expect(message).toHaveCSS('font-size', '12px')
    await expect(message).toHaveCSS('font-weight', '400')
    await expect(message).toHaveCSS('color', await tokenColour(page, 'muted'))
  })
})

test.describe('Header variants', () => {
  test('Task page title (stacked header) is 22 px / 600 and sits under the module line', async ({
    page,
  }) => {
    await openTask(page, successTask())
    await expectTitleStyle(page)
    const module = await page.locator('[data-task-module]').boundingBox()
    const title = await page.getByRole('heading', { level: 1 }).boundingBox()
    expect((module?.y ?? 0) + (module?.height ?? 0)).toBeLessThanOrEqual(title?.y ?? 0)
  })

  test('Task page exception class is ink, sans, 500 (not failure red or mono)', async ({
    page,
  }) => {
    await openTask(
      page,
      createFailedTask('billing.payments.capture', 'GatewayTimeout: no answer', 'Traceback'),
    )
    const exception = page.getByRole('region', { name: 'Exception' }).getByText('GatewayTimeout', {
      exact: true,
    })
    await expect(exception).toHaveCSS('font-weight', '500')
    await expect(exception).toHaveCSS('font-family', /Inter Variable/)
    await expect(exception).not.toHaveCSS('font-family', /Mono/)
    await expect(exception).toHaveCSS('color', await tokenColour(page, 'ink'))
  })

  test('Flow page title is 22 px / 600 with its tags on the title row', async ({ page }) => {
    const graph = reallocationFlow()
    await setupMockApi(page, { useDefaults: false })
    await serveFlow(page, graph, {})
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`/flows/${encodeURIComponent(graph.root_id)}`)
    await expectTitleStyle(page)
    await expectSummaryOnTitleRow(page, page.getByTestId('flow-tags'))
  })

  test('Worker page title is 22 px / 600 and set in mono', async ({ page }) => {
    const api = await setupMockApi(page, { useDefaults: false })
    api.setWorkers([
      {
        hostname: 'celery@alpha',
        pid: 1,
        registered_tasks: [],
        status: 'online',
        registered_at: new Date().toISOString(),
        last_seen: new Date().toISOString(),
      },
    ])
    await page.goto('/workers/celery%40alpha')
    await expectTitleStyle(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('font-family', /Mono/)
  })

  test('Registry header keeps its height when the registry arrives, at 400 px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 400, height: 800 })
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await setupMockApi(page)
    await page.route('**/api/tasks/registry*', async (route) => {
      await gate
      await route.fallback()
    })
    await page.goto('/registry')
    const header = page.getByRole('heading', { level: 1 }).locator('..')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const before = (await header.boundingBox())?.height ?? 0
    release()
    await expect(page.getByRole('table', { name: 'Registry' })).toBeVisible()
    await expect(header.locator('p')).toHaveCount(0)
    const after = (await header.boundingBox())?.height ?? 0
    expect(after).toBe(before)
  })
})

test.describe('Weight roles', () => {
  const minutesAgo = (minutes: number): string =>
    new Date(Date.now() - minutes * 60_000).toISOString()
  const mockWorker = (hostname: string, status: 'online' | 'offline'): MockWorker => ({
    hostname,
    pid: 100,
    registered_tasks: ['tasks.add'],
    status,
    registered_at: minutesAgo(120),
    last_seen: minutesAgo(status === 'online' ? 1 : 90),
  })

  /** Seed the page's own data, so the scan sees rows, banners and lists, not a loading shell. */
  async function openWithContent(page: Page, path: string): Promise<void> {
    const api = await setupMockApi(page)
    api.clearTasks()
    const scenario = spikeScenario()
    if (path === '/flows') api.addTasks(flowListRoots())
    else api.addTasks(spikeTasks(scenario).tasks)
    if (path === '/workers') {
      api.setWorkers([mockWorker('celery@alpha', 'online'), mockWorker('celery@beta', 'offline')])
    }
    if (path === '/anomalies') {
      api.setAnomalies([
        createAnomaly('no_workers_online', { since: minutesAgo(90), task_count: 14 }),
        createAnomaly('unregistered', { name: 'billing.tasks.sync_invoices_v2', task_count: 6 }),
      ])
    }
    await mockOverview(page, scenario)
    await page.goto(path)
  }

  const CONTENT: Record<string, (page: Page) => Locator[]> = {
    '/': (page) => [
      page.getByTestId('chart-bar').nth(11),
      page.getByTestId('failure-message').first(),
    ],
    '/executions': (page) => [page.getByTestId('executions-scroll').getByText('step_1').first()],
    '/workers': (page) => [page.getByRole('link', { name: 'celery@alpha' })],
    '/anomalies': (page) => [
      page.getByTestId('fleet-banner'),
      page.getByTestId('anomaly-item').first(),
    ],
    '/registry': (page) => [
      page.getByRole('table', { name: 'Registry' }).getByText('tasks.add').first(),
    ],
    '/flows': (page) => [page.getByTestId('flow-row').first()],
  }

  for (const path of PAGES) {
    test(`no text on ${path} is heavier than 600, once its content is drawn`, async ({ page }) => {
      await openWithContent(page, path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      for (const content of CONTENT[path](page)) await expect(content).toBeVisible()
      const tooHeavy = await page.evaluate(() =>
        // The router devtools (dev server only) are styled with goober `go<digits>` classes.
        [...document.querySelectorAll('#root *')]
          .filter((el) => !/\bgo\d+\b/.test(el.className?.toString() ?? ''))
          .filter((el) => Number.parseInt(getComputedStyle(el).fontWeight, 10) > 600)
          .map(
            (el) => `${el.tagName} ${el.getAttribute('class')}: ${el.textContent?.slice(0, 30)}`,
          ),
      )
      expect(tooHeavy).toEqual([])
    })
  }

  test('the column header and body roles hold on the Overview', async ({ page }) => {
    await open(page, '/')
    await expect(page.getByRole('heading', { name: 'What’s wrong', level: 2 })).toBeVisible()
    // Column header: 12 px / 500 muted on the band (H2, H3).
    const header = page.getByRole('columnheader', { name: 'Exception' }).first()
    await expect(header).toHaveCSS('font-size', '12px')
    await expect(header).toHaveCSS('font-weight', '500')
    await expect(header).toHaveCSS('background-color', await tokenColour(page, 'band'))
    await expect(header).toHaveCSS('color', await tokenColour(page, 'muted'))
    // Body text is 400.
    await expect(page.locator('body')).toHaveCSS('font-weight', '400')
  })

  test('a KPI figure is 26 px / 500', async ({ page }) => {
    await open(page, '/')
    const figure = page.locator('.text-figure').first()
    await expect(figure).toHaveCSS('font-size', '26px')
    await expect(figure).toHaveCSS('font-weight', '500')
  })
})
