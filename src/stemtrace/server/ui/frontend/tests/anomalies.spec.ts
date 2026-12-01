import { expect, type Locator, type Page, test } from '@playwright/test'

import { type MockApiContext, setupMockApi } from './fixtures/mock-api'
import { createAnomaly, createSuccessTask, type MockAnomaly } from './fixtures/mock-data'
import { expectFilledWithToken } from './fixtures/table'

/**
 * The Anomalies page, the sidebar badge, the Executions column and the Task page callout.
 * Mock mode: the fixtures say what the server's `/api/anomalies` and the `anomaly` fields send.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

const GPU_2 = 'celery@media-gpu-2'
const GPU_1 = 'celery@media-gpu-1'
const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString()

const stuckTask = createSuccessTask('media.tasks.transcode_upload')
stuckTask.state = 'STARTED'
stuckTask.hostname = GPU_2
stuckTask.anomaly = 'stuck'
const lostTask = createSuccessTask('media.tasks.transcode_upload')
lostTask.state = 'STARTED'
lostTask.hostname = GPU_1
lostTask.anomaly = 'interrupted'

const stuck = createAnomaly('stuck', {
  task_id: stuckTask.task_id,
  name: stuckTask.name,
  since: minutesAgo(41),
  hostname: GPU_2,
  elapsed_ms: 41 * 60_000,
  threshold_ms: 66 * 60_000,
  p95_ms: 22 * 60_000,
  runtime_samples: 12,
})
const interrupted = createAnomaly('interrupted', {
  task_id: lostTask.task_id,
  name: lostTask.name,
  since: minutesAgo(38),
  hostname: GPU_1,
  evidence: 'worker_shutdown',
})
const renamed = createAnomaly('unregistered', {
  name: 'billing.tasks.sync_invoices_v2',
  since: minutesAgo(55),
  task_count: 6,
  similar_name: 'billing.tasks.sync_invoices',
})
const plainUnregistered = createAnomaly('unregistered', {
  name: 'emails.tasks.send_digest',
  since: minutesAgo(20),
})
const fleet = createAnomaly('no_workers_online', { since: minutesAgo(90), task_count: 14 })

async function open(
  page: Page,
  anomalies: MockAnomaly[] | null | 'error',
  path = '/anomalies',
): Promise<MockApiContext> {
  await page.routeWebSocket(/\/ws$/, () => {})
  const api = await setupMockApi(page, { useDefaults: false })
  api.addTasks([stuckTask, lostTask])
  api.setAnomalies(anomalies)
  await page.goto(path)
  return api
}

const items = (page: Page): Locator => page.getByTestId('anomaly-item')
const item = (page: Page, kind: string, name?: string): Locator => {
  const byKind = page.locator(`[data-testid="anomaly-item"][data-kind="${kind}"]`)
  return name ? byKind.filter({ hasText: name }) : byKind
}
const badge = (page: Page): Locator =>
  page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /Anomalies/ })

test.describe('Anomalies page', () => {
  test('each kind shows its word, its name and its explanation', async ({ page }) => {
    await open(page, [stuck, interrupted, renamed, plainUnregistered])
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Anomalies')
    // The header holds the title only: no count sentence beside it
    await expect(page.getByRole('heading', { level: 1 }).locator('xpath=..')).toHaveText(
      'Anomalies',
    )
    await expect(items(page)).toHaveCount(4)

    const stuckItem = item(page, 'stuck')
    await expect(stuckItem.locator('[data-anomaly-flag]')).toHaveText('Stuck')
    await expect(stuckItem.getByTestId('anomaly-facts').locator('> span')).toHaveText([
      'Worker media-gpu-2',
      'Running 41m',
      'Limit 1h 6m',
    ])
    await expect(stuckItem).toContainText('media.tasks.transcode_upload')
    // The age sits beside the row; the start time in UTC is its tooltip
    await expect(stuckItem.getByTestId('anomaly-age')).toHaveText(/ago$/)
    await expect(stuckItem.getByTestId('anomaly-age')).toHaveAttribute(
      'title',
      /^Since \d\d:\d\d UTC$/,
    )

    await expect(item(page, 'interrupted').locator('[data-anomaly-flag]')).toHaveText('Interrupted')
    await expect(
      item(page, 'interrupted').getByTestId('anomaly-facts').locator('> span'),
    ).toHaveText(['Worker media-gpu-1', 'Cause Shut down'])
    await expect(item(page, 'unregistered').first().locator('[data-anomaly-flag]')).toHaveText(
      'Unregistered',
    )
  })

  test('the flag is an icon block plus a word, filled with the anomaly token', async ({ page }) => {
    await open(page, [stuck])
    const flag = item(page, 'stuck').locator('[data-anomaly-flag]')
    await expect(flag.locator('svg')).toHaveCount(1)
    await expectFilledWithToken(flag.locator('span').first(), '--anomaly')
  })

  test('an unregistered name with a similar name asks if it was renamed', async ({ page }) => {
    await open(page, [renamed, plainUnregistered])
    await expect(
      item(page, 'unregistered', 'sync_invoices_v2').getByTestId('anomaly-facts').locator('> span'),
    ).toHaveText(['Pending 6 tasks', 'Similar to billing.tasks.sync_invoices'])
  })

  test('an unregistered name without a similar name has no rename hint', async ({ page }) => {
    await open(page, [renamed, plainUnregistered])
    const facts = item(page, 'unregistered', 'send_digest').getByTestId('anomaly-facts')
    await expect(facts.locator('> span')).toHaveText(['Pending 1 task'])
    await expect(facts).not.toContainText('Renamed')
  })

  test('the page has no orphaned kind', async ({ page }) => {
    await open(page, [stuck, interrupted, renamed, fleet])
    await expect(items(page)).toHaveCount(3)
    await expect(page.locator('main')).not.toContainText(/orphan/i)
  })

  test('the fleet item is one banner above the list, not a row', async ({ page }) => {
    await open(page, [stuck, renamed, fleet])
    const banner = page.getByTestId('fleet-banner')
    await expect(banner).toHaveCount(1)
    await expect(banner.getByRole('heading')).toHaveText('No workers online')
    await expect(banner).toContainText('14 tasks waiting and no worker is online to run them.')
    await expect(banner.getByTestId('anomaly-age-label')).toHaveText('Oldest')
    await expect(banner.getByTestId('anomaly-age')).toHaveText(/^1h \d+m$/)
    await expect(banner.getByTestId('anomaly-age').locator('xpath=..')).not.toContainText('ago')
    await expect(items(page)).toHaveCount(2)
    await expect(
      page.locator('[data-testid="anomaly-item"][data-kind="no_workers_online"]'),
    ).toHaveCount(0)
    const bannerBox = await banner.boundingBox()
    const firstBox = await items(page).first().boundingBox()
    expect(bannerBox?.y).toBeLessThan(firstBox?.y ?? 0)
    // The banner counts as one of the anomalies: the sidebar badge says 3
    await expect(badge(page).getByTestId('nav-badge')).toHaveText('3 anomalies')
  })

  test('with only the fleet item there is a banner and no empty state', async ({ page }) => {
    await open(page, [fleet])
    await expect(page.getByTestId('fleet-banner')).toBeVisible()
    await expect(page.getByTestId('anomalies-empty')).toHaveCount(0)
    await expect(items(page)).toHaveCount(0)
  })

  test('no anomalies shows the empty state', async ({ page }) => {
    await open(page, [])
    const empty = page.getByTestId('anomalies-empty')
    await expect(empty).toHaveText('No anomalies')
    await expect(empty.locator('svg')).toHaveCount(1)
    await expect(items(page)).toHaveCount(0)
  })

  test('a failing endpoint says so instead of showing all clear', async ({ page }) => {
    await open(page, 'error')
    await expect(page.getByTestId('notice-message')).toHaveText(
      "Couldn't load anomalies. The server answered 500.",
    )
    await expect(page.getByTestId('anomalies-empty')).toHaveCount(0)
  })

  test('a slow endpoint says so after 10 s instead of a skeleton forever', async ({ page }) => {
    test.setTimeout(40_000)
    const api = await open(page, [])
    api.setAnomalyDelay(14_000)
    await page.goto('/anomalies')
    await expect(page.getByTestId('notice-message')).toHaveText(
      "Couldn't load anomalies. The server took too long to answer.",
      { timeout: 20_000 },
    )
    await expect(page.getByTestId('anomalies-empty')).toHaveCount(0)
  })

  test('a list cut at 500 says how many there are, and the fleet banner still shows', async ({
    page,
  }) => {
    const many = Array.from({ length: 501 }, (_, i) =>
      createAnomaly('unregistered', { name: `bulk.tasks.t${i}`, since: minutesAgo(600 - i) }),
    )
    // The server sorts by `since`, oldest first; the fleet item is the newest, so it is the cut one
    await open(page, [...many, fleet])
    await expect(page.getByTestId('anomalies-truncated')).toHaveText('500 of 502')
    await expect(items(page)).toHaveCount(500)
    await expect(page.getByTestId('fleet-banner')).toContainText('14 tasks waiting')
  })

  test('the list is ordered like the server orders it: oldest first', async ({ page }) => {
    await open(page, [plainUnregistered, stuck, renamed])
    await expect(items(page)).toHaveCount(3)
    await expect(items(page).nth(0)).toContainText('sync_invoices_v2')
    await expect(items(page).nth(1)).toContainText('transcode_upload')
    await expect(items(page).nth(2)).toContainText('send_digest')
  })

  test('the fleet item missing from a cut list is fetched without asking the workers again', async ({
    page,
  }) => {
    const many = Array.from({ length: 501 }, (_, i) =>
      createAnomaly('unregistered', { name: `bulk.tasks.t${i}`, since: minutesAgo(600 - i) }),
    )
    const api = await open(page, [...many, fleet])
    await expect(page.getByTestId('fleet-banner')).toContainText('14 tasks waiting')
    const fleetAsks = api.anomalyRequests.filter(
      (u) => u.searchParams.get('kind') === 'no_workers_online',
    )
    expect(fleetAsks.length).toBeGreaterThan(0)
    expect(fleetAsks.map((u) => u.searchParams.get('refresh'))).toEqual(
      fleetAsks.map(() => 'false'),
    )
  })

  test('a failed fleet request is said, not left as a missing banner', async ({ page }) => {
    const many = Array.from({ length: 501 }, (_, i) =>
      createAnomaly('unregistered', { name: `bulk.tasks.t${i}`, since: minutesAgo(600 - i) }),
    )
    await open(page, [...many, fleet], 'about:blank')
    // Registered after the mock's own route, so it answers first
    await page.route(/\/api\/anomalies\?.*kind=no_workers_online/, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"boom"}' }),
    )
    await page.goto('/anomalies')
    await expect(page.getByTestId('notice-message')).toHaveText(
      "Couldn't load the notice that no workers are online. The server answered 500.",
    )
    await expect(page.getByTestId('fleet-banner')).toHaveCount(0)
  })

  test('a complete list has no truncation note', async ({ page }) => {
    await open(page, [stuck])
    await expect(items(page)).toHaveCount(1)
    await expect(page.getByTestId('anomalies-truncated')).toHaveCount(0)
  })
})

test.describe('Anomalies links', () => {
  test('Open task lands on the task page', async ({ page }) => {
    await open(page, [stuck])
    await item(page, 'stuck').getByRole('link', { name: 'Open task' }).click()
    await expect(page).toHaveURL(new RegExp(`/tasks/${stuckTask.task_id}$`))
  })

  test('the worker link lands on that worker page', async ({ page }) => {
    await open(page, [stuck])
    await item(page, 'stuck').getByRole('link', { name: 'Worker media-gpu-2' }).click()
    await expect(page).toHaveURL(/\/workers\/celery(@|%40)media-gpu-2$/)
  })

  test('All runs lands on Executions filtered to the exact name', async ({ page }) => {
    await open(page, [stuck])
    await item(page, 'stuck').getByRole('link', { name: 'All runs' }).click()
    await expect(page).toHaveURL(/\/executions\?.*name_exact=media\.tasks\.transcode_upload/)
  })

  test('an unregistered name links to the Registry and its runs, and has no task link', async ({
    page,
  }) => {
    await open(page, [renamed])
    const row = item(page, 'unregistered')
    await expect(row.getByRole('link', { name: 'Open task' })).toHaveCount(0)
    await expect(row.getByRole('link', { name: 'All runs' })).toHaveAttribute(
      'href',
      /name_exact=billing\.tasks\.sync_invoices_v2/,
    )
    await row.getByRole('link', { name: 'Registry' }).click()
    await expect(page).toHaveURL(/\/registry$/)
  })

  test('the fleet banner links to Workers and to the waiting tasks', async ({ page }) => {
    await open(page, [fleet])
    const banner = page.getByTestId('fleet-banner')
    await expect(banner.getByRole('link', { name: 'Waiting tasks' })).toHaveAttribute(
      'href',
      /state=PENDING/,
    )
    await banner.getByRole('link', { name: 'Workers' }).click()
    await expect(page).toHaveURL(/\/workers$/)
  })

  test('the keyboard reaches a link and Enter follows it', async ({ page }) => {
    await open(page, [stuck])
    await item(page, 'stuck').getByRole('link', { name: 'Open task' }).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/tasks/${stuckTask.task_id}$`))
  })
})

test.describe('Anomalies badge', () => {
  test('counts every item, the fleet item included', async ({ page }) => {
    await open(page, [stuck, interrupted, renamed, fleet], '/flows')
    await expect(badge(page).getByTestId('nav-badge')).toHaveText('4 anomalies')
  })

  test('is absent with no anomalies', async ({ page }) => {
    await open(page, [], '/flows')
    await expect(badge(page)).toBeVisible()
    await expect(badge(page)).toHaveText('Anomalies')
  })

  test('is absent when the server has no anomalies endpoint', async ({ page }) => {
    await open(page, null, '/flows')
    await expect(badge(page)).toHaveText('Anomalies')
  })

  test('the nav link opens the page and is marked current', async ({ page }) => {
    await open(page, [stuck], '/flows')
    await badge(page).click()
    await expect(page).toHaveURL(/\/anomalies$/)
    await expect(badge(page)).toHaveAttribute('aria-current', 'page')
  })
})

test.describe('Executions anomaly column', () => {
  test('shows the flag word on a flagged row and tints it', async ({ page }) => {
    const plain = createSuccessTask('billing.invoices.send_receipt')
    const api = await open(page, [stuck], '/executions')
    api.addTask(plain)
    await page.reload()
    await expect(page.locator('[data-column-header="anomaly"]')).toBeVisible()
    const flagged = page
      .getByRole('link')
      .filter({ has: page.locator('[data-anomaly-flag="stuck"]') })
    await expect(flagged).toHaveCount(1)
    await expect(flagged.locator('[data-anomaly-flag]')).toHaveText('Stuck')
    const unflagged = page.getByRole('link', { name: /send_receipt/ })
    const tint = (row: Locator) => row.evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(await tint(flagged)).not.toBe(await tint(unflagged))
  })

  test('a row without an anomaly has an empty cell', async ({ page }) => {
    const plain = createSuccessTask('billing.invoices.send_receipt')
    const api = await open(page, [], '/executions')
    api.addTask(plain)
    await page.reload()
    const cells = page.locator('[data-cell="anomaly"]')
    await expect(cells).toHaveCount(3)
    const texts = await cells.allTextContents()
    expect(texts.sort()).toEqual(['', 'Interrupted', 'Stuck'])
  })

  test('with no anomaly anywhere the column is left out', async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    api.addTask(createSuccessTask('billing.invoices.send_receipt'))
    await page.goto('/executions')
    await expect(page.locator('[data-column-header="state"]')).toBeVisible()
    await expect(page.locator('[data-column-header="anomaly"]')).toHaveCount(0)
  })
})

test.describe('Task page callout', () => {
  test('a stuck task with no p95 is not "longer than usual"', async ({ page }) => {
    await open(
      page,
      [{ ...stuck, p95_ms: null, runtime_samples: null }],
      `/tasks/${stuckTask.task_id}`,
    )
    await expect(page.getByTestId('anomaly-callout').getByRole('heading')).toHaveText('Stuck')
    // With no p95 there is no usual: the sentence names the limit, not a p95
    await expect(page.getByTestId('anomaly-callout')).not.toContainText('p95')
  })

  test('a stuck task shows the callout, the flag in the header and a worker link', async ({
    page,
  }) => {
    await open(page, [stuck], `/tasks/${stuckTask.task_id}`)
    const callout = page.getByTestId('anomaly-callout')
    await expect(callout.getByRole('heading')).toHaveText('Stuck')
    await expect(callout).toContainText(
      'No result seen for 41m on media-gpu-2; the limit for this task is 1h 6m (p95 22m over 12 runs).',
    )
    await expect(callout.getByTestId('anomaly-age')).toHaveAttribute(
      'title',
      /^Since \d\d:\d\d UTC$/,
    )
    // The age is its own muted slot, label and value side by side, and no part of the sentence
    const slot = callout.getByTestId('anomaly-age').locator('xpath=..')
    await expect(callout.getByTestId('anomaly-age-label')).toHaveText('Age')
    await expect(callout.getByTestId('anomaly-age')).toHaveText(/^\d+(m|h)( \d+m)?$/)
    await expect(slot).toHaveText(/^Age\d/)
    await expect(slot).not.toContainText('ago')
    await expect(slot).not.toContainText('No result seen')
    await expect(slot).toHaveCSS('white-space', 'nowrap')
    await expect(page.getByTestId('task-header').locator('[data-anomaly-flag="stuck"]')).toHaveText(
      'Stuck',
    )
    await callout.getByRole('link', { name: 'Worker media-gpu-2' }).click()
    await expect(page).toHaveURL(/\/workers\/celery(@|%40)media-gpu-2$/)
  })

  test('the callout clears while the WebSocket is live once the anomaly resolves', async ({
    page,
  }) => {
    await page.clock.install()
    const api = await open(page, [stuck], `/tasks/${stuckTask.task_id}`)
    await expect(page.getByTestId('anomaly-callout')).toBeVisible()
    api.setAnomalies([])
    await page.clock.runFor(6_000)
    await expect(page.getByTestId('anomaly-callout')).toHaveCount(0)
  })

  for (const [kind, task, anomaly] of [
    ['stuck', stuckTask, stuck],
    ['interrupted', lostTask, interrupted],
  ] as const) {
    test(`a running task that becomes ${kind} gets the callout while the WebSocket is live`, async ({
      page,
    }) => {
      await page.clock.install()
      const api = await open(page, [], `/tasks/${task.task_id}`)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(page.getByTestId('anomaly-callout')).toHaveCount(0)
      api.setAnomalies([anomaly])
      await page.clock.runFor(12_000)
      await expect(page.getByTestId('anomaly-callout')).toBeVisible()
    })
  }

  test('a finished task without an anomaly makes no polling requests while the WebSocket is live', async ({
    page,
  }) => {
    await page.clock.install()
    const done = createSuccessTask('billing.invoices.send_receipt')
    const asked: string[] = []
    page.on('request', (r) => {
      if (r.url().includes(`/api/tasks/${done.task_id}`)) asked.push(r.url())
    })
    const api = await open(page, [], '/anomalies')
    api.addTask(done)
    await page.goto(`/tasks/${done.task_id}`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const before = asked.length
    expect(before).toBeGreaterThan(0)
    await page.clock.runFor(12_000)
    expect(asked.length).toBe(before)
  })

  test('an interrupted task names the stopped worker', async ({ page }) => {
    await open(page, [interrupted], `/tasks/${lostTask.task_id}`)
    const callout = page.getByTestId('anomaly-callout')
    await expect(callout.getByRole('heading')).toHaveText('Interrupted')
    await expect(callout).toContainText('media-gpu-1 shut down while this task was running')
  })

  test('an unregistered task links to the Registry', async ({ page }) => {
    const pending = createSuccessTask('billing.tasks.sync_invoices_v2')
    pending.state = 'PENDING'
    pending.anomaly = 'unregistered'
    pending.anomaly_detail = renamed
    expect(renamed.task_id).toBeNull()
    const api = await open(page, [renamed], '/anomalies')
    api.addTask(pending)
    await page.goto(`/tasks/${pending.task_id}`)
    const callout = page.getByTestId('anomaly-callout')
    await expect(callout.getByRole('heading')).toHaveText('Unregistered')
    await expect(callout).toContainText('Similar to billing.tasks.sync_invoices.')
    await expect(callout).not.toContainText('renamed')
    await callout.getByRole('link', { name: 'Registry' }).click()
    await expect(page).toHaveURL(/\/registry$/)
  })

  test('a task without an anomaly has no callout', async ({ page }) => {
    const plain = createSuccessTask('billing.invoices.send_receipt')
    const api = await open(page, [], '/anomalies')
    api.addTask(plain)
    await page.goto(`/tasks/${plain.task_id}`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByTestId('anomaly-callout')).toHaveCount(0)
    await expect(page.locator('[data-anomaly-flag]')).toHaveCount(0)
  })
})

test.describe('Anomalies requests', () => {
  const requests = (api: MockApiContext): URL[] => api.anomalyRequests

  test('the sidebar badge and the page both ask the workers', async ({ page }) => {
    const api = await open(page, [stuck], '/flows')
    await expect(badge(page).getByTestId('nav-badge')).toHaveText('1 anomaly')
    expect(requests(api).map((u) => u.searchParams.get('refresh'))).toEqual([null])
    // Client-side navigation: the only new request is the list's own
    await badge(page).click()
    await expect(items(page)).toHaveCount(1)
    expect(requests(api).map((u) => u.searchParams.get('refresh'))).toEqual([null, null])
    expect(requests(api)[1].searchParams.get('limit')).not.toBeNull()
  })

  test('polling continues every 30 s', async ({ page }) => {
    await page.clock.install()
    const api = await open(page, [stuck], '/flows')
    await expect(badge(page).getByTestId('nav-badge')).toHaveText('1 anomaly')
    await page.clock.runFor(95_000)
    await expect.poll(() => requests(api).length).toBeGreaterThanOrEqual(4)
  })

  test('a 404 stops the polling', async ({ page }) => {
    await page.clock.install()
    const api = await open(page, null, '/flows')
    await expect.poll(() => requests(api).length).toBe(1)
    await page.clock.runFor(95_000)
    await page.waitForTimeout(500)
    expect(requests(api)).toHaveLength(1)
  })
})

const LONG_HOST = 'celery@ip-10-0-12-34.eu-central-1.compute.internal'

test.describe('Anomalies at narrow widths', () => {
  for (const width of [360, 400]) {
    test(`a long hostname does not overflow the page at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const longStuck = { ...stuck, hostname: LONG_HOST }
      const longLost = { ...interrupted, hostname: LONG_HOST }
      // The task is shared by every test in this worker: put its host back, pass or fail
      stuckTask.hostname = LONG_HOST
      try {
        await open(page, [longStuck, longLost, fleet])
        await expect(items(page)).toHaveCount(2)
        await expect(item(page, 'stuck').getByRole('link', { name: /Worker/ })).toBeVisible()
        const overflow = () =>
          page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        expect(await overflow()).toBeLessThanOrEqual(0)

        await page.goto(`/tasks/${stuckTask.task_id}`)
        await expect(page.getByTestId('anomaly-callout')).toBeVisible()
        expect(await overflow()).toBeLessThanOrEqual(0)
      } finally {
        stuckTask.hostname = GPU_2
      }
    })
  }
})
