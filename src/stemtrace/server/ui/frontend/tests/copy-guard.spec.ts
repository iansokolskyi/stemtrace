import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

import { sourceProblems } from '../scripts/copy-rules.mjs'

/**
 * The copy guard (`npm run check`) must flag every way of gluing UI text with `·`, `•`, `|` or a
 * spaced slash, and pass text that has none. Snippets live in `fixtures/copy-mutants.json`; no
 * browser is used. The last test runs the guard over `src`, which must be clean.
 */

const fixtures: { fail: string[]; pass: string[] } = JSON.parse(
  readFileSync(new URL('./fixtures/copy-mutants.json', import.meta.url), 'utf8'),
)

for (const snippet of fixtures.fail) {
  test(`copy guard flags ${snippet}`, () => {
    expect(sourceProblems(snippet).length).toBeGreaterThan(0)
  })
}

for (const snippet of fixtures.pass) {
  test(`copy guard passes ${snippet}`, () => {
    expect(sourceProblems(snippet)).toEqual([])
  })
}

test('copy guard passes over src', () => {
  // Throws, with the guard's report, when any joiner is left in src
  expect(() =>
    execFileSync('node', ['scripts/check-copy.mjs'], { stdio: 'pipe', timeout: 60_000 }),
  ).not.toThrow()
})
