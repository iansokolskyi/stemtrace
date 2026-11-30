import { expect, test } from '@playwright/test'

import { baselineHint, baselineNote } from '../src/components/overview/model'

/** The words on a KPI tile that says how far a value is from the window before it. No browser. */

test.describe('a value with nothing earlier to compare with', () => {
  test('the note says Above baseline, not a lone word', () => {
    expect(baselineNote('warn', 3, 0)).toBe('Above baseline')
    expect(baselineNote('bad', 3, 0)).toBe('Above baseline')
  })

  test('the tooltip is one sentence, with no label and colon', () => {
    expect(baselineHint('warn', 3, 0)).toBe('The earlier window had none.')
  })
})

test.describe('a value against an earlier one', () => {
  test('keeps its ratio and percentage notes and their tooltips', () => {
    expect(baselineNote('warn', 140, 100)).toBe('+40%')
    expect(baselineHint('warn', 140, 100)).toBe('Above baseline: +40%')
    expect(baselineNote('bad', 300, 100)).toBe('3.0×')
    expect(baselineHint('bad', 300, 100)).toBe('Well above baseline: 3.0×')
    expect(baselineHint('ok', 100, 100)).toBe('In baseline')
    expect(baselineNote('ok', 100, 100)).toBe('')
  })
})
