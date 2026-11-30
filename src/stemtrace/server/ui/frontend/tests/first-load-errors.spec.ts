import { expect, type Page, test } from '@playwright/test'

import { ALL_WORKERS_ID } from '../src/components/triage/workerId'
import { setupMockApi } from './fixtures/mock-api'
import { createAnomaly, type MockAnomaly } from './fixtures/mock-data'
import { mockOverview, spikeScenario } from './fixtures/overview'
import {
  failSummaryEndpoints,
  GROUP_SERIES_ENDPOINT,
  WORKERS_ENDPOINT,
} from './fixtures/overview-states'

/**
 * Parts of the Overview whose first load fails say so, in the form of every other failed part:
 * `Couldn't load <thing>.` and one reason sentence. These are the Workers list of the triage panel,
 * the trends of the task health table, and the notice that no workers are online. Mock mode only.
 */

test.skip(process.env.E2E_MODE === 'real', 'mock-only: the endpoints are made to fail')
test.setTimeout(60_000)

// A first load that fails is retried 3 times (1 s, 2 s, 4 s) before its box shows
const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString()

const AFTER_RETRIES = { timeout: 20_000 }

async function open(
  page: Page,
  path: string,
  {
    fail,
    anomalies,
    failFleet = false,
  }: { fail?: RegExp; anomalies?: MockAnomaly[]; failFleet?: boolean } = {},
): Promise<void> {
  await page.routeWebSocket(/\/ws$/, () => {})
  const api = await setupMockApi(page)
  api.clearTasks()
  if (anomalies) api.setAnomalies(anomalies)
  await mockOverview(page, spikeScenario())
  if (fail) await failSummaryEndpoints(page, { endpoints: [fail] })
  if (failFleet) {
    // Registered after the mock's own route, so it answers first
    await page.route(/\/api\/anomalies\?.*kind=no_workers_online/, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"boom"}' }),
    )
  }
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
}

test.describe('Workers panel, first load failed', () => {
  test('the list of every host says it could not load, with the reason and Retry', async ({
    page,
  }) => {
    await open(page, `/?panel=worker%3A${ALL_WORKERS_ID}`, { fail: WORKERS_ENDPOINT })
    const panel = page.getByTestId('triage-panel')
    await expect(panel).toContainText(
      "Couldn't load the workers. The server answered 500.",
      AFTER_RETRIES,
    )
    await expect(panel.getByRole('button', { name: 'Retry' })).toBeVisible()
    await expect(panel).not.toContainText('No workers')
  })

  test('one worker of the failed list says the same instead of an empty body', async ({ page }) => {
    await open(page, '/?panel=worker%3Acelery%40alpha', { fail: WORKERS_ENDPOINT })
    const panel = page.getByTestId('triage-panel')
    await expect(panel).toContainText("Couldn't load the workers.", AFTER_RETRIES)
    await expect(panel).not.toContainText('This worker is not known to the server.')
  })
})

test.describe('Task health trends, first load failed', () => {
  test('the table keeps its numbers and a line above it says the trends did not load', async ({
    page,
  }) => {
    await open(page, '/', { fail: GROUP_SERIES_ENDPOINT })
    const health = page.getByRole('region', { name: 'Task health by group' })
    await expect(health).toContainText("Couldn't load the trends.", AFTER_RETRIES)
    await expect(health).toContainText('The server answered 500.')
    await expect(health.getByRole('table', { name: 'Task health by group' })).toBeVisible()
    await expect(health.getByTestId('health-group').first()).toBeVisible()
    await expect(health.getByRole('button', { name: 'Retry' })).toBeVisible()
  })

  test('no line when the trends load', async ({ page }) => {
    await open(page, '/')
    const health = page.getByRole('region', { name: 'Task health by group' })
    await expect(health.getByTestId('health-group').first()).toBeVisible()
    await expect(health).not.toContainText("Couldn't load")
  })
})

test.describe('Fleet anomaly, first load failed', () => {
  test('the Anomalies list says the notice did not load', async ({ page }) => {
    const many = Array.from({ length: 501 }, (_, i) =>
      createAnomaly('unregistered', { name: `bulk.tasks.t${i}`, since: minutesAgo(600 - i) }),
    )
    await open(page, '/', {
      failFleet: true,
      anomalies: [
        ...many,
        createAnomaly('no_workers_online', { since: minutesAgo(90), task_count: 14 }),
      ],
    })
    const list = page.getByTestId('overview-anomalies')
    await expect(list).toContainText(
      "Couldn't load the notice that no workers are online.",
      AFTER_RETRIES,
    )
    await expect(list).toContainText('The server answered 500.')
    await expect(list).not.toContainText('Fleet')
  })
})
