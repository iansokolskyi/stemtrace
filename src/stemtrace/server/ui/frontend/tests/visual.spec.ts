import { expect, type Page, test } from '@playwright/test'

import { reallocationFlow, serveFlow } from './fixtures/flow-graphs'
import { flowListRoots, type ListRoot, serveList } from './fixtures/flows-list'
import { type MockApiContext, setupMockApi } from './fixtures/mock-api'
import {
  createAnomaly,
  createFailedTask,
  createMockEvent,
  createRegistryEntry,
  createSuccessTask,
  createTaskStats,
  type MockRegisteredTask,
  type MockTask,
  type MockWorker,
} from './fixtures/mock-data'
import { mockOverview, spikeScenario, spikeTasks } from './fixtures/overview'
import { emptySummaryEndpoints, failSummaryEndpoints } from './fixtures/overview-states'
import { threeRuns } from './fixtures/timeline'

/**
 * Visual snapshots of the Signal box frame. Runs only in the `visual` project (PW_VISUAL=1),
 * inside the pinned Playwright image, so font rendering matches the stored baselines:
 *   npm run test:visual          # compare
 *   npm run test:visual:update   # regenerate after an intended change, then review each PNG
 */

type Theme = 'light' | 'dark'

/** Fixed clock, stored theme, viewport, fonts loaded, network idle; then compare. */
async function snapshot(
  page: Page,
  name: string,
  {
    theme,
    width,
    height = 900,
    path,
  }: { theme: Theme; width: number; height?: number; path: string },
): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-10-17T12:00:00Z'))
  await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
  await page.setViewportSize({ width, height })
  await page.goto(path)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true })
}

/** The sidebar's broker label, groups with a failure rate (one above 1%) and tags. */
function withBrokerAndGroups(api: MockApiContext): void {
  api.setBroker('redis')
  api.setGroups([
    { name: 'Billing', source: 'code', tags: ['critical', 'money'], color: null, task_names: [] },
    { name: 'Search', source: 'code', tags: ['nightly'], color: null, task_names: [] },
    { name: 'Email', source: 'auto', tags: [], color: null, task_names: [] },
  ])
  api.setGroupStats({
    Billing: { SUCCESS: [90], FAILURE: [10] },
    Search: { SUCCESS: [200] },
  })
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    test(`frame on workers, ${theme}, ${width}px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page)
      withBrokerAndGroups(api)
      await snapshot(page, `frame-${theme}-${width}`, { theme, width, path: '/workers' })
    })
  }
}

test('drawer open at 400px, dark', async ({ page }) => {
  await page.routeWebSocket(/\/ws$/, () => {})
  const api = await setupMockApi(page)
  withBrokerAndGroups(api)
  await page.addInitScript(() => localStorage.setItem('stemtrace-theme', 'dark'))
  await page.setViewportSize({ width: 400, height: 900 })
  await page.clock.setFixedTime(new Date('2026-10-17T12:00:00Z'))
  await page.goto('/workers')
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await expect(page.getByRole('complementary', { name: 'Primary navigation' })).toBeInViewport({
    ratio: 1,
  })
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('drawer-dark-400.png')
})

/**
 * A fixed set of runs for the Executions snapshots: every state, with and without the optional
 * fields, listed newest first against the fixed clock (2026-10-17T12:00:00Z).
 */
function executionRuns(): MockTask[] {
  const minutesAgo = (minutes: number) =>
    new Date(Date.parse('2026-10-17T12:00:00Z') - minutes * 60_000).toISOString()
  const run = (
    task: MockTask,
    minutes: number,
    fields: Partial<MockTask> & { state?: string },
  ): MockTask => {
    // Started (first_seen) is the last update minus the queue wait and the runtime.
    const spentMs = (fields.queue_wait_ms ?? 0) + (fields.runtime_ms ?? 0)
    const started = minutesAgo(minutes + spentMs / 60_000)
    return Object.assign(task, { first_seen: started, last_updated: minutesAgo(minutes) }, fields)
  }
  const group = 'Billing'
  const host = 'celery@worker-billing-1'
  return [
    run(createSuccessTask('billing.invoices.send_receipt'), 0.2, {
      task_group: group,
      hostname: host,
      queue: 'invoices',
      queue_wait_ms: 42,
      runtime_ms: 380,
    }),
    run(
      createFailedTask('billing.payments.capture_payment', 'GatewayTimeout: no answer', 'tb'),
      2,
      {
        task_group: group,
        hostname: host,
        queue: 'payments',
        queue_wait_ms: 1800,
        runtime_ms: 30_000,
      },
    ),
    run(createSuccessTask('billing.payments.capture_payment'), 3, {
      state: 'RETRY',
      task_group: group,
      hostname: 'celery@worker-billing-2',
      queue: 'payments',
      queue_wait_ms: 90,
      // The API reports no runtime until a run is terminal
      runtime_ms: null,
    }),
    run(createSuccessTask('search.index.rebuild_product_index_for_catalog_import'), 5, {
      state: 'STARTED',
      task_group: 'Search',
      hostname: 'celery@worker-search-1',
      queue: 'index',
      queue_wait_ms: 15,
    }),
    run(createSuccessTask('emails.send_digest'), 9, {
      state: 'PENDING',
      task_group: 'Email',
      queue: 'default',
    }),
    run(createSuccessTask('emails.send_digest'), 14, {
      task_group: 'Email',
      hostname: 'celery@worker-email-1',
      queue: 'default',
      queue_wait_ms: 130_000,
      runtime_ms: 125_000,
    }),
    run(createSuccessTask('app.cleanup'), 90, { hostname: host, runtime_ms: 12 }),
    run(createSuccessTask('billing.invoices.send_receipt'), 200, {
      task_group: group,
      hostname: host,
      queue: 'invoices',
      queue_wait_ms: 55,
      runtime_ms: 410,
    }),
  ]
}

for (const theme of ['light', 'dark'] as const) {
  for (const density of ['comfortable', 'compact'] as const) {
    test(`executions, ${theme}, ${density}, 1280px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      api.addTasks(executionRuns())
      api.setGroups([
        { name: 'Billing', source: 'code', tags: ['money'], color: null, task_names: [] },
        { name: 'Email', source: 'code', tags: [], color: null, task_names: [] },
        { name: 'Search', source: 'auto', tags: [], color: null, task_names: [] },
      ])
      await page.addInitScript((d) => localStorage.setItem('stemtrace-density', d), density)
      await snapshot(page, `executions-${theme}-${density}-1280`, {
        theme,
        width: 1280,
        // A time chip that doesn't change which rows the mock lists
        path: '/executions?from_date=2026-10-17&to_date=2026-10-17',
      })
    })
  }
}

/** Workers against the fixed clock (2026-10-17T12:00:00Z): three online, one offline for an hour. */
function visualWorkers(): MockWorker[] {
  const at = (minutes: number) =>
    new Date(Date.parse('2026-10-17T12:00:00Z') - minutes * 60_000).toISOString()
  const worker = (hostname: string, pid: number, tasks: string[], seen: number, up: number) => ({
    hostname,
    pid,
    registered_tasks: tasks,
    status: 'online' as const,
    registered_at: at(up),
    last_seen: at(seen),
  })
  return [
    worker(
      'celery@worker-billing-1',
      4101,
      [
        'billing.invoices.send_receipt',
        'billing.payments.capture_payment',
        'billing.payments.refund_payment',
        'billing.reports.monthly_statement',
        'app.cleanup',
      ],
      0.2,
      3 * 24 * 60,
    ),
    worker('celery@worker-billing-2', 4102, ['billing.payments.capture_payment'], 0.5, 3 * 24 * 60),
    worker('celery@worker-email-1', 4103, ['emails.send_digest', 'emails.send_welcome'], 1, 600),
    {
      ...worker(
        'celery@worker-search-1',
        4104,
        ['search.index.rebuild_product_index_for_catalog_import', 'search.index.reindex_one'],
        62,
        1500,
      ),
      status: 'offline' as const,
    },
  ]
}

const WORKER_GROUPS = [
  {
    name: 'Billing',
    source: 'code' as const,
    tags: ['money'],
    color: null,
    task_names: [
      'billing.invoices.send_receipt',
      'billing.payments.capture_payment',
      'billing.payments.refund_payment',
      'billing.reports.monthly_statement',
    ],
  },
  {
    name: 'Email',
    source: 'code' as const,
    tags: [],
    color: null,
    task_names: ['emails.send_digest'],
  },
  {
    name: 'Search',
    source: 'auto' as const,
    tags: [],
    color: null,
    task_names: ['search.index.rebuild_product_index_for_catalog_import'],
  },
]

for (const theme of ['light', 'dark'] as const) {
  test(`workers list, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    api.setWorkers(visualWorkers())
    await snapshot(page, `workers-${theme}-1280`, { theme, width: 1280, path: '/workers' })
  })

  for (const [kind, hostname] of [
    ['online', 'celery@worker-billing-1'],
    ['offline', 'celery@worker-search-1'],
  ] as const) {
    test(`worker page, ${kind}, ${theme}, 1280px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      api.setWorkers(visualWorkers())
      api.setGroups(WORKER_GROUPS)
      api.addTasks(executionRuns())
      await snapshot(page, `worker-${kind}-${theme}-1280`, {
        theme,
        width: 1280,
        path: `/workers/${encodeURIComponent(hostname)}`,
      })
    })
  }
}

/** A registry against the fixed clock: active, never run, and one no worker registers. */
function visualRegistry(): MockRegisteredTask[] {
  const at = (minutes: number) =>
    new Date(Date.parse('2026-10-17T12:00:00Z') - minutes * 60_000).toISOString()
  const task = (
    name: string,
    task_group: string,
    status: MockRegisteredTask['status'],
    runs: number,
    lastRun: number | null,
    registeredBy: string[],
  ): MockRegisteredTask => ({
    name,
    task_group,
    status,
    signature: null,
    docstring: null,
    module: name.split('.').slice(0, -1).join('.'),
    bound: false,
    execution_count: runs,
    registered_by: registeredBy,
    last_run: lastRun === null ? null : at(lastRun),
  })
  const billing = ['celery@worker-billing-1', 'celery@worker-billing-2']
  return [
    task('billing.invoices.send_receipt', 'billing', 'active', 1204, 0.5, billing),
    task('billing.payments.capture_payment', 'billing', 'active', 86, 12, billing),
    task('billing.tasks.sync_invoices_v2', 'billing', 'not_registered', 6, 10, []),
    task('emails.send_digest', 'emails', 'active', 31, 125, ['celery@worker-email-1']),
    task('emails.send_weekly_report', 'emails', 'never_run', 0, null, ['celery@worker-email-1']),
    task('app.cleanup', 'ungrouped', 'active', 4, 60 * 7, ['celery@worker-billing-1']),
  ]
}

/** The Registry's 6 h stats: one row loud, one with nothing in the window, one name with no row. */
function visualRegistryStats() {
  return [
    createTaskStats('billing.invoices.send_receipt', 1204, 4, [90, 120, 180, 240, 900, 2400]),
    createTaskStats('billing.payments.capture_payment', 86, 9, [800, 1200, 1500, 4100, 61_000]),
    createTaskStats('billing.tasks.sync_invoices_v2', 6, 0, [300, 450, 520]),
    createTaskStats('emails.send_digest', 31, 1, [2100, 3300, 9800, 125_000]),
    createTaskStats('app.cleanup', 0, 0),
  ]
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    test(`registry, ${theme}, ${width}px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      api.setRegistry(visualRegistry())
      api.setTaskStats(visualRegistryStats())
      await snapshot(page, `registry-${theme}-${width}`, { theme, width, path: '/registry' })
    })
  }
}

/**
 * Two task pages with every field filled and fixed IDs and times (the pages show both), against
 * the fixed clock: one that failed after a retry, one that is retrying now.
 */
function taskPageRuns(): { failed: MockTask; retrying: MockTask; child: MockTask } {
  const at = (seconds: number) =>
    new Date(Date.parse('2026-10-17T11:58:00Z') + seconds * 1000).toISOString()
  const common = {
    hostname: 'celery@worker-billing-1',
    queue: 'payments',
    routing_key: 'payments.capture',
    task_group: 'Billing',
    tags: ['money'],
  }

  const failed = createFailedTask(
    'billing.payments.capture_payment',
    'GatewayTimeout: no answer from gateway after 30s',
    'Traceback (most recent call last):\n  File "billing/payments.py", line 88, in capture_payment\n    gateway.charge(order)\nGatewayTimeout: no answer from gateway after 30s',
  )
  failed.task_id = 'f41ed000-0000-4000-8000-000000000001'
  const { task_id, name } = failed
  const child = createSuccessTask('billing.payments.notify_customer')
  child.task_id = 'c41ed000-0000-4000-8000-000000000002'
  child.events = []
  Object.assign(failed, common, {
    root_id: task_id,
    children: [child.task_id],
    queue_wait_ms: 1800,
    // Two runs of 30 s each: the API reports the last run and all of them
    runtime_ms: 30_000,
    total_runtime_ms: 60_000,
    first_seen: at(0),
    last_updated: at(70),
    duration_ms: 70_000,
    eta: at(-5),
  })
  failed.events = [
    createMockEvent(task_id, name, 'PENDING', { timestamp: at(0), root_id: task_id, args: [4821] }),
    createMockEvent(task_id, name, 'STARTED', {
      timestamp: at(2),
      root_id: task_id,
      retries: 0,
      kwargs: { currency: 'EUR', api_key: '••••••••' },
    }),
    createMockEvent(task_id, name, 'RETRY', {
      timestamp: at(32),
      root_id: task_id,
      retries: 0,
      exception: 'GatewayTimeout: no answer from gateway after 30s',
      traceback: 'Traceback ...',
      output: 'INFO payments.capture attempt 1\nWARNING gateway slow',
    }),
    createMockEvent(task_id, name, 'STARTED', { timestamp: at(40), root_id: task_id, retries: 1 }),
    createMockEvent(task_id, name, 'FAILURE', {
      timestamp: at(70),
      root_id: task_id,
      retries: 1,
      exception: 'GatewayTimeout: no answer from gateway after 30s',
      traceback:
        'Traceback (most recent call last):\n  File "billing/payments.py", line 88, in capture_payment\n    gateway.charge(order)\nGatewayTimeout: no answer from gateway after 30s',
      output: 'INFO payments.capture attempt 2\nERROR gateway timed out, giving up',
    }),
  ]

  const retrying = createSuccessTask('emails.send_digest')
  retrying.task_id = 'e41ed000-0000-4000-8000-000000000003'
  const rid = retrying.task_id
  Object.assign(retrying, common, {
    state: 'RETRY',
    root_id: rid,
    hostname: 'celery@worker-email-1',
    queue: 'default',
    routing_key: 'default',
    task_group: 'Email',
    tags: [],
    queue_wait_ms: 130_000,
    // A task that is retrying has not finished, so the API has no runtime yet (only its queue wait)
    runtime_ms: null,
    total_runtime_ms: null,
    first_seen: at(0),
    last_updated: at(140),
    duration_ms: 140_000,
  })
  retrying.events = [
    createMockEvent(rid, retrying.name, 'PENDING', { timestamp: at(0), root_id: rid }),
    createMockEvent(rid, retrying.name, 'STARTED', {
      timestamp: at(130),
      root_id: rid,
      retries: 0,
      args: ['weekly'],
    }),
    createMockEvent(rid, retrying.name, 'RETRY', {
      timestamp: at(140),
      root_id: rid,
      retries: 0,
      exception: 'SMTPServerDisconnected: connection unexpectedly closed',
      traceback: 'Traceback ...',
      output: 'INFO emails.digest rendering 1204 recipients\nWARNING smtp reconnecting',
    }),
  ]
  return { failed, retrying, child }
}

for (const theme of ['light', 'dark'] as const) {
  for (const kind of ['failed', 'retrying'] as const) {
    test(`task page, ${kind}, ${theme}, 1280px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      const runs = taskPageRuns()
      api.addTasks([runs[kind], runs.child])
      await snapshot(page, `task-${kind}-${theme}-1280`, {
        theme,
        width: 1280,
        // Taller than the page, so the dev-only router badge at the viewport's corner sits below it
        height: 1240,
        path: `/tasks/${runs[kind].task_id}`,
      })
    })
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`executions, empty result, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    withBrokerAndGroups(api)
    await snapshot(page, `executions-empty-${theme}-1280`, {
      theme,
      width: 1280,
      path: '/executions?state=FAILURE&queue=payments',
    })
  })
}

// The Executions page in its Timeline view: success, failure and a retried run on one UTC axis.
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    test(`executions timeline, ${theme}, ${width}px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      withBrokerAndGroups(api)
      api.addTasks(threeRuns())
      await snapshot(page, `executions-timeline-${theme}-${width}`, {
        theme,
        width,
        path: '/executions?view=timeline',
      })
    })
  }
}

// The Flow page while its graph loads (the request never answers) and after it fails.
for (const theme of ['light', 'dark'] as const) {
  test(`flow loading, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    withBrokerAndGroups(api)
    await page.route(/\/api\/graphs\/[^/?]+(\?.*)?$/, () => {})
    await page.clock.setFixedTime(new Date('2026-10-17T12:00:00Z'))
    await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/flows/abc')
    await expect(page.getByTestId('flow-skeleton')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await expect(page).toHaveScreenshot(`flow-loading-${theme}-1280.png`, { fullPage: true })
  })

  test(`flow error, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    withBrokerAndGroups(api)
    await page.clock.setFixedTime(new Date('2026-10-17T12:00:00Z'))
    await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route(/\/api\/graphs\/abc/, (route) => route.fulfill({ status: 500, body: 'boom' }))
    await page.goto('/flows/abc')
    // The box shows from the first failed attempt
    await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible({
      timeout: 20_000,
    })
    await page.evaluate(() => document.fonts.ready)
    await expect(page).toHaveScreenshot(`flow-error-${theme}-1280.png`, { fullPage: true })
  })
}

// The shared notice and skeleton on list pages: Workers and Executions fail, Executions loads.
const LIST_STATES = [
  { name: 'workers', path: '/workers', api: /\/api\/workers$/ },
  { name: 'executions', path: '/executions', api: /\/api\/tasks(\?|$)/ },
] as const
for (const theme of ['light', 'dark'] as const) {
  for (const state of LIST_STATES) {
    test(`${state.name} error, ${theme}, 1280px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      withBrokerAndGroups(api)
      await page.route(state.api, (route) => route.fulfill({ status: 500, body: 'boom' }))
      await page.clock.setFixedTime(new Date('2026-10-17T12:00:00Z'))
      await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(state.path)
      // The query retries three times before it gives up
      await expect(page.getByTestId('notice')).toBeVisible({ timeout: 20_000 })
      // Past the client's retries: the button reads Retry again
      await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible({
        timeout: 20_000,
      })
      await page.evaluate(() => document.fonts.ready)
      await expect(page).toHaveScreenshot(`${state.name}-error-${theme}-1280.png`, {
        fullPage: true,
      })
    })
  }

  test(`executions loading, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    withBrokerAndGroups(api)
    await page.route(/\/api\/tasks(\?|$)/, () => {})
    await page.clock.setFixedTime(new Date('2026-10-17T12:00:00Z'))
    await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/executions')
    await expect(page.getByTestId('skeleton')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await expect(page).toHaveScreenshot(`executions-loading-${theme}-1280.png`, {
      fullPage: true,
    })
  })
}

// The Flows list: every kind of row (failed chord with a callback that did not run, success,
// running, and a root the server has no summary for), against the fixed clock.
for (const theme of ['light', 'dark'] as const) {
  test(`flows, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    api.addTasks(flowListRoots())
    await snapshot(page, `flows-${theme}-1280`, { theme, width: 1280, path: '/flows' })
  })
}

// The Flows list titles: a chord with a shared name, a group of mixed names, an empty group and a
// task root, then a long name at 400 px. A container root is named `chord` or `group`, as a real
// server sends it.
const TITLE_ROOTS: ListRoot[] = [
  {
    id: 'r1',
    name: 'chord',
    type: 'CHORD',
    members: { member_count: 12, member_name: 'fetch' },
  },
  {
    id: 'r2',
    name: 'group',
    type: 'GROUP',
    members: { member_count: 2, member_name: null },
  },
  {
    id: 'r3',
    name: 'group',
    type: 'GROUP',
    members: { member_count: 0, member_name: null },
  },
  { id: 'r4', name: 'reports.digest.build_digest', type: 'TASK' },
  {
    id: 'r5',
    name: 'chord',
    type: 'CHORD',
    members: { member_count: 7, member_name: 'process_the_very_long_named_member_task_for_ever' },
  },
]
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    test(`flows titles, ${theme}, ${width}px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      await setupMockApi(page, { useDefaults: false })
      await serveList(page, () => TITLE_ROOTS)
      await snapshot(page, `flows-titles-${theme}-${width}`, { theme, width, path: '/flows' })
    })
  }
}

// The Flow page: a chord of 48 whose third header failed (so its callback did not run), the
// failed header chosen on open, the rest collapsed behind "+45 more", and the Timeline below
// with the critical path through "+45 more" and the dotted not-run row.
for (const theme of ['light', 'dark'] as const) {
  test(`flow with a failed chord header, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    await setupMockApi(page, { useDefaults: false })
    const flow = reallocationFlow()
    await serveFlow(page, flow, {
      p2: {
        exception: 'PartnerAPIError: 503 Service Unavailable',
        kwargs: { partner_id: 'globex', period: '2026-10-16', api_key: '********' },
      },
    })
    await snapshot(page, `flow-failed-chord-${theme}-1280`, {
      theme,
      width: 1280,
      // Taller than the page, so the dev-only router badge at the viewport's corner sits below it
      height: 1000,
      path: `/flows/${flow.root_id}`,
    })
  })
}

// The command palette, open over Executions with a query that matches a name, a flow and a worker.
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    test(`command palette, ${theme}, ${width}px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      // Different times, so no two rows of the palette carry the same "ago"
      const reconcile = createSuccessTask('shop.orders.reconcile', 1)
      const receipt = createFailedTask('shop.mail.send_receipt', 'SmtpError: refused', 'Traceback')
      reconcile.last_updated = '2026-10-17T11:55:00Z'
      receipt.last_updated = '2026-10-17T09:30:00Z'
      api.addTasks([reconcile, receipt])
      api.setRegistry([
        createRegistryEntry('shop.orders.reconcile', 4),
        createRegistryEntry('shop.mail.send_receipt', 2),
        { ...createRegistryEntry('shop.legacy.purge', 0), status: 'not_registered' },
      ])
      api.setWorkers([
        {
          hostname: 'celery@receipts-1',
          pid: 100,
          registered_tasks: ['shop.mail.send_receipt'],
          status: 'online',
          registered_at: '2026-10-17T10:00:00Z',
          last_seen: '2026-10-17T11:59:00Z',
        },
      ])
      await page.clock.setFixedTime(new Date('2026-10-17T12:00:00Z'))
      await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
      await page.setViewportSize({ width, height: 700 })
      await page.goto('/executions')
      await page.waitForLoadState('networkidle')
      await page.evaluate(() => document.fonts.ready)
      await page.keyboard.press('Control+k')
      await page.keyboard.type('rec')
      await expect(page.getByRole('option')).not.toHaveCount(0)
      await expect(page).toHaveScreenshot(`palette-${theme}-${width}.png`)
    })
  }
}

// The Overview, and its triage panel (the failing ValueError group, then one of its runs).
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    for (const panel of [false, true]) {
      test(`overview${panel ? ' with the triage panel' : ''}, ${theme}, ${width}px`, async ({
        page,
      }) => {
        await page.routeWebSocket(/\/ws$/, () => {})
        const now = new Date('2026-10-17T12:00:00Z')
        const api = await setupMockApi(page, { useDefaults: false })
        const scenario = spikeScenario(now.getTime())
        const { tasks, failedId } = spikeTasks(scenario)
        api.addTasks(tasks)
        api.setBroker('redis')
        api.setWorkers([
          {
            hostname: 'celery@billing-1',
            pid: 100,
            registered_tasks: ['tests.flow.step_1', 'tests.flow.step_2'],
            status: 'online',
            registered_at: '2026-10-17T09:00:00Z',
            last_seen: '2026-10-17T11:59:00Z',
            pool: 'prefork',
            concurrency: 8,
            active: 3,
          },
          {
            hostname: 'celery@billing-2',
            pid: 101,
            registered_tasks: ['tests.flow.step_1'],
            status: 'offline',
            registered_at: '2026-10-17T08:00:00Z',
            last_seen: '2026-10-17T10:55:00Z',
            pool: 'prefork',
            concurrency: 8,
            active: null,
          },
          // Online with pool info but no live count: keeps its seen line, pool line below
          {
            hostname: 'celery@billing-3',
            pid: 102,
            registered_tasks: ['tests.flow.step_1'],
            status: 'online',
            registered_at: '2026-10-17T09:30:00Z',
            last_seen: '2026-10-17T11:58:00Z',
            pool: 'prefork',
            concurrency: 4,
            active: null,
          },
        ])
        await mockOverview(page, scenario)
        await page.clock.setFixedTime(now)
        await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
        await page.setViewportSize({ width, height: 900 })
        await page.goto(panel ? '/?panel=exception%3AValueError' : '/')
        await page.waitForLoadState('networkidle')
        await page.evaluate(() => document.fonts.ready)
        if (panel) {
          await expect(page.getByTestId('panel-run')).toHaveCount(1)
          await page.getByTestId('panel-run').getByRole('button').click()
          await expect(page.getByRole('link', { name: 'Open flow' })).toBeVisible()
          await expect(page.getByTestId('triage-panel')).toContainText(failedId)
        } else {
          await expect(page.getByTestId('chart-bar')).toHaveCount(12)
        }
        await expect(page).toHaveScreenshot(
          `overview${panel ? '-panel' : ''}-${theme}-${width}.png`,
          { fullPage: !panel },
        )
      })
    }
  }
}

// The Overview when its first requests fail, when the server holds nothing yet, and when a
// refresh fails after data loaded (G3, readings O1-O6).
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    for (const state of ['error', 'empty', 'stale'] as const) {
      test(`overview ${state}, ${theme}, ${width}px`, async ({ page }) => {
        await page.routeWebSocket(/\/ws$/, () => {})
        const now = new Date('2026-10-17T12:00:00Z')
        const api = await setupMockApi(page, { useDefaults: false })
        api.setBroker('redis')
        const scenario = spikeScenario(now.getTime())
        const { tasks } = spikeTasks(scenario)
        api.addTasks(tasks)
        await mockOverview(page, scenario)
        if (state === 'error') await failSummaryEndpoints(page)
        if (state === 'empty') await emptySummaryEndpoints(page)
        // Stale needs time to move on (a poll, then its retries); the others only a fixed one
        if (state === 'stale') await page.clock.install({ time: now })
        else await page.clock.setFixedTime(now)
        await page.addInitScript((t) => localStorage.setItem('stemtrace-theme', t), theme)
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/')
        await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
        if (state === 'error') {
          // A first load is retried 3 times (1 s, 2 s, 4 s) before its box shows
          await expect(page.getByRole('alert')).toHaveCount(5, { timeout: 20_000 })
          // The boxes read "Retrying…" while the retries run; the baseline is after them
          await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(5, {
            timeout: 20_000,
          })
        } else if (state === 'empty') {
          await expect(page.getByTestId('workers-tile')).toContainText('No workers')
        } else {
          await expect(page.getByTestId('chart-bar')).toHaveCount(12)
          await failSummaryEndpoints(page)
          // 1 s steps: each retry timer must exist before the clock passes it
          const stale = page.getByRole('status').filter({ hasText: "Couldn't refresh." })
          for (let step = 0; step < 60 && (await stale.count()) === 0; step++) {
            await page.clock.runFor(1_000)
            await page.waitForTimeout(40)
          }
          await expect(
            page.getByRole('status').filter({ hasText: "Couldn't refresh." }),
          ).toBeVisible({ timeout: 20_000 })
        }
        await page.waitForLoadState('networkidle')
        await page.evaluate(() => document.fonts.ready)
        await expect(page).toHaveScreenshot(`overview-${state}-${theme}-${width}.png`, {
          fullPage: true,
        })
      })
    }
  }
}

/** Anomalies against the fixed clock: one of each kind, a rename hint and the fleet banner. */
function visualAnomalies() {
  const ago = (minutes: number) =>
    new Date(Date.parse('2026-10-17T12:00:00Z') - minutes * 60_000).toISOString()
  const stuckRun = createSuccessTask('media.tasks.transcode_upload')
  // A fixed id: the task page shows it, so a random one would change the baseline
  stuckRun.task_id = '5f1c0a3e-7b2d-4c19-9a40-3d8e6b1f0a01'
  Object.assign(stuckRun, { state: 'STARTED', hostname: 'celery@media-gpu-2', anomaly: 'stuck' })
  const lostRun = createSuccessTask('media.tasks.transcode_upload')
  lostRun.task_id = '5f1c0a3e-7b2d-4c19-9a40-3d8e6b1f0a02'
  Object.assign(lostRun, {
    state: 'STARTED',
    hostname: 'celery@media-gpu-1',
    anomaly: 'interrupted',
  })
  for (const [run, minutes] of [
    [stuckRun, 41],
    [lostRun, 38],
  ] as const) {
    run.events = [
      createMockEvent(run.task_id, run.name, 'PENDING', { timestamp: ago(minutes + 1) }),
      createMockEvent(run.task_id, run.name, 'STARTED', { timestamp: ago(minutes) }),
    ]
    Object.assign(run, {
      first_seen: ago(minutes + 1),
      last_updated: ago(minutes),
      duration_ms: null,
      queue_wait_ms: 60_000,
      runtime_ms: null,
      total_runtime_ms: null,
    })
  }
  const items = [
    createAnomaly('no_workers_online', { since: ago(95), task_count: 14 }),
    createAnomaly('unregistered', {
      name: 'billing.tasks.sync_invoices_v2',
      since: ago(55),
      task_count: 6,
      similar_name: 'billing.tasks.sync_invoices',
    }),
    createAnomaly('stuck', {
      task_id: stuckRun.task_id,
      name: stuckRun.name,
      since: ago(41),
      hostname: 'celery@media-gpu-2',
      elapsed_ms: 41 * 60_000,
      threshold_ms: 66 * 60_000,
      p95_ms: 22 * 60_000,
      runtime_samples: 12,
    }),
    createAnomaly('interrupted', {
      task_id: lostRun.task_id,
      name: lostRun.name,
      since: ago(38),
      hostname: 'celery@media-gpu-1',
      evidence: 'worker_shutdown',
    }),
  ]
  return { items, stuckRun, lostRun }
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 400]) {
    test(`anomalies, ${theme}, ${width}px`, async ({ page }) => {
      await page.routeWebSocket(/\/ws$/, () => {})
      const api = await setupMockApi(page, { useDefaults: false })
      const { items, stuckRun, lostRun } = visualAnomalies()
      api.addTasks([stuckRun, lostRun])
      api.setAnomalies(items)
      await snapshot(page, `anomalies-${theme}-${width}`, { theme, width, path: '/anomalies' })
    })
  }

  test(`anomalies empty, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    await setupMockApi(page, { useDefaults: false })
    await snapshot(page, `anomalies-empty-${theme}-1280`, {
      theme,
      width: 1280,
      path: '/anomalies',
    })
  })

  test(`task page, stuck, ${theme}, 1280px`, async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    const { items, stuckRun } = visualAnomalies()
    api.addTask(stuckRun)
    api.setAnomalies(items)
    await snapshot(page, `task-stuck-${theme}-1280`, {
      theme,
      width: 1280,
      height: 1240,
      path: `/tasks/${stuckRun.task_id}`,
    })
  })
}
