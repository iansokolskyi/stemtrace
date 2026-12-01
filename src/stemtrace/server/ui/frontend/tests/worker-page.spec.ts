import { expect, type Page, test } from '@playwright/test'

import { type MockApiContext, setupMockApi } from './fixtures/mock-api'
import { createSuccessTask, type MockTask, type MockWorker } from './fixtures/mock-data'

/**
 * Tests for the Worker page (`/workers/<hostname>`): the worker's registered tasks, its recent
 * runs from `/api/tasks?hostname=`, and the facts the API knows. Mock-only.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

const HOST = 'celery@alpha'

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString()

function worker(overrides: Partial<MockWorker> = {}): MockWorker {
  return {
    hostname: HOST,
    pid: 4242,
    registered_tasks: ['app.billing.send', 'app.add'],
    status: 'online',
    registered_at: minutesAgo(180),
    last_seen: minutesAgo(2),
    ...overrides,
  }
}

function run(name: string, extra: Partial<MockTask> = {}): MockTask {
  return {
    ...createSuccessTask(name),
    hostname: HOST,
    queue: 'default',
    queue_wait_ms: 40,
    runtime_ms: 1200,
    ...extra,
  }
}

/** Opens the worker's page and waits for the refreshed workers list and the runs it shows. */
async function openWorker(page: Page, hostname = HOST): Promise<void> {
  const workers = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return /\/api\/workers$/.test(url.pathname) && !url.searchParams.has('refresh')
  })
  await page.goto(`/workers/${encodeURIComponent(hostname)}`)
  await workers
}

const panel = (page: Page, name: string) => page.getByRole('region', { name })

test.describe('Worker page', () => {
  let api: MockApiContext

  test.beforeEach(async ({ page }) => {
    api = await setupMockApi(page, { useDefaults: false })
    api.setWorkers([worker()])
  })

  test('names the worker, shows its status and links to all its executions', async ({ page }) => {
    await openWorker(page)
    await expect(page.getByRole('heading', { name: HOST, level: 1 })).toBeVisible()
    await expect(page.getByTestId('worker-status')).toHaveText('Online')
    await expect(page.getByTestId('worker-status')).toHaveAttribute('data-variant', 'quiet')
    const all = page.getByRole('link', { name: 'All executions on this worker' })
    await expect(all).toHaveAttribute('href', /\/executions\?hostname=celery(@|%40)alpha/)
    await all.click()
    await expect(page).toHaveURL(/\/executions\?.*hostname=celery(@|%40)alpha/)
  })

  test('the link to all executions carries the range the page was reached with', async ({
    page,
  }) => {
    await page.goto('/executions?range=1h')
    await page.getByRole('link', { name: /Workers/ }).click()
    await page.getByRole('link', { name: HOST }).click()
    const all = page.getByRole('link', { name: 'All executions on this worker' })
    await expect(all).toHaveAttribute('href', /range=1h/)
  })

  test('the breadcrumb reads Workers then the hostname', async ({ page }) => {
    await openWorker(page)
    const crumb = page.getByRole('navigation', { name: 'Breadcrumb' })
    await expect(crumb.getByRole('link', { name: 'Workers' })).toHaveAttribute('href', '/workers')
    // Only the last crumb is the current page; the list above it is its parent
    await expect(crumb.getByRole('link', { name: 'Workers' })).not.toHaveAttribute('aria-current')
    await expect(crumb.locator('[aria-current="page"]')).toHaveText(HOST)
  })

  test('an offline worker is loud and explains itself with when it was last seen', async ({
    page,
  }) => {
    api.setWorkers([worker({ status: 'offline', last_seen: minutesAgo(65) })])
    await openWorker(page)
    await expect(page.getByTestId('worker-status')).toHaveText('Offline')
    await expect(page.getByTestId('worker-status')).toHaveAttribute('data-variant', 'loud')
    const callout = page.getByRole('note')
    await expect(callout).toContainText('Offline')
    await expect(callout).toContainText('Last seen')
    await expect(callout).toContainText('1h ago')
  })

  test('an online worker has no offline callout', async ({ page }) => {
    await openWorker(page)
    await expect(page.getByRole('heading', { name: HOST, level: 1 })).toBeVisible()
    await expect(page.getByRole('note')).toHaveCount(0)
  })

  test('lists the registered tasks, each opening Executions for that task', async ({ page }) => {
    await openWorker(page)
    const tasks = panel(page, 'Registered tasks')
    await expect(tasks.getByText('2', { exact: true })).toBeVisible()
    const billing = tasks.getByRole('link', { name: 'app.billing.send' })
    await expect(billing).toHaveAttribute('href', /\/executions\?.*name_exact=app\.billing\.send/)
    await billing.click()
    await expect(page).toHaveURL(/name_exact=app\.billing\.send/)
  })

  test('registered tasks show a Group column only when a group has the task', async ({ page }) => {
    await openWorker(page)
    await expect(
      panel(page, 'Registered tasks').getByRole('columnheader', { name: 'Group' }),
    ).toHaveCount(0)

    api.setGroups([
      { name: 'Billing', source: 'code', tags: [], color: null, task_names: ['app.billing.send'] },
    ])
    await openWorker(page)
    const tasks = panel(page, 'Registered tasks')
    await expect(tasks.getByRole('columnheader', { name: 'Group' })).toBeVisible()
    await expect(
      tasks.getByRole('row').filter({ hasText: 'app.billing.send' }).getByRole('cell').nth(1),
    ).toHaveText('Billing')
    // A task in no group has an empty cell, not a placeholder
    await expect(
      tasks.getByRole('row').filter({ hasText: 'app.add' }).getByRole('cell').nth(1),
    ).toHaveText('')
  })

  test('a worker with no registered tasks has no empty table', async ({ page }) => {
    api.setWorkers([worker({ registered_tasks: [] })])
    await openWorker(page)
    await expect(panel(page, 'Registered tasks').getByText('No tasks')).toBeVisible()
    await expect(panel(page, 'Registered tasks').getByRole('table')).toHaveCount(0)
  })

  test('recent runs come from the tasks API for this worker only, newest 25', async ({ page }) => {
    const others = createSuccessTask('app.other')
    api.addTask({ ...others, hostname: 'celery@beta' })
    api.addTasks(Array.from({ length: 30 }, (_, i) => run(`app.job_${i}`)))
    const requests: URL[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/tasks') requests.push(url)
    })
    await openWorker(page)
    const recent = panel(page, 'Recent executions')
    await expect(recent.getByRole('row')).toHaveCount(26) // header + 25
    await expect(recent.getByRole('link', { name: 'app.other' })).toHaveCount(0)
    const mine = requests.filter((url) => url.searchParams.get('hostname') === HOST)
    expect(mine).toHaveLength(1)
    expect(mine[0].searchParams.get('limit')).toBe('25')
    expect(mine[0].searchParams.get('compact')).toBe('1')
    // No time window: the latest runs, however old
    expect(mine[0].searchParams.has('within')).toBe(false)
  })

  test('a recent run opens the Task page', async ({ page }) => {
    // A child of another task, so its ID is not its root's
    const task = run('app.billing.send', { root_id: 'root-of-another-flow' })
    api.addTask(task)
    await openWorker(page)
    const row = panel(page, 'Recent executions')
      .getByRole('link')
      .filter({ hasText: 'app.billing.send' })
    await expect(row).toHaveAttribute('href', `/tasks/${task.task_id}`)
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.task_id}$`))
  })

  test('recent runs show State, Task, Queue, Queue wait, Runtime and Started', async ({ page }) => {
    api.addTask(run('app.billing.send'))
    await openWorker(page)
    const headers = panel(page, 'Recent executions').getByRole('columnheader')
    await expect(headers).toHaveText(['State', 'Task', 'Queue', 'Queue wait', 'Runtime', 'Started'])
  })

  test('a long recent-run name takes the room the table has', async ({ page }) => {
    // Longer than the old 46ch cap (about 370 px), so the cap, not the room, set the width
    const name = 'billing.invoices.reconciliation.nightly.ledger_close_and_archive_job_run_01'
    api.addTask(run(name))
    await page.setViewportSize({ width: 1440, height: 900 })
    await openWorker(page)
    const link = panel(page, 'Recent executions').getByRole('link', { name })
    await expect(link).toBeVisible()
    const cell = link.locator('xpath=ancestor::td')
    const linkWidth = (await link.boundingBox())?.width ?? 0
    const cellWidth = (await cell.boundingBox())?.width ?? 0
    expect(cellWidth).toBeGreaterThan(400)
    // The link fills the cell (its 12 px padding each side)
    expect(linkWidth).toBeGreaterThanOrEqual(cellWidth - 24 - 1)
  })

  for (const queue of ['default', 'billing.reports.high_priority']) {
    test(`at 1280 px every recent-runs column, Started included, fits inside the panel (queue ${queue})`, async ({
      page,
    }) => {
      const name = 'billing.invoices.reconciliation.nightly.ledger_close_and_archive_job_run_01'
      api.addTask(
        run(name, { queue, queue_wait_ms: 1500, runtime_ms: 61_000, task_group: 'Billing' }),
      )
      await page.setViewportSize({ width: 1280, height: 900 })
      await openWorker(page)
      const recent = panel(page, 'Recent executions')
      await expect(recent.getByRole('link', { name })).toBeVisible()
      const clipped = await recent.evaluate((root) => {
        const scroller = root.querySelector('table')?.parentElement
        if (!scroller) return ['no table']
        const edge = scroller.getBoundingClientRect().right
        const out: string[] = []
        for (const cell of root.querySelectorAll('th, td')) {
          const box = cell.getBoundingClientRect()
          const text = (cell.textContent ?? '').trim()
          if (box.right > edge + 0.5) {
            out.push(`${text} past the panel edge by ${Math.round(box.right - edge)}px`)
          }
          // Text that the cell cuts off (the name and the queue truncate on purpose; the
          // queue's full text is its title)
          const inner = cell.querySelector('span') ?? cell
          const cutOnPurpose = cell.querySelector('a') !== null || inner.hasAttribute('title')
          if (!cutOnPurpose && inner.scrollWidth > inner.clientWidth + 0.5) {
            out.push(`${text} cut off`)
          }
        }
        return out
      })
      expect(clipped).toEqual([])
      if (queue.length > 20) {
        await expect(recent.locator(`[title="${queue}"]`)).toHaveText(queue)
      }
    })
  }

  test('at 400 px the name keeps its floor and the table scrolls inside its panel', async ({
    page,
  }) => {
    const name = 'billing.invoices.reconciliation.nightly.ledger_close_and_archive_job_run_01'
    api.addTask(run(name, { task_group: 'Billing' }))
    await page.setViewportSize({ width: 400, height: 900 })
    await openWorker(page)
    const link = panel(page, 'Recent executions').getByRole('link', { name })
    await expect(link).toBeVisible()
    const cellWidth = (await link.locator('xpath=ancestor::td').boundingBox())?.width ?? 0
    expect(cellWidth).toBeGreaterThanOrEqual(180)
    const scroll = await panel(page, 'Recent executions').evaluate((root) => {
      const scroller = root.querySelector('table')?.parentElement as HTMLElement
      const page = document.scrollingElement as HTMLElement
      return {
        inner: scroller.scrollWidth > scroller.clientWidth,
        page: page.scrollWidth > page.clientWidth,
      }
    })
    expect(scroll).toEqual({ inner: true, page: false })
  })

  test('a recent-runs column nothing has a value for is hidden', async ({ page }) => {
    api.addTask(run('app.billing.send', { queue: null, queue_wait_ms: null }))
    await openWorker(page)
    const recent = panel(page, 'Recent executions')
    await expect(recent.getByRole('columnheader', { name: 'Queue wait' })).toHaveCount(0)
    await expect(recent.getByRole('columnheader', { name: 'Queue', exact: true })).toHaveCount(0)
    await expect(recent.getByRole('columnheader', { name: 'Runtime' })).toBeVisible()
    // The Worker column is the page itself, so it never shows
    await expect(recent.getByRole('columnheader', { name: 'Worker' })).toHaveCount(0)
  })

  test('no runs says so', async ({ page }) => {
    await openWorker(page)
    await expect(panel(page, 'Recent executions').getByText('No executions')).toBeVisible()
  })

  test('details show the pid, when it started and when it was last seen, and nothing else', async ({
    page,
  }) => {
    await openWorker(page)
    const details = panel(page, 'Details')
    await expect(details.locator('dt')).toHaveText(['PID', 'Started', 'Last seen'])
    await expect(details.locator('dd')).toHaveText(['4242', /3h ago/, /2m ago/])
    for (const absent of ['Pool', 'Queues', 'Active', 'Concurrency']) {
      await expect(details.getByText(absent)).toHaveCount(0)
    }
  })

  for (const offlineSeen of ['older', 'newer'] as const) {
    test(`an online process leads over an offline one seen ${offlineSeen}, and the tasks are their union`, async ({
      page,
    }) => {
      api.setWorkers([
        worker({
          pid: 1,
          status: 'offline',
          last_seen: minutesAgo(offlineSeen === 'older' ? 300 : 0.1),
          registered_tasks: ['app.old'],
        }),
        worker({
          pid: 2,
          status: 'online',
          last_seen: minutesAgo(1),
          registered_tasks: ['app.new'],
        }),
        worker({ hostname: 'celery@beta', pid: 3 }),
      ])
      await openWorker(page)
      await expect(page.getByTestId('worker-status')).toHaveText('Online')
      await expect(page.getByRole('note')).toHaveCount(0)
      await expect(panel(page, 'Details').locator('dd').first()).toHaveText('2')
      const tasks = panel(page, 'Registered tasks')
      await expect(tasks.getByRole('link', { name: 'app.new' })).toBeVisible()
      await expect(tasks.getByRole('link', { name: 'app.old' })).toBeVisible()
    })
  }

  test('asks for the refreshed list, never the per-host route, and the badge for the stored one', async ({
    page,
  }) => {
    const requests: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (/\/api\/workers/.test(url.pathname)) requests.push(url.pathname + url.search)
    })
    await openWorker(page)
    await expect.poll(() => requests.includes('/api/workers?refresh=false')).toBe(true)
    expect(requests.filter((r) => r === '/api/workers')).toHaveLength(1)
    expect(requests.filter((r) => r.startsWith('/api/workers/'))).toEqual([])
  })

  test('an unknown hostname says so and links back to the list', async ({ page }) => {
    await openWorker(page, 'celery@nobody')
    await expect(page.getByText('No worker named celery@nobody')).toBeVisible()
    await page.getByRole('link', { name: 'Back to workers' }).click()
    await expect(page).toHaveURL(/\/workers$/)
  })

  test('says so when the workers cannot be loaded', async ({ page }) => {
    await page.route(/\/api\/workers$/, (route) => route.fulfill({ status: 500, body: 'boom' }))
    await page.goto(`/workers/${encodeURIComponent(HOST)}`)
    await expect(page.getByText(/^Couldn't load the worker\./)).toBeVisible({ timeout: 15_000 })
  })

  test('a failed background refresh keeps the page and says so', async ({ page }) => {
    await page.clock.install()
    api.addTasks([run('app.billing.send')])
    await openWorker(page)
    await expect(page.getByRole('heading', { name: HOST, level: 1 })).toBeVisible()
    await page.route(/\/api\/workers(\?|$)/, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"boom"}' }),
    )
    // The 30 s poll, then the query's three retries (1 s, 2 s and 4 s) before it reports the error
    await page.clock.runFor(40_000)
    await expect(page.getByTestId('stale-line')).toContainText(
      "Couldn't refresh. Showing data from",
    )
    await expect(page.getByRole('heading', { name: HOST, level: 1 })).toBeVisible()
    await expect(page.getByText(/^Couldn't load the worker\./)).toHaveCount(0)
  })

  test('the recent runs keep their columns when a refetch brings a value for a new one', async ({
    page,
  }) => {
    await page.clock.install()
    api.addTasks([run('app.billing.send', { queue_wait_ms: null })])
    await openWorker(page)
    const headers = panel(page, 'Recent executions').getByRole('columnheader')
    await expect(headers.filter({ hasText: 'Task' })).toBeVisible()
    await expect(headers.filter({ hasText: 'Queue wait' })).toHaveCount(0)
    api.addTasks([run('app.billing.send_again', { queue_wait_ms: 90 })])
    const refetched = page.waitForResponse((r) => /\/api\/tasks\?.*hostname=/.test(r.url()))
    await page.clock.runFor(31_000)
    await refetched
    await expect(panel(page, 'Recent executions').getByRole('row')).toHaveCount(3)
    await expect(headers.filter({ hasText: 'Queue wait' })).toHaveCount(0)
  })

  test('a nodename under a mount prefix opens', async ({ page }) => {
    await page.addInitScript(() => {
      window.__STEMTRACE_BASE__ = '/stemtrace'
    })
    await page.goto(`/stemtrace/workers/${encodeURIComponent(HOST)}`)
    await expect(page.getByRole('heading', { name: HOST, level: 1 })).toBeVisible()
  })

  test('at 400px the page does not scroll sideways', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 800 })
    api.addTasks(Array.from({ length: 5 }, (_, i) => run(`app.billing.send_${i}`)))
    await openWorker(page)
    await expect(panel(page, 'Recent executions').getByRole('row').nth(1)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400)
  })
})
