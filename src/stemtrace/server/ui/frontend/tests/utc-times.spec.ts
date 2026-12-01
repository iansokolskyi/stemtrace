import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'

import { type MockApiContext, setupMockApi } from './fixtures/mock-api'
import { createMockEvent, createSuccessTask, type MockWorker } from './fixtures/mock-data'
import { mockOverview, spikeScenario, spikeTasks } from './fixtures/overview'
import { at, openTask, successTask } from './fixtures/task-page'

/**
 * Every time the UI shows is UTC, and each panel names the zone once. The browser runs in Kyiv
 * (UTC+3 in October 2026), so a local formatter would read 15:00:00 where the events say 12:00:00.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')
test.use({ timezoneId: 'Europe/Kyiv' })

const utc = (timestamp: string): string => new Date(timestamp).toISOString().slice(11, 19)
const utcDate = (timestamp: string): string =>
  new Date(timestamp).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
const ZONE = 'UTC'

test.describe('Task page times in a zone ahead of UTC', () => {
  test('event history rows read UTC and the panel names the zone once', async ({ page }) => {
    await openTask(page, successTask())
    const history = page.getByRole('region', { name: 'Event history' })
    const rows = history.getByTestId('event-row')
    await expect(rows).toHaveCount(3)
    for (const [i, seconds] of [0, 1, 2].entries()) {
      await expect(rows.nth(i)).toContainText(utc(at(seconds)))
      await expect(rows.nth(i)).not.toContainText(ZONE)
    }
    await expect(history.getByText(ZONE, { exact: true })).toHaveCount(1)
    await expect(history).not.toContainText('15:00:0')
  })

  test('output attempts read UTC and the panel names the zone once', async ({ page }) => {
    const task = successTask()
    const { task_id, name } = task
    task.events = [
      createMockEvent(task_id, name, 'STARTED', { timestamp: at(1), retries: 0 }),
      createMockEvent(task_id, name, 'SUCCESS', { timestamp: at(2), retries: 0, output: 'hi' }),
    ]
    await openTask(page, task)
    const output = page.getByRole('region', { name: 'Output' })
    await expect(output.getByTestId('output-attempt')).toContainText(utc(at(2)))
    await expect(output.getByText(ZONE, { exact: true })).toHaveCount(1)
  })

  test('details read UTC, with the zone named once beside the panel title', async ({ page }) => {
    await openTask(page, successTask({ eta: at(-30) }))
    const details = page.getByRole('region', { name: 'Details' })
    const dd = (label: string) =>
      details
        .locator('dt', { hasText: new RegExp(`^${label}$`) })
        .locator('xpath=following-sibling::dd[1]')
    await expect(dd('First seen')).toHaveText('Oct 17, 2026 12:00:00')
    await expect(dd('Last update')).toHaveText('Oct 17, 2026 12:00:02')
    await expect(dd('ETA')).toHaveText('Oct 17, 2026 11:59:30')
    await expect(details.getByText(ZONE, { exact: true })).toHaveCount(1)
  })

  test('the zone is not named when the panel shows no time', async ({ page }) => {
    await openTask(
      page,
      successTask({ first_seen: null, last_updated: null, eta: null, queue: 'invoices' }),
    )
    const details = page.getByRole('region', { name: 'Details' })
    await expect(details).toContainText('invoices')
    await expect(details.getByText(ZONE, { exact: true })).toHaveCount(0)
  })
})

const HOST = 'celery@alpha'

function worker(overrides: Partial<MockWorker> = {}): MockWorker {
  return {
    hostname: HOST,
    pid: 4242,
    registered_tasks: ['app.add'],
    status: 'online',
    registered_at: '2026-10-17T12:00:00Z',
    last_seen: '2026-10-17T12:30:00Z',
    ...overrides,
  }
}

test.describe('Worker page times in a zone ahead of UTC', () => {
  let api: MockApiContext

  test.beforeEach(async ({ page }) => {
    api = await setupMockApi(page, { useDefaults: false })
  })

  test('the offline note reads UTC and names the zone', async ({ page }) => {
    api.setWorkers([worker({ status: 'offline' })])
    await page.goto(`/workers/${encodeURIComponent(HOST)}`)
    await expect(page.getByRole('note')).toContainText('Last seen Oct 17, 2026 12:30:00 UTC')
  })

  test('the details tooltips read UTC and name the zone', async ({ page }) => {
    api.setWorkers([worker()])
    await page.goto(`/workers/${encodeURIComponent(HOST)}`)
    const titled = page.getByRole('region', { name: 'Details' }).locator('dd[title]')
    await expect(titled).toHaveCount(2)
    await expect(titled.nth(0)).toHaveAttribute('title', 'Oct 17, 2026 12:00:00 UTC')
    await expect(titled.nth(1)).toHaveAttribute('title', 'Oct 17, 2026 12:30:00 UTC')
  })
})

/** Mocks the Overview and returns the failures' first-seen time the page will show. */
async function mockOverviewPage(page: Page): Promise<{ failedId: string; firstSeen: string }> {
  const api = await setupMockApi(page)
  api.clearTasks()
  const scenario = spikeScenario()
  const { tasks, failedId } = spikeTasks(scenario)
  api.addTasks(tasks)
  await mockOverview(page, scenario)
  const firstSeen = tasks.find((t) => t.task_id === failedId)?.first_seen ?? ''
  return { failedId, firstSeen }
}

/** A panel with one time names the zone on that value only: nowhere else in the panel says UTC. */
async function expectZoneOnlyOnTheValue(page: Page, value: string): Promise<void> {
  const text = await page.getByTestId('triage-panel').innerText()
  expect(text.replaceAll(value, '').includes(ZONE), text).toBe(false)
}

test.describe('Triage panel times in a zone ahead of UTC', () => {
  test('the exception panel reads First seen in UTC with the zone', async ({ page }) => {
    await mockOverviewPage(page)
    const failures = page.waitForResponse((r) => /\/api\/failures/.test(r.url()))
    await page.goto('/?panel=exception%3AValueError')
    const body = (await (await failures).json()) as { groups: { first_seen: string }[] }
    const first = body.groups[0].first_seen
    await expect(page.getByTestId('triage-panel')).toContainText(
      `${utcDate(first)} ${utc(first)} UTC`,
    )
    await expectZoneOnlyOnTheValue(page, `${utcDate(first)} ${utc(first)} UTC`)
  })

  test('the task panel reads First seen in UTC with the zone', async ({ page }) => {
    const { failedId, firstSeen } = await mockOverviewPage(page)
    await page.goto(`/?panel=task%3A${failedId}`)
    await expect(page.getByTestId('triage-panel')).toContainText(
      `${utcDate(firstSeen)} ${utc(firstSeen)} UTC`,
    )
    await expectZoneOnlyOnTheValue(page, `${utcDate(firstSeen)} ${utc(firstSeen)} UTC`)
  })
})

test.describe('Executions date filter in a zone ahead of UTC', () => {
  test('the Time chip names UTC and shows the filter dates as written', async ({ page }) => {
    const api = await setupMockApi(page, { useDefaults: false })
    api.addTasks([createSuccessTask('app.a')])
    await page.goto('/executions?from_date=2026-10-01&to_date=2026-10-07')
    const chip = page.locator('[data-chip="time"]')
    await expect(chip).toContainText('Time (UTC)')
    await expect(chip).toContainText('From Oct 1, 2026')
    await expect(chip).toContainText('Until Oct 7, 2026')
  })

  test('the filter popover labels its From and To dates as UTC', async ({ page }) => {
    const api = await setupMockApi(page, { useDefaults: false })
    api.addTasks([createSuccessTask('app.a')])
    await page.goto('/executions')
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Time range', exact: true }).click()
    await expect(page.getByRole('dialog').getByLabel('From (UTC)')).toBeVisible()
    await expect(page.getByRole('dialog').getByLabel('To (UTC)')).toBeVisible()
  })

  test('the Today preset is the UTC day, not the local one', async ({ page }) => {
    // 23:30 UTC is already the next day in Kyiv
    await page.clock.setFixedTime(new Date('2026-10-17T23:30:00Z'))
    const api = await setupMockApi(page, { useDefaults: false })
    api.addTasks([createSuccessTask('app.a')])
    await page.goto('/executions')
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Time range', exact: true }).click()
    await page.getByRole('button', { name: 'Today' }).click()
    await expect(page).toHaveURL(/from_date=2026-10-17/)
    await expect(page).toHaveURL(/to_date=2026-10-17/)
  })
})

test.describe('No local-time formatter remains', () => {
  const LOCAL =
    /toLocale(Date|Time)String|getHours|getMinutes|getSeconds|getFullYear|getMonth|getDate\(|getDay\(|formatDateTime\b|formatTime\b/

  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) return sources(path)
      return /\.(ts|tsx)$/.test(path) ? [path] : []
    })

  test('src reads time only through UTC', () => {
    const hits = sources(join(process.cwd(), 'src')).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => LOCAL.test(line) && !line.includes("timeZone: 'UTC'"))
        .map((line) => `${file}: ${line.trim()}`),
    )
    expect(hits).toEqual([])
  })
})
