import { expect, type Locator, type Page, test } from '@playwright/test'

import { openOverview } from './fixtures/open-overview'

/** From 1280 px the triage panel pushes the page instead of covering it. Mock mode only. */

test.skip(process.env.E2E_MODE === 'real', 'Mock-only test')

test.describe('Triage panel pushes the page', () => {
  const PANEL = '/?panel=exception%3AValueError'

  /** The page's own element at the middle of each edge-ward point of `target` is the target's. */
  const uncovered = (target: Locator): Promise<boolean> =>
    target.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const points = [
        [r.x + r.width / 2, r.y + r.height / 2],
        [r.x + r.width - 4, r.y + r.height / 2],
        [r.x + r.width - 4, r.y + 4],
      ]
      return points.every(([x, y]) => {
        const hit = document.elementFromPoint(x, y)
        return hit !== null && el.contains(hit)
      })
    })

  const mainWidth = (page: Page): Promise<number> =>
    page.locator('#main').evaluate((el) => el.getBoundingClientRect().width)

  for (const width of [1280, 1600]) {
    test(`at ${width} px the Anomalies tile and the chart are not covered by the open panel`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await openOverview(page, PANEL)
      await expect(page.getByTestId('triage-panel')).toBeVisible()
      const tile = page.getByRole('button', { name: /^Anomalies/ })
      await expect(tile).toBeVisible()
      expect(await uncovered(tile)).toBe(true)
      expect(await uncovered(page.getByTestId('runs-chart'))).toBe(true)
      const lastBar = page.getByTestId('chart-bar').last()
      expect(await uncovered(lastBar)).toBe(true)
    })
  }

  // The cards lay out by their column's width, so the narrowed page reflows instead of squeezing
  for (const [width, perRow] of [
    [1280, 2],
    [1600, 3],
  ] as const) {
    test(`at ${width} px with the panel open the six tiles are ${perRow} to a row and nothing spills out`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await openOverview(page, PANEL)
      await expect(page.getByTestId('triage-panel')).toBeVisible()
      const tiles = page.getByTestId('kpi-tiles').locator('> *')
      await expect(tiles).toHaveCount(6)
      const boxes = await tiles.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect()
          const spill = [...el.querySelectorAll('*')].filter(
            (child) => child.getBoundingClientRect().right > r.right + 0.5,
          ).length
          return { y: Math.round(r.y), spill }
        }),
      )
      expect(new Set(boxes.map((b) => b.y)).size).toBe(6 / perRow)
      expect(boxes.map((b) => b.spill)).toEqual([0, 0, 0, 0, 0, 0])
    })
  }

  test('below 1280 px the panel stays an overlay and the page keeps its width', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1200, height: 900 })
    await openOverview(page)
    const closed = await mainWidth(page)
    await page.goto(PANEL)
    await expect(page.getByTestId('triage-panel')).toBeVisible()
    expect(await mainWidth(page)).toBe(closed)
  })

  test('at 1280 px the page narrows while the panel is open and gets its width back on close', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await openOverview(page)
    const closed = await mainWidth(page)
    await page.goto(PANEL)
    const panel = page.getByTestId('triage-panel')
    await expect(panel).toBeVisible()
    const panelBox = await panel.boundingBox()
    const mainBox = await page.locator('#main').boundingBox()
    // The page's content ends where the panel begins
    expect((mainBox?.x ?? 0) + (mainBox?.width ?? 0)).toBeLessThanOrEqual(panelBox?.x ?? 0)
    expect(await mainWidth(page)).toBeLessThan(closed)
    await panel.getByRole('button', { name: /Close triage panel/ }).click()
    await expect(panel).toHaveCount(0)
    expect(await mainWidth(page)).toBe(closed)
  })

  test('the expanded panel overlays instead of squeezing the page to nothing', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await openOverview(page, PANEL)
    const pushed = await mainWidth(page)
    await page.getByTestId('triage-panel').getByRole('button', { name: 'Expand' }).click()
    expect(await mainWidth(page)).toBeGreaterThan(pushed)
  })
})
