import { expect, type Locator, type Page, test } from '@playwright/test'

import { flowNode } from './fixtures/flow'
import { reallocationFlow, serveFlow } from './fixtures/flow-graphs'
import { setupMockApi } from './fixtures/mock-api'
import { createAnomaly, createSuccessTask } from './fixtures/mock-data'
import { mockOverview, spikeScenario, spikeTasks } from './fixtures/overview'
import { openTask, successTask, tokenColour } from './fixtures/task-page'

/**
 * Card structure (restyle PR 4b): a card with one list has no sub-heading, headings have more
 * space above than below, boxes are not nested, secondary buttons carry no decorative icon, icons
 * share one stroke width and no text is bolder than 600. Mock mode only.
 */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

type Api = Awaited<ReturnType<typeof setupMockApi>>

/**
 * Hostnames of strip cells whose top edge, at the cell's centre, is not painted in the colour of
 * `token` (the rule by default). `only` limits the check to the cells at those positions.
 */
async function paintedRuleGaps(
  page: Page,
  strip: Locator,
  {
    token = 'rule',
    only,
    dys = [-1, 0, 1],
  }: { token?: string; only?: number[]; dys?: number[] } = {},
): Promise<string[]> {
  const rule = await tokenColour(page, token)
  const cells = await strip.evaluate((grid, only) => {
    const g = grid.getBoundingClientRect()
    return [...grid.children]
      .filter((_, i) => !only || only.includes(i))
      .map((cell) => {
        const c = cell.getBoundingClientRect()
        return {
          name: cell.querySelector('[title]')?.getAttribute('title') ?? '',
          x: Math.round(c.left - g.left + c.width / 2),
          y: Math.round(c.top - g.top),
        }
      })
  }, only)
  const png = (await strip.screenshot({ animations: 'disabled' })).toString('base64')
  return page.evaluate(
    async ({ png, cells, rule, dys }) => {
      const want = (rule.match(/\d+/g) ?? []).slice(0, 3).map(Number)
      const blob = await (await fetch(`data:image/png;base64,${png}`)).blob()
      const bitmap = await createImageBitmap(blob)
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) return ['no canvas']
      ctx.drawImage(bitmap, 0, 0)
      const scale = bitmap.width / Math.round(bitmap.width / window.devicePixelRatio)
      return cells
        .filter(({ x, y }) =>
          // A row top can sit between device pixels, so the rule may land one row either side
          dys.every((dy) => {
            const at = Math.max(0, Math.round(y * scale) + dy)
            const px = ctx.getImageData(Math.round(x * scale), at, 1, 1).data
            return want.some((v, i) => Math.abs(px[i] - v) > 4)
          }),
        )
        .map(({ name }) => name)
    },
    { png, cells, rule, dys },
  )
}

async function openOverview(
  page: Page,
  {
    anomalies = false,
    width = 1280,
    hosts,
    anomalyDelay,
  }: { anomalies?: boolean; width?: number; hosts?: number; anomalyDelay?: number } = {},
): Promise<Api> {
  await page.setViewportSize({ width, height: 900 })
  const api = await setupMockApi(page)
  api.clearTasks()
  if (hosts !== undefined) {
    api.setWorkers(
      Array.from({ length: hosts }, (_, i) => ({
        hostname: `host-${i + 1}`,
        pid: 1000 + i,
        registered_tasks: ['tests.flow.step_1'],
        status: i % 3 === 2 ? ('offline' as const) : ('online' as const),
        registered_at: new Date(Date.now() - 3_600_000).toISOString(),
        last_seen: new Date(Date.now() - 60_000).toISOString(),
      })),
    )
  }
  if (anomalyDelay !== undefined) api.setAnomalyDelay(anomalyDelay)
  const scenario = spikeScenario()
  const { tasks, failedId } = spikeTasks(scenario)
  api.addTasks(tasks)
  if (anomalies) {
    api.setAnomalies([
      createAnomaly('stuck', {
        task_id: failedId,
        name: 'tests.flow.step_2',
        hostname: 'worker-1',
        elapsed_ms: 41 * 60_000,
        threshold_ms: 22 * 60_000,
      }),
      createAnomaly('unregistered', { name: 'billing.tasks.sync_invoices', task_count: 6 }),
    ])
  }
  await mockOverview(page, scenario)
  await page.goto('/')
  await expect(page.getByTestId('chart-bar')).toHaveCount(12)
  await expect(page.getByTestId('worker-strip')).toBeVisible()
  if (anomalies) await expect(page.getByTestId('overview-anomaly')).toHaveCount(2)
  return api
}

const wrong = (page: Page): Locator => page.getByRole('region', { name: 'What’s wrong' })
const headers = (table: Locator): Promise<string[]> =>
  table.getByRole('columnheader').allInnerTexts()

async function padding(locator: Locator): Promise<{ top: number; bottom: number }> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      top: Number.parseFloat(style.paddingTop),
      bottom: Number.parseFloat(style.paddingBottom),
    }
  })
}

test.describe('H1: a card with one list has no sub-heading', () => {
  test('failures only: no sub-heading and no count, the table follows the title', async ({
    page,
  }) => {
    await openOverview(page)
    await expect(wrong(page).getByRole('heading', { level: 2 })).toHaveText('What’s wrong')
    await expect(wrong(page).getByRole('heading', { level: 3 })).toHaveCount(0)
    await expect(page.getByTestId('failures-count')).toHaveCount(0)
    await expect(wrong(page).getByRole('table', { name: 'Failures' })).toBeVisible()
  })

  test('failures and anomalies: each list gets a sub-heading with a muted count beside it', async ({
    page,
  }) => {
    await openOverview(page, { anomalies: true })
    await expect(wrong(page).getByRole('heading', { level: 3 })).toHaveText([
      'Failures',
      'Anomalies',
    ])
    await expect(page.getByTestId('failures-count')).toHaveText('3')
    await expect(page.getByTestId('anomalies-count')).toHaveText('2')
    await expect(page.getByTestId('failures-count')).toHaveCSS(
      'color',
      await tokenColour(page, 'muted'),
    )
  })

  test('the card title row carries no summary sentence', async ({ page }) => {
    await openOverview(page, { anomalies: true })
    await expect(wrong(page)).not.toContainText('failing exception')
    await expect(wrong(page)).not.toContainText('anomalies now')
  })
})

test.describe('H1: the structure is chosen once, on load', () => {
  async function openWithSlowAnomalies(page: Page): Promise<void> {
    await page.setViewportSize({ width: 1280, height: 900 })
    const api = await setupMockApi(page)
    api.clearTasks()
    const scenario = spikeScenario()
    const { tasks, failedId } = spikeTasks(scenario)
    api.addTasks(tasks)
    api.setAnomalies([
      createAnomaly('stuck', { task_id: failedId, name: 'tests.flow.step_2', elapsed_ms: 60_000 }),
    ])
    api.setAnomalyDelay(1500)
    await mockOverview(page, scenario)
    await page.goto('/')
  }

  test('the card holds a skeleton until the failures and the anomalies have both answered', async ({
    page,
  }) => {
    await openWithSlowAnomalies(page)
    await expect(wrong(page).getByRole('status', { name: 'Loading failures' })).toBeVisible()
    await expect(wrong(page).getByRole('table')).toHaveCount(0)
    await expect(wrong(page).getByRole('table')).toBeVisible({ timeout: 10_000 })
    await expect(wrong(page).getByRole('status')).toHaveCount(0)
  })

  test('anomalies arriving after the failures do not move the failures table', async ({ page }) => {
    await openWithSlowAnomalies(page)
    const table = wrong(page).getByRole('table', { name: 'Failures' })
    const offset = async (): Promise<number> => {
      const [t, card] = await Promise.all([table.boundingBox(), wrong(page).boundingBox()])
      return (t?.y ?? Number.NaN) - (card?.y ?? Number.NaN)
    }
    await expect(table).toBeVisible({ timeout: 10_000 })
    const first = await offset()
    await expect(page.getByTestId('anomalies-count')).toHaveText('1')
    expect(await offset()).toBe(first)
  })
})

test.describe('H5: the Overview failures table', () => {
  test('has Exception, Task, Runs and Last seen, with no First seen', async ({ page }) => {
    await openOverview(page)
    expect(await headers(wrong(page).getByRole('table'))).toEqual([
      'Exception',
      'Task',
      'Runs',
      'Last seen',
    ])
  })
})

test.describe('D1: no box in a box', () => {
  test('worker cells are flat: no fill of their own, no corners, no border of their own', async ({
    page,
  }) => {
    await openOverview(page)
    const cells = page.getByTestId('worker-strip').getByRole('button')
    expect(await cells.count()).toBeGreaterThan(0)
    for (const cell of await cells.all()) {
      await expect(cell).toHaveCSS('border-radius', '0px')
      // The rules belong to the rows (see the sweep below), not to the cells
      await expect(cell).toHaveCSS('border-top-width', '0px')
      const fill = await cell.evaluate((el) => getComputedStyle(el).backgroundColor)
      expect(fill).not.toBe(await tokenColour(page, 'raised'))
    }
  })

  test('the full-width rule leaves the top of a selected cell outline showing, in every row', async ({
    page,
  }) => {
    await openOverview(page, { width: 1280, hosts: 7 })
    const strip = page.getByTestId('worker-strip')
    const cells = strip.getByRole('button')
    await expect(cells).toHaveCount(7)
    // 5 columns at 1280: cells 1 and 6 start a row (and draw its rule), 2 and 7 sit beside them
    const selected = [1, 5, 6]
    for (const i of selected) await cells.nth(i).evaluate((el) => el.setAttribute('data-on', ''))
    // The outline is 2 px deep: its first row is the one a rule drawn on top would take
    const missing = await paintedRuleGaps(page, strip, { token: 'ink', only: selected, dys: [0] })
    expect(missing, 'selected cells whose outline top is covered').toEqual([])
  })

  for (const width of [400, 900, 1280, 1600]) {
    for (const hosts of [1, 2, 3, 4, 5, 6, 7]) {
      test(`worker rules span the card at ${width}px with ${hosts} workers`, async ({ page }) => {
        await openOverview(page, { width, hosts })
        const strip = page.getByTestId('worker-strip')
        await expect(strip.getByRole('button')).toHaveCount(hosts)
        const rules = await strip.evaluate((grid) => {
          const g = grid.getBoundingClientRect()
          const out: { row: number; left: number; right: number }[] = []
          for (const cell of grid.children) {
            const c = cell.getBoundingClientRect()
            const own = Number.parseFloat(getComputedStyle(cell).borderTopWidth) > 0
            if (own) out.push({ row: c.top, left: c.left, right: c.right })
            const pseudo = getComputedStyle(cell, '::before')
            if (pseudo.content !== 'none' && Number.parseFloat(pseudo.height) > 0) {
              const w = Number.parseFloat(pseudo.width)
              out.push({ row: c.top, left: c.left, right: c.left + w })
            }
          }
          return {
            rules: out,
            left: g.left,
            right: g.right,
            rows: [
              ...new Set([...grid.children].map((c) => Math.round(c.getBoundingClientRect().top))),
            ],
          }
        })
        // Every row boundary has rule segments that together run edge to edge, none past the card
        for (const row of rules.rows) {
          const segs = rules.rules
            .filter((r) => Math.round(r.row) === row)
            .sort((a, b) => a.left - b.left)
          expect(segs.length, `rule at row ${row}`).toBeGreaterThan(0)
          expect(Math.min(...segs.map((s) => s.left))).toBeCloseTo(rules.left, 0)
          expect(Math.max(...segs.map((s) => s.right))).toBeCloseTo(rules.right, 0)
          for (let i = 1; i < segs.length; i++) {
            expect(segs[i].left).toBeLessThanOrEqual(segs[i - 1].right + 0.5)
          }
        }
        expect(rules.rows).toHaveLength(
          Math.ceil(hosts / (width >= 1280 ? 5 : width >= 900 ? 3 : 2)),
        )
        // The rule is painted above every cell, offline (tinted) cells in later columns included
        const missing = await paintedRuleGaps(page, strip)
        expect(missing, 'cells whose top edge does not show the rule').toEqual([])
      })
    }
  }

  test('the two lists of a wide card are split by a rule, not boxed', async ({ page }) => {
    await openOverview(page, { anomalies: true, width: 1600 })
    const list = page.getByTestId('overview-anomalies')
    await expect(list).toHaveCSS('border-left-width', '1px')
    await expect(list).toHaveCSS('border-left-color', await tokenColour(page, 'rule'))
    await expect(list).toHaveCSS('border-radius', '0px')
  })

  test('stacked at 1280, the anomalies list sits under a rule', async ({ page }) => {
    await openOverview(page, { anomalies: true })
    await expect(page.getByTestId('overview-anomalies')).toHaveCSS('border-top-width', '1px')
  })
})

test.describe('H4: more space above a heading than below it', () => {
  test('Overview card titles and sub-headings', async ({ page }) => {
    await openOverview(page, { anomalies: true })
    const titles = page.getByRole('heading', { level: 2 })
    const subs = wrong(page).getByRole('heading', { level: 3 })
    expect(await titles.count()).toBeGreaterThanOrEqual(4)
    for (const heading of [...(await titles.all()), ...(await subs.all())]) {
      const { top, bottom } = await padding(heading.locator('xpath=..'))
      expect(top, await heading.innerText()).toBeGreaterThan(bottom)
    }
  })

  test('task page panel titles', async ({ page }) => {
    await openTask(page, successTask({ queue_wait_ms: 1000, runtime_ms: 2000 }))
    const titles = page.getByRole('heading', { level: 2 })
    expect(await titles.count()).toBeGreaterThanOrEqual(1)
    for (const heading of await titles.all()) {
      const { top, bottom } = await padding(heading.locator('xpath=..'))
      expect(top, await heading.innerText()).toBeGreaterThan(bottom)
    }
  })

  test('flow timeline title', async ({ page }) => {
    const graph = reallocationFlow()
    await page.setViewportSize({ width: 1280, height: 900 })
    await setupMockApi(page, { useDefaults: false })
    await serveFlow(page, graph)
    await page.routeWebSocket(/\/ws$/, (ws) => ws.close())
    await page.goto(`/flows/${encodeURIComponent(graph.root_id)}`)
    await flowNode(page, 'root').waitFor({ state: 'attached' })
    const title = page.getByRole('heading', { level: 2 }).first()
    const { top, bottom } = await padding(title.locator('xpath=..'))
    expect(top).toBeGreaterThan(bottom)
  })
})

test.describe('D3: the Anomalies tile has no filler line', () => {
  test('it shows the label, the count and the kinds, and no fixed list of kinds', async ({
    page,
  }) => {
    await openOverview(page, { anomalies: true })
    const tile = page.getByTestId('kpi-tiles').getByRole('button', { name: /Anomalies/ })
    // One tag per kind that has items, and no fixed list of kinds
    await expect(tile.getByText('1 stuck', { exact: true })).toBeVisible()
    await expect(tile.getByText('1 unregistered', { exact: true })).toBeVisible()
    await expect(tile).not.toContainText('interrupted')
  })

  test('with none it says None and nothing else', async ({ page }) => {
    await openOverview(page)
    const tile = page.getByTestId('kpi-tiles').getByRole('button', { name: /Anomalies/ })
    await expect(tile).toHaveText('Anomalies0None')
  })
})

test.describe('E1: no decorative icons on text buttons', () => {
  const noIcon = async (locator: Locator): Promise<void> => {
    await expect(locator).toBeVisible()
    await expect(locator.locator('svg')).toHaveCount(0)
  }

  test('anomalies page links', async ({ page }) => {
    await page.routeWebSocket(/\/ws$/, () => {})
    const api = await setupMockApi(page, { useDefaults: false })
    const task = createSuccessTask('media.tasks.transcode_upload')
    task.state = 'STARTED'
    task.hostname = 'celery@gpu-2'
    api.addTasks([task])
    api.setAnomalies([
      createAnomaly('stuck', {
        task_id: task.task_id,
        name: task.name,
        hostname: 'celery@gpu-2',
        elapsed_ms: 41 * 60_000,
        threshold_ms: 66 * 60_000,
      }),
      createAnomaly('unregistered', { name: 'billing.tasks.sync_invoices_v2' }),
      createAnomaly('no_workers_online', { task_count: 3 }),
    ])
    await page.goto('/anomalies')
    for (const name of [/^Open task/, /^Worker /, /^Registry$/]) {
      await noIcon(page.getByTestId('anomaly-item').getByRole('link', { name }).first())
    }
    // The fleet item is the banner above the list.
    for (const name of [/^Workers$/, /^Waiting tasks$/]) {
      await noIcon(page.getByTestId('fleet-banner').getByRole('link', { name }))
    }
    await noIcon(
      page
        .getByTestId('anomaly-item')
        .getByRole('link', { name: /^All runs/ })
        .first(),
    )
  })

  test('task page header links', async ({ page }) => {
    await openTask(page, successTask({ hostname: 'celery@worker-1', flow_root_id: 'root-abc' }))
    const header = page.getByRole('heading', { level: 1 }).locator('xpath=ancestor::header[1]')
    for (const name of [/^Open flow$/, /^Worker /, /^All runs of this task$/]) {
      await noIcon(header.getByRole('link', { name }))
    }
    // The copy button is icon-only, so it keeps its icon and its accessible name.
    await expect(header.getByRole('button', { name: 'Copy task ID' }).locator('svg')).toHaveCount(1)
  })

  test('Jump to failure and Filter', async ({ page }) => {
    const graph = reallocationFlow()
    await page.setViewportSize({ width: 1280, height: 900 })
    await setupMockApi(page, { useDefaults: false })
    await serveFlow(page, graph)
    await page.routeWebSocket(/\/ws$/, (ws) => ws.close())
    await page.goto(`/flows/${encodeURIComponent(graph.root_id)}`)
    await noIcon(page.getByRole('button', { name: 'Jump to failure' }))
    await expect(page.getByRole('group', { name: 'Zoom' }).locator('svg')).toHaveCount(2)

    await page.goto('/executions')
    await noIcon(page.getByRole('button', { name: 'Filter', exact: true }))
  })
})

test.describe('F1: one icon stroke width', () => {
  const strokes = (page: Page): Promise<string[]> =>
    page
      .locator('svg[stroke="currentColor"]')
      .evaluateAll((svgs) => [...new Set(svgs.map((svg) => getComputedStyle(svg).strokeWidth))])

  test('Overview, with failed rows, offline workers and anomalies', async ({ page }) => {
    await openOverview(page, { anomalies: true })
    expect(await page.locator('svg[stroke="currentColor"]').count()).toBeGreaterThan(5)
    expect(await strokes(page)).toEqual(['2px'])
  })

  test('task page with the stuck callout', async ({ page }) => {
    const task = createSuccessTask('media.tasks.transcode_upload')
    task.anomaly = 'stuck'
    task.state = 'STARTED'
    task.hostname = 'celery@gpu-2'
    const api = await setupMockApi(page, { useDefaults: false })
    api.addTasks([task])
    api.setAnomalies([
      createAnomaly('stuck', {
        task_id: task.task_id,
        name: task.name,
        hostname: 'celery@gpu-2',
        elapsed_ms: 41 * 60_000,
        threshold_ms: 66 * 60_000,
      }),
    ])
    await page.goto(`/tasks/${task.task_id}`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByTestId('anomaly-callout')).toBeVisible()
    expect(await strokes(page)).toEqual(['2px'])
  })

  test('flow diagram glyphs', async ({ page }) => {
    const graph = reallocationFlow()
    await page.setViewportSize({ width: 1280, height: 900 })
    await setupMockApi(page, { useDefaults: false })
    await serveFlow(page, graph)
    await page.routeWebSocket(/\/ws$/, (ws) => ws.close())
    await page.goto(`/flows/${encodeURIComponent(graph.root_id)}`)
    await flowNode(page, 'root').waitFor({ state: 'attached' })
    expect(await page.locator('svg[stroke="currentColor"]').count()).toBeGreaterThan(5)
    expect(await strokes(page)).toEqual(['2px'])
  })
})

test.describe('Weight roles: nothing bolder than 600', () => {
  /** Elements of the app frame (not the dev-only router devtools) that draw text. */
  const weights = (page: Page): Promise<{ tag: string; weight: string; text: string }[]> =>
    page.evaluate(() => {
      const out: { tag: string; weight: string; text: string }[] = []
      for (const el of document.querySelector('#root > div')?.querySelectorAll('*') ?? []) {
        const own = [...el.childNodes]
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent?.trim() ?? '')
          .join('')
        if (own === '') continue
        out.push({
          tag: el.tagName.toLowerCase(),
          weight: getComputedStyle(el).fontWeight,
          text: own.slice(0, 40),
        })
      }
      return out
    })

  async function expectRoles(page: Page, atLeast = 50): Promise<void> {
    const found = await weights(page)
    expect(found.length).toBeGreaterThan(atLeast)
    expect(found.filter((f) => !['400', '500', '600'].includes(f.weight))).toEqual([])
    // 600 is the title role: page titles, card titles and the wordmark.
    expect(
      found.filter(
        (f) => f.weight === '600' && !['h1', 'h2'].includes(f.tag) && f.text !== 'stemtrace',
      ),
    ).toEqual([])
  }

  test('Overview', async ({ page }) => {
    await openOverview(page, { anomalies: true })
    await expect(page.getByRole('table', { name: 'Task health by group' })).toBeVisible()
    await expectRoles(page)
  })

  test('Workers', async ({ page }) => {
    await setupMockApi(page)
    await page.goto('/workers')
    await expect(page.getByRole('columnheader', { name: 'Hostname' })).toBeVisible()
    await expectRoles(page, 25)
  })

  test('Task page', async ({ page }) => {
    await openTask(page, successTask({ queue_wait_ms: 1000, runtime_ms: 2000 }))
    await expect(page.getByRole('region', { name: 'Timing' })).toBeVisible()
    await expectRoles(page)
  })

  test('Executions and Registry', async ({ page }) => {
    await setupMockApi(page)
    await page.goto('/executions')
    await expect(page.locator('[data-column-header]').first()).toBeVisible()
    await expectRoles(page)
    await page.goto('/registry')
    await expect(page.getByRole('columnheader', { name: 'Task' })).toBeVisible()
    await expectRoles(page)
  })
})

test.describe('The exception count in the triage panel', () => {
  test('is a figure: sans, tabular, 500, ink', async ({ page }) => {
    await openOverview(page)
    await page.getByRole('button', { name: 'ValueError', exact: true }).click()
    const count = page
      .getByRole('complementary')
      .locator('dt', { hasText: 'Failures' })
      .locator('xpath=following-sibling::dd[1]//b')
    await expect(count).toBeVisible()
    await expect(count).not.toHaveCSS('font-family', /Mono/)
    await expect(count).toHaveCSS('font-family', /Inter Variable/)
    await expect(count).toHaveCSS('font-weight', '500')
    await expect(count).toHaveCSS('font-variant-numeric', /tabular-nums/)
    await expect(count).toHaveCSS('color', await tokenColour(page, 'ink'))
  })
})

test.describe('Skeleton blocks', () => {
  test('use the skeleton token', async ({ page }) => {
    await setupMockApi(page)
    await page.route('**/api/tasks*', () => new Promise(() => {}))
    await page.goto('/executions')
    const block = page.locator('[data-skeleton-block]').first()
    await expect(block).toBeVisible()
    await expect(block).toHaveCSS('background-color', await tokenColour(page, 'skeleton'))
  })
})
