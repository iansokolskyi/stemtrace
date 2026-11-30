import { expect, type Locator, type Page, test } from '@playwright/test'

import { openOverview } from './fixtures/open-overview'

/** The task name's tooltip wins over the row's link overlay on What's wrong rows. Mock mode only. */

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
