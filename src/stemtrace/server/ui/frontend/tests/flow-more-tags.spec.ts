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

async function openFlow(page: Page, graph: FlowGraph, width = 1280): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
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
  ['mixed states', MIXED, ['REVOKED:1', 'STARTED:2', 'SUCCESS:9']],
  ['all succeeded', {}, ['SUCCESS:12']],
  ['one running among successes', { 5: 'STARTED' }, ['STARTED:1', 'SUCCESS:11']],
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

/** The boxes of `locator`'s matches. */
async function boxesOf(
  locator: Locator,
): Promise<{ x: number; y: number; w: number; h: number }[]> {
  return locator.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height }
    }),
  )
}

const overlaps = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

// A 15-member group whose members start within 70 ms of each other and run 1.9 s: the hidden
// members' bar starts at the flow start, where the plot begins
for (const [name, states, width] of [
  ['all succeeded', {}, 1280],
  ['mixed states', MIXED, 1280],
  ['four severe states', { 3: 'FAILURE', 4: 'RETRY', 5: 'REVOKED', 6: 'STARTED' }, 1280],
  ['narrow label column', { 3: 'FAILURE', 4: 'RETRY', 5: 'REVOKED', 6: 'STARTED' }, 700],
] as const) {
  test(`the Timeline row's tags stay out of the plot: ${name}`, async ({ page }) => {
    const nodes = group(15, states, 'GROUP')
    for (const entry of Object.values(nodes)) {
      if (entry.task_id === 'g') continue
      const index = Number(entry.task_id.slice(1))
      entry.first_seen = new Date(Date.UTC(2026, 0, 1, 0, 0, 0, index * 5)).toISOString()
      entry.last_updated = new Date(Date.UTC(2026, 0, 1, 0, 0, 1, 900)).toISOString()
      entry.queue_wait_ms = 0
      entry.runtime_ms = 1900 - index * 5
      entry.total_runtime_ms = entry.runtime_ms
    }
    await openFlow(page, { root_id: 'g', nodes }, width)
    const timeline = page.getByRole('region', { name: 'Timeline' })
    const marks = timeline.locator('.gantt-run, .gantt-wait, .gantt-sched')
    const hiddenBar = ganttRow(page).locator('.gantt-run')
    await expect(hiddenBar).toHaveCount(1)
    const tags = await boxesOf(ganttRow(page).getByTestId('more-tag'))
    expect(tags.length).toBeGreaterThan(0)
    const bars = await boxesOf(marks)
    // The plot starts where the row's rule does
    const [rule] = await boxesOf(ganttRow(page).locator('.gantt-rl'))
    for (const tag of tags) {
      expect(tag.x + tag.w).toBeLessThanOrEqual(rule.x)
      for (const bar of bars) expect(overlaps(tag, bar), JSON.stringify({ tag, bar })).toBe(false)
    }
  })
}

// Hidden members in every state: the most severe tags come first, so a tag with no room is the
// least severe, and the block still says how many are hidden
test('tags run most severe first and a cut tag is the least severe', async ({ page }) => {
  // Members 0-2 stay visible; 3-14 are hidden
  const states = { 3: 'REVOKED', 4: 'RETRY', 5: 'RETRY', 6: 'STARTED', 7: 'PENDING' }
  const order = ['REVOKED:1', 'RETRY:2', 'STARTED:1', 'PENDING:1', 'SUCCESS:7']
  await openFlow(page, { root_id: 'g', nodes: group(15, states, 'GROUP') })
  for (const scope of [block(page), ganttRow(page)]) {
    const drawn = await tagsOf(scope)
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn).toEqual(order.slice(0, drawn.length))
  }
  await expect(block(page)).toContainText('+12 more')
})

// A "+N more" row always draws its most severe tag. On the critical path the word "critical"
// gives way first, then "+N more" shortens to "+N"; the critical state stays in the accessible
// name and in the bar's outline.
for (const onPath of [true, false]) {
  for (const width of [400, 700, 1280]) {
    for (const hidden of [12, 500, 10000]) {
      const kind = onPath ? 'critical' : 'other'
      test(`a ${kind} "+${hidden} more" row keeps its most severe tag at ${width} px`, async ({
        page,
      }) => {
        const nodes = group(hidden + 3, {}, 'GROUP')
        // The member that ends after every other task: the critical path ends in it
        const last = onPath ? `m${hidden + 2}` : 'm0'
        for (const entry of Object.values(nodes)) {
          if (entry.task_id === 'g') continue
          const index = Number(entry.task_id.slice(1))
          entry.first_seen = new Date(Date.UTC(2026, 0, 1, 0, 0, 0, (index % 15) * 5)).toISOString()
          entry.last_updated = new Date(
            Date.UTC(2026, 0, 1, 0, 0, entry.task_id === last ? 3 : 1, 900),
          ).toISOString()
          entry.queue_wait_ms = 0
          entry.runtime_ms = 1900
          entry.total_runtime_ms = 1900
        }
        await openFlow(page, { root_id: 'g', nodes }, width)
        const row = ganttRow(page)
        await expect(row).toHaveCount(1)
        if (onPath) {
          await expect(row).toHaveAttribute('data-critical', 'true')
          await expect(row).toHaveAttribute('aria-label', /, on the critical path$/)
          await expect(row.locator('.gantt-crit')).toHaveCount(1)
        } else {
          await expect(row).not.toHaveAttribute('data-critical', 'true')
        }

        // The most severe tag at least (every hidden member succeeded: one tag, the whole count)
        const tags = row.getByTestId('more-tag')
        expect(await tagsOf(row)).toEqual([`SUCCESS:${hidden}`])
        const [tag] = await boxesOf(tags)
        const [label] = await boxesOf(row.locator(':scope > text').first())
        const [rule] = await boxesOf(row.locator('.gantt-rl'))
        // The label's width is an estimate (6.6 px a character): the gap stays above 1 px, 2.1 px at
        // "+10000 more"
        expect(tag.x - (label.x + label.w), 'gap after the label').toBeGreaterThanOrEqual(1)
        expect(tag.x + tag.w, 'the tag ends before the plot').toBeLessThanOrEqual(rule.x)
        for (const bar of await boxesOf(
          page
            .getByRole('region', { name: 'Timeline' })
            .locator('.gantt-run, .gantt-wait, .gantt-sched'),
        )) {
          expect(overlaps(tag, bar), JSON.stringify({ tag, bar })).toBe(false)
        }

        // The word "critical" gives way before the label shortens, and never overlaps a tag
        const word = row.locator('text.gantt-cp', { hasText: 'critical' })
        const labelText = (await row.locator(':scope > text').first().textContent()) ?? ''
        expect(labelText).toMatch(new RegExp(`^\\+${hidden}( more)?$`))
        if (labelText === `+${hidden}`) await expect(word).toHaveCount(0)
        if ((await word.count()) > 0) {
          const [critical] = await boxesOf(word)
          expect(tag.x + tag.w).toBeLessThanOrEqual(critical.x)
        }
      })
    }
  }
}
