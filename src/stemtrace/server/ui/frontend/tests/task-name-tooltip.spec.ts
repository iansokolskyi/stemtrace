import { expect, type Locator, type Page, test } from '@playwright/test'

import { formatPanel } from '../src/components/triage/panelState'
import { encodeScope } from '../src/components/triage/runsScope'
import { setupMockApi } from './fixtures/mock-api'
import { createAnomaly, createFailedTask, createRegistryEntry } from './fixtures/mock-data'
import { openOverview } from './fixtures/open-overview'
import { bucketStart, mockOverview, spikeScenario, spikeTasks } from './fixtures/overview'

/** The task name's tooltip wins over the row's link overlay on every row that has one. Mock mode only. */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

const LONG_NAME = `tests.${'very_long_module.'.repeat(6)}slow_task`

test.describe('Task name tooltip on What’s wrong rows', () => {
  const nameOf = (page: Page): Locator =>
    page.getByRole('table', { name: 'Failures' }).locator('[data-task-last]').first()

  /** The `title` the pointer meets at the middle of `target`: an overlay on top would win. */
  const hoverTitle = (target: Locator): Promise<string | null> =>
    target.evaluate((el) => {
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return hit?.closest('[title]')?.getAttribute('title') ?? null
    })

  test('hovering a truncated task name shows its full name, not the row overlay', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await openOverview(page, '/', (scenario) => {
      scenario.failures[0].task_names = [LONG_NAME]
    })
    const module = page
      .getByRole('table', { name: 'Failures' })
      .locator('[data-task-module]')
      .first()
    expect(await module.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    expect(await hoverTitle(module)).toBe(LONG_NAME)
    expect(await hoverTitle(nameOf(page))).toBe(LONG_NAME)
  })

  test('the exception line keeps its own tooltip', async ({ page }) => {
    await openOverview(page, '/', (scenario) => {
      scenario.failures[0].latest_message = 'ValueError: bad id 7'
    })
    expect(await hoverTitle(page.getByTestId('failure-message').first())).toBe('bad id 7')
  })

  test('clicking the task name opens the row’s exception in the panel', async ({ page }) => {
    await openOverview(page)
    await nameOf(page).click()
    await expect(page.getByTestId('triage-panel')).toBeVisible()
    await expect(page.getByTestId('triage-panel').getByRole('heading', { level: 2 })).toHaveText(
      'ValueError',
    )
  })

  test('the name is not a second keyboard stop and screen readers still read it', async ({
    page,
  }) => {
    await openOverview(page)
    const table = page.getByRole('table', { name: 'Failures' })
    const rows = table.locator('tbody tr')
    expect(await rows.count()).toBeGreaterThan(1)
    // One focusable element per row (the row's own button), nothing hidden from assistive tech
    await expect(table.locator('tbody [aria-hidden="true"]')).toHaveCount(0)
    await expect(table.locator('tbody button, tbody a, tbody [tabindex]')).toHaveCount(
      await rows.count(),
    )
    await expect(table.getByRole('cell', { name: /tests\.flow\.\s*step_2/ })).toHaveCount(1)
  })
})

/** The `title` the pointer meets at the middle of `target`, as `hoverTitle` above. */
const titleAt = (target: Locator): Promise<string | null> =>
  target.evaluate((el) => {
    el.scrollIntoView({ block: 'center' })
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    return hit?.closest('[title]')?.getAttribute('title') ?? null
  })

const HOST = 'celery@alpha'
const iso = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString()

/** The Overview on the spike scenario; `shape` changes the scenario and the API first. */
async function overviewWith(
  page: Page,
  path: string | ((scenario: ReturnType<typeof spikeScenario>) => string),
  shape: (
    scenario: ReturnType<typeof spikeScenario>,
    api: Awaited<ReturnType<typeof setupMockApi>>,
    failed: ReturnType<typeof spikeTasks>['tasks'][number],
  ) => void,
): Promise<void> {
  await page.routeWebSocket(/\/ws$/, () => {})
  const api = await setupMockApi(page)
  api.clearTasks()
  const scenario = spikeScenario()
  const { tasks, failedId } = spikeTasks(scenario)
  const failed = tasks.find((t) => t.task_id === failedId)
  if (!failed) throw new Error('spikeTasks has no failed task')
  shape(scenario, api, failed)
  api.addTasks(tasks)
  await mockOverview(page, scenario)
  await page.goto(typeof path === 'function' ? path(scenario) : path)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
}

const panelUrl = (kind: string, id: string): string =>
  `/?panel=${encodeURIComponent(formatPanel([{ kind: kind as 'runs', id }]))}`

/** An element in a row that carries its own `title`, and the title the pointer must meet there. */
interface Titled {
  what: string
  pick: (row: Locator) => Locator
  title: string | RegExp
}

/** Every row whose link or button overlays the row and holds a task name. */
const SITES: { site: string; open: (page: Page) => Promise<Locator>; titled?: Titled[] }[] = [
  {
    site: 'Overview health table task row',
    open: async (page) => {
      await overviewWith(page, '/', (scenario) => {
        scenario.tasks[0].name = LONG_NAME
      })
      return page.getByTestId('health-task').filter({ hasText: 'slow_task' }).first()
    },
  },
  {
    site: 'Overview anomaly row',
    open: async (page) => {
      await overviewWith(page, '/', (_scenario, api) =>
        api.setAnomalies([createAnomaly('unregistered', { name: LONG_NAME, task_count: 3 })]),
      )
      return page.getByTestId('overview-anomaly').first()
    },
    titled: [
      { what: 'age', pick: (row) => row.getByTestId('anomaly-age'), title: /^Since .+ UTC$/ },
    ],
  },
  {
    site: 'Panel run row',
    open: async (page) => {
      await overviewWith(
        page,
        (scenario) =>
          panelUrl(
            'runs',
            encodeScope({
              kind: 'bar',
              from: new Date(bucketStart(scenario, 8)).toISOString(),
              to: new Date(bucketStart(scenario, 9)).toISOString(),
              sort: 'runtime',
            }),
          ),
        (_scenario, _api, failed) => {
          failed.name = LONG_NAME
          // No runtime sample: the p95 tile leaves this run out, so the row has its tag
          failed.runtime_ms = null
        },
      )
      return page.getByTestId('panel-run').filter({ hasText: 'slow_task' }).first()
    },
    titled: [
      { what: 'Task ID', pick: (row) => row.locator('[title="Task ID"]'), title: 'Task ID' },
      { what: 'Group', pick: (row) => row.locator('[title="Group"]'), title: 'Group' },
      { what: 'Worker', pick: (row) => row.locator('[title="Worker"]'), title: 'Worker' },
      {
        what: 'Not counted tag',
        pick: (row) => row.getByTestId('panel-run-uncounted'),
        title: 'Not counted in the p95 runtime tile',
      },
    ],
  },
  {
    site: 'Panel group task row',
    open: async (page) => {
      await overviewWith(page, panelUrl('group', 'tests.flow'), (scenario) => {
        scenario.tasks[0].name = LONG_NAME
      })
      return page.getByTestId('triage-panel').locator('tr').filter({ hasText: 'slow_task' })
    },
  },
  {
    site: 'Panel anomaly row',
    open: async (page) => {
      await overviewWith(page, panelUrl('anomaly', 'all'), (_scenario, api) =>
        api.setAnomalies([createAnomaly('unregistered', { name: LONG_NAME, task_count: 3 })]),
      )
      return page.getByTestId('triage-panel').getByRole('listitem').first()
    },
  },
  {
    site: 'Registry row',
    open: async (page) => {
      const api = await setupMockApi(page, { useDefaults: false })
      api.setRegistry([
        {
          ...createRegistryEntry(LONG_NAME, 0),
          task_group: 'jobs',
          status: 'never_run',
          registered_by: ['worker-1'],
        },
      ])
      await page.goto('/registry')
      return page.getByRole('table', { name: 'Registry' }).locator('tbody tr').first()
    },
    titled: [
      {
        what: 'worker tag',
        pick: (row) => row.locator('[title="Registers this task"]'),
        title: 'Registers this task',
      },
    ],
  },
  {
    site: 'Worker page registered task row',
    open: async (page) => {
      const api = await setupMockApi(page, { useDefaults: false })
      api.setWorkers([
        {
          hostname: HOST,
          pid: 1,
          registered_tasks: [LONG_NAME],
          status: 'online',
          registered_at: iso(180),
          last_seen: iso(2),
        },
      ])
      await page.goto(`/workers/${encodeURIComponent(HOST)}`)
      return page.getByRole('region', { name: 'Registered tasks' }).locator('tbody tr').first()
    },
  },
  {
    site: 'Worker page recent run row',
    open: async (page) => {
      const api = await setupMockApi(page, { useDefaults: false })
      api.setWorkers([
        {
          hostname: HOST,
          pid: 1,
          registered_tasks: [],
          status: 'online',
          registered_at: iso(180),
          last_seen: iso(2),
        },
      ])
      api.addTasks([
        {
          ...createFailedTask(LONG_NAME, 'ValueError: bad id', 'tb'),
          hostname: HOST,
          queue: 'billing.reports.high_priority',
        },
      ])
      await page.goto(`/workers/${encodeURIComponent(HOST)}`)
      return page.getByRole('region', { name: 'Recent executions' }).locator('tbody tr').first()
    },
    titled: [
      {
        what: 'queue',
        pick: (row) => row.locator('[title^="billing"]'),
        title: 'billing.reports.high_priority',
      },
      { what: 'state chip', pick: (row) => row.locator('[data-state]'), title: 'ValueError' },
    ],
  },
]

test.describe('Task name tooltip on every overlaid row', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  for (const { site, open, titled = [] } of SITES) {
    const parts: Titled[] = [
      { what: 'name', pick: (row) => row.locator('[data-task-last]').first(), title: LONG_NAME },
      ...titled,
    ]
    test(`${site}: hovering the name shows its full name`, async ({ page }) => {
      const row = await open(page)
      await expect(row).toBeVisible()
      const module = row.locator('[data-task-module]').first()
      expect(await titleAt(module)).toBe(LONG_NAME)
      expect(await titleAt(row.locator('[data-task-last]').first())).toBe(LONG_NAME)
    })

    for (const { what, pick, title } of parts) {
      test(`${site}: hovering the ${what} shows its own title`, async ({ page }) => {
        const row = await open(page)
        await expect(row).toBeVisible()
        const hit = await titleAt(pick(row))
        if (typeof title === 'string') expect(hit).toBe(title)
        else expect(hit).toMatch(title)
      })

      test(`${site}: clicking the ${what} opens the row`, async ({ page }) => {
        const row = await open(page)
        await expect(row).toBeVisible()
        const before = page.url()
        await pick(row).scrollIntoViewIfNeeded()
        await pick(row).click({ timeout: 5000 })
        await expect.poll(() => page.url()).not.toBe(before)
      })
    }
  }
})

test.describe('A raised element in a row keeps the click modifier', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  const NAME = 'app.jobs.add'

  async function openRegistry(page: Page): Promise<Locator> {
    const api = await setupMockApi(page, { useDefaults: false })
    api.setRegistry([
      {
        ...createRegistryEntry(NAME, 0),
        task_group: 'jobs',
        status: 'never_run',
        registered_by: ['worker-1'],
      },
    ])
    await page.goto('/registry')
    const tag = page
      .getByRole('table', { name: 'Registry' })
      .locator('[title="Registers this task"]')
    await expect(tag).toBeVisible()
    return tag
  }

  // Cmd+click opens a tab only on macOS, so Chromium on Linux cannot show it
  const modifiers = [
    ['Control', 'Control+click'],
    ['Shift', 'Shift+click'],
  ] as const

  for (const [key, name] of modifiers) {
    test(`${name} on the worker tag opens the row's link in a new tab, not this one`, async ({
      page,
      context,
    }) => {
      const tag = await openRegistry(page)
      const before = page.url()
      const opened = context.waitForEvent('page')
      await tag.click({ modifiers: [key] })
      const next = await opened
      await next.waitForLoadState('domcontentloaded')
      expect(new URL(next.url()).pathname).toBe('/executions')
      expect(new URL(next.url()).searchParams.get('name_exact')).toBe(NAME)
      expect(page.url()).toBe(before)
    })
  }

  test('a middle click on the worker tag opens the row in a new tab', async ({ page, context }) => {
    const tag = await openRegistry(page)
    const before = page.url()
    const opened = context.waitForEvent('page')
    await tag.click({ button: 'middle' })
    const next = await opened
    await next.waitForLoadState('domcontentloaded')
    expect(new URL(next.url()).searchParams.get('name_exact')).toBe(NAME)
    expect(page.url()).toBe(before)
  })

  test('a middle click on a raised element in a button row does nothing', async ({ page }) => {
    await openOverview(page)
    const table = page.getByRole('table', { name: 'Failures' })
    const name = table.locator('[data-task-last]').first()
    await name.scrollIntoViewIfNeeded()
    await name.click({ button: 'middle' })
    await expect(page.getByTestId('triage-panel')).toHaveCount(0)
    // The same element still opens the panel on a plain click
    await name.click()
    await expect(page.getByTestId('triage-panel')).toBeVisible()
  })

  test('a plain click on the worker tag still opens the row in this tab', async ({ page }) => {
    const tag = await openRegistry(page)
    await tag.click()
    await expect(page).toHaveURL(new RegExp(`/executions\\?name_exact=${NAME}`))
  })
})
