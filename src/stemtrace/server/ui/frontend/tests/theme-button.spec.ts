import { expect, test } from '@playwright/test'

import { setupMockApi } from './fixtures/mock-api'

/** The theme button has its words only: no icon, and the same accessible name. Mock mode only. */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

test.describe('Theme button', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`in the ${scheme} theme it has its words and no icon, and keeps its accessible name`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await setupMockApi(page)
      await page.goto('/executions')
      const next = scheme === 'light' ? 'dark' : 'light'
      const button = page.getByRole('button', { name: `Switch to ${next} theme` })
      await expect(button).toHaveText(next === 'dark' ? 'Dark' : 'Light')
      await expect(button.locator('svg')).toHaveCount(0)
    })
  }
})
