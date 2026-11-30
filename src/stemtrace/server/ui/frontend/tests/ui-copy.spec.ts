import { expect, type Locator, type Page, test } from '@playwright/test'

import { setupMockApi } from './fixtures/mock-api'
import { createRegistryEntry, type MockWorker } from './fixtures/mock-data'

/**
 * UI copy rules R1 to R8 (`npm run check` guards the joiners; these tests guard what the pages
 * draw): headers hold the title only, counts sit in slots, a conditional fact is a tag that
 * renders only when true, empty states are short. Mock mode only.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

const header = (page: Page): Locator => page.getByRole('heading', { level: 1 }).locator('xpath=..')

const PAGES: [string, string][] = [
  ['/', 'Overview'],
  ['/executions', 'Executions'],
  ['/flows', 'Flows'],
  ['/workers', 'Workers'],
  ['/registry', 'Registry'],
  ['/anomalies', 'Anomalies'],
]

for (const [path, title] of PAGES) {
  test(`R2: the header of ${path} holds the title only, with data loaded`, async ({ page }) => {
    await setupMockApi(page)
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
    // Wait for the page's data (a count sentence would arrive with it), not for an absence that
    // is also true before it: every request has answered once the network is idle
    await page.waitForLoadState('networkidle')
    await expect(header(page)).toHaveText(title)
    await expect(header(page).locator('p')).toHaveCount(0)
  })
}

test.describe('R2: the range is the picker', () => {
  test('each time-range button names its window in a tooltip', async ({ page }) => {
    await setupMockApi(page)
    await page.goto('/executions')
    const range = page.getByRole('group', { name: 'Time range' })
    await expect(range.getByRole('button', { name: '1h' })).toHaveAttribute('title', 'Last hour')
    await expect(range.getByRole('button', { name: '6h' })).toHaveAttribute('title', 'Last 6 hours')
    await expect(range.getByRole('button', { name: 'All' })).toHaveAttribute(
      'title',
      'All runs held',
    )
  })
})

test.describe('R1: sidebar badges are counts', () => {
  const nav = (page: Page): Locator => page.getByRole('navigation', { name: 'Sections' })

  test('shows the count, with the word in the tooltip', async ({ page }) => {
    await setupMockApi(page)
    await page.goto('/flows')
    const badge = nav(page)
      .getByRole('link', { name: /Workers/ })
      .getByTestId('nav-badge')
    await expect(badge).toHaveAttribute('title', '1 offline')
    // The visible text is the count; the word is for screen readers only
    expect(await badge.evaluate((el) => el.firstChild?.textContent)).toBe('1')
  })

  test('caps a large count at 99+', async ({ page }) => {
    const api = await setupMockApi(page, { useDefaults: false })
    api.setRegistry(
      Array.from({ length: 120 }, (_, i) => ({
        ...createRegistryEntry(`app.jobs.t${i}`, 0),
        status: 'not_registered' as const,
      })),
    )
    await page.goto('/flows')
    const badge = nav(page)
      .getByRole('link', { name: /Registry/ })
      .getByTestId('nav-badge')
    await expect(badge).toHaveAttribute('title', '120 unregistered')
    expect(await badge.evaluate((el) => el.firstChild?.textContent)).toBe('99+')
  })
})

test.describe('R3: filter chips draw each value as its own element', () => {
  test('a state chip lists each state, and the time chip says From and Until', async ({ page }) => {
    await setupMockApi(page)
    await page.goto('/executions?state=FAILURE,RETRY&from_date=2025-01-01&to_date=2025-01-05')
    const states = page.locator('[data-chip="state"] b')
    await expect(states).toHaveText(['Failure', 'Retry'])
    const times = page.locator('[data-chip="time"] b')
    await expect(times).toHaveText(['From Jan 1, 2025', 'Until Jan 5, 2025'])
  })

  test('one day is one value', async ({ page }) => {
    await setupMockApi(page)
    await page.goto('/executions?from_date=2025-01-05&to_date=2025-01-05')
    await expect(page.locator('[data-chip="time"] b')).toHaveText(['Jan 5, 2025'])
  })
})

test.describe('R3: a worker cell shows a tag only when its fact is true', () => {
  const worker = (hostname: string, tasks: string[]): MockWorker => ({
    hostname,
    pid: 100,
    registered_tasks: tasks,
    status: 'online',
    registered_at: new Date(Date.now() - 120 * 60_000).toISOString(),
    last_seen: new Date(Date.now() - 60_000).toISOString(),
  })

  test('a host with tasks has a tag, a host with none has the age alone', async ({ page }) => {
    const api = await setupMockApi(page)
    api.setWorkers([worker('web-1', ['tasks.add', 'tasks.sub']), worker('web-2', [])])
    await page.goto('/')
    const cells = page.getByTestId('worker-strip').getByRole('button')
    const web1 = cells.filter({ hasText: 'web-1' }).getByTestId('seen-line')
    const web2 = cells.filter({ hasText: 'web-2' }).getByTestId('seen-line')
    await expect(web1.locator('> *')).toHaveText(['2 tasks', /ago$/])
    await expect(web2.locator('> *')).toHaveText([/ago$/])
  })
})

test.describe('R6: empty states are short', () => {
  test('the palette with nothing to list says No results', async ({ page }) => {
    await setupMockApi(page, { useDefaults: false })
    await page.goto('/executions')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await expect(page.getByRole('dialog').getByRole('status')).toHaveText('No results')
  })
})
