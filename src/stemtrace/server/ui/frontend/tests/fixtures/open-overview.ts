import { expect, type Page } from '@playwright/test'

import { setupMockApi } from './mock-api'
import { mockOverview, type OverviewScenario, spikeScenario, spikeTasks } from './overview'

/** Opens the Overview on the mock API with the spike scenario; `shape` changes it first. */
export async function openOverview(
  page: Page,
  path = '/',
  shape?: (scenario: OverviewScenario) => void,
): Promise<void> {
  await page.routeWebSocket(/\/ws$/, () => {})
  const api = await setupMockApi(page)
  api.clearTasks()
  const scenario = spikeScenario()
  shape?.(scenario)
  api.addTasks(spikeTasks(scenario).tasks)
  await mockOverview(page, scenario)
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await expect(page.getByTestId('chart-bar')).toHaveCount(12)
}
