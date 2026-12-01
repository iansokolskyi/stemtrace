import { expect, type Page, test } from '@playwright/test'

import { createMockEvent } from './fixtures/mock-data'
import { at, openTask, successTask } from './fixtures/task-page'

/**
 * Two prototype-audit gaps on the task page: the Retries count while the first retry waits for
 * its second attempt, and a tag on arguments the worker scrubbed. Mock mode only.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

const retriesValue = (page: Page) =>
  page
    .getByRole('region', { name: 'Details' })
    .locator('dt', { hasText: /^Retries$/ })
    .locator('xpath=following-sibling::dd[1]')

test.describe('Retries while a retry waits', () => {
  // The worker stamps a RETRY event with the attempt that asked for it (tests/data/
  // celery_flows.json, countdown_retry_countdown: RETRY retries 0, then STARTED retries 1)
  for (const attempt of [0, 1, 2]) {
    test(`a task whose attempt ${attempt} asked for a retry has ${attempt + 1} retries`, async ({
      page,
    }) => {
      const task = successTask({ state: 'RETRY' })
      const { task_id, name } = task
      task.events = [
        createMockEvent(task_id, name, 'PENDING', { timestamp: at(0), retries: 0 }),
        createMockEvent(task_id, name, 'STARTED', { timestamp: at(1), retries: attempt }),
        createMockEvent(task_id, name, 'RETRY', {
          timestamp: at(2),
          retries: attempt,
          exception: 'RuntimeError: first',
        }),
      ]
      await openTask(page, task)
      await expect(retriesValue(page)).toHaveText(String(attempt + 1))
    })
  }

  test('the count does not grow once the next attempt reports its own number', async ({ page }) => {
    const task = successTask()
    const { task_id, name } = task
    task.events = [
      createMockEvent(task_id, name, 'STARTED', { timestamp: at(1), retries: 0 }),
      createMockEvent(task_id, name, 'RETRY', { timestamp: at(2), retries: 0, exception: 'x' }),
      createMockEvent(task_id, name, 'STARTED', { timestamp: at(3), retries: 1 }),
      createMockEvent(task_id, name, 'SUCCESS', { timestamp: at(4), retries: 1 }),
    ]
    await openTask(page, task)
    await expect(retriesValue(page)).toHaveText('1')
  })

  test('a task with no retry event and no retry number has no Retries row', async ({ page }) => {
    await openTask(page, successTask())
    await expect(retriesValue(page)).toHaveCount(0)
  })
})

test.describe('Scrubbed arguments', () => {
  test('a value the worker filtered carries a Scrubbed tag, one that was not does not', async ({
    page,
  }) => {
    const task = successTask()
    const { task_id, name } = task
    task.events = [
      createMockEvent(task_id, name, 'PENDING', { timestamp: at(0) }),
      createMockEvent(task_id, name, 'STARTED', {
        timestamp: at(1),
        args: [{ password: '[Filtered]', user: 'ana' }],
        kwargs: { token: '[Filtered]', customer: 'c-1', nested: { api_key: '[Filtered]' } },
      }),
      createMockEvent(task_id, name, 'SUCCESS', { timestamp: at(2) }),
    ]
    await openTask(page, task)
    const lines = page.getByRole('region', { name: 'Arguments' }).locator('dd')
    await expect(lines).toHaveCount(4)
    // args (a dict with a filtered value), token, customer, nested
    await expect(lines.nth(0).getByText('Scrubbed')).toHaveCount(1)
    await expect(lines.nth(1).getByText('Scrubbed')).toHaveCount(1)
    await expect(lines.nth(2).getByText('Scrubbed')).toHaveCount(0)
    await expect(lines.nth(3).getByText('Scrubbed')).toHaveCount(1)
    await expect(lines.nth(1)).toContainText('"[Filtered]"')
  })

  test('arguments the worker did not scrub have no tag', async ({ page }) => {
    await openTask(page, successTask())
    await expect(page.getByText('Scrubbed')).toHaveCount(0)
  })
})
