import { expect, type Locator, type Page, test } from '@playwright/test'

import { flowNodes } from './fixtures/flow'
import { type FlowGraph, group, serveFlow } from './fixtures/flow-graphs'
import { setupMockApi } from './fixtures/mock-api'

/**
 * The hidden members of a collapsed container ("+N more") show one tag per state, on the Timeline
 * row and on the diagram's block: the state's icon and its count, with no tag for a state no
 * hidden member is in. Mock mode only.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

async function openFlow(page: Page, graph: FlowGraph): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 })
  await setupMockApi(page, { useDefaults: false })
  await serveFlow(page, graph)
  await page.routeWebSocket(/\/ws$/, (ws) => ws.close())
  await page.goto(`/flows/${encodeURIComponent(graph.root_id)}`)
  await flowNodes(page).first().waitFor({ state: 'attached' })
}

const block = (page: Page): Locator => page.locator('[data-testid="flow-more"][data-kind="more"]')
const ganttRow = (page: Page): Locator =>
  page.locator('[data-testid="gantt-row"][data-row-kind="more"]')

/** The tags as `STATE:count` in drawn order. */
async function tagsOf(scope: Locator): Promise<string[]> {
  const tags = scope.getByTestId('more-tag')
  return Promise.all(
    (await tags.all()).map(
      async (tag) =>
        `${await tag.getAttribute('data-state')}:${(await tag.locator('text').textContent())?.trim()}`,
    ),
  )
}

// Members 0-2 stay visible; 3-14 are hidden: 9 succeeded, 2 running, 1 revoked
const MIXED = { 6: 'STARTED', 8: 'STARTED', 10: 'REVOKED' }

for (const [name, states, expected] of [
  ['mixed states', MIXED, ['SUCCESS:9', 'STARTED:2', 'REVOKED:1']],
  ['all succeeded', {}, ['SUCCESS:12']],
  ['one running among successes', { 5: 'STARTED' }, ['SUCCESS:11', 'STARTED:1']],
] as const) {
  test.describe(name, () => {
    test('the Timeline row has one tag per hidden state, counts only', async ({ page }) => {
      await openFlow(page, { root_id: 'g', nodes: group(15, states, 'CHORD') })
      await expect(ganttRow(page)).toHaveCount(1)
      expect(await tagsOf(ganttRow(page))).toEqual(expected)
      for (const tag of await ganttRow(page).getByTestId('more-tag').all()) {
        await expect(tag.locator('text')).toHaveText(/^\d+$/)
      }
    })

    test('the diagram block has the same tags', async ({ page }) => {
      await openFlow(page, { root_id: 'g', nodes: group(15, states, 'CHORD') })
      await expect(block(page)).toHaveCount(1)
      expect(await tagsOf(block(page))).toEqual(expected)
    })
  })
}

test('a tag names its state and count in a tooltip', async ({ page }) => {
  await openFlow(page, { root_id: 'g', nodes: group(15, MIXED, 'CHORD') })
  await expect(ganttRow(page).getByTestId('more-tag').nth(1).locator('title')).toHaveText(
    '2 Running',
  )
})

test('the row keeps every hidden state in its accessible name', async ({ page }) => {
  await openFlow(page, { root_id: 'g', nodes: group(15, MIXED, 'CHORD') })
  await expect(ganttRow(page)).toHaveAttribute(
    'aria-label',
    /^\+12 more, 9 succeeded, 2 running, 1 revoked/,
  )
})
