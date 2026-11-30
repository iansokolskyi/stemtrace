import { expect, type Locator, type Page, test } from '@playwright/test'

import { formatPanel } from '../src/components/triage/panelState'
import { encodeScope } from '../src/components/triage/runsScope'
import { setupMockApi } from './fixtures/mock-api'
import { createAnomaly, createRegistryEntry, createSuccessTask } from './fixtures/mock-data'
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

  test('the name is not a second stop for the keyboard or a screen reader', async ({ page }) => {
    await openOverview(page)
    const hidden = page.getByRole('table', { name: 'Failures' }).locator('td button[aria-hidden]')
    const rows = page.getByRole('table', { name: 'Failures' }).locator('tbody tr')
    expect(await rows.count()).toBeGreaterThan(1)
    await expect(hidden).toHaveCount(await rows.count())
    for (const button of await hidden.all()) await expect(button).toHaveAttribute('tabindex', '-1')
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

/** Every row whose link or button overlays the row and holds a task name. */
const SITES: { site: string; open: (page: Page) => Promise<Locator> }[] = [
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
            }),
          ),
        (_scenario, _api, failed) => {
          failed.name = LONG_NAME
        },
      )
      return page.getByTestId('panel-run').filter({ hasText: 'slow_task' }).first()
    },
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
      api.setRegistry([{ ...createRegistryEntry(LONG_NAME, 4), task_group: 'jobs' }])
      await page.goto('/registry')
      return page.getByRole('table', { name: 'Registry' }).locator('tbody tr').first()
    },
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
      api.addTasks([{ ...createSuccessTask(LONG_NAME), hostname: HOST, queue: 'default' }])
      await page.goto(`/workers/${encodeURIComponent(HOST)}`)
      return page.getByRole('region', { name: 'Recent executions' }).locator('tbody tr').first()
    },
  },
]

test.describe('Task name tooltip on every overlaid row', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  for (const { site, open } of SITES) {
    test(`${site}: hovering the name shows its full name`, async ({ page }) => {
      const row = await open(page)
      await expect(row).toBeVisible()
      const module = row.locator('[data-task-module]').first()
      expect(await titleAt(module)).toBe(LONG_NAME)
      expect(await titleAt(row.locator('[data-task-last]').first())).toBe(LONG_NAME)
    })
  }
})
