import { expect, test } from '@playwright/test'

import { COLLAPSE_AT, layoutFlow } from '../src/components/flow/layoutFlow'
import { capture, group, node } from './fixtures/flow-graphs'

/**
 * `celery.chord_unlock`, Celery's own poll task, is a child of the chord that is drawn among its
 * members but is not one of them: no member count, shared name, state count or "+N more" includes
 * it, and a collapsed chord keeps it in view. No browser: the layout is pure.
 */

/** A chord of `count` `app.add` members with a `celery.chord_unlock` child at `position`. */
function chordWithUnlock(
  count: number,
  position: number,
  states: Record<number, string> = {},
  unlockState = 'SUCCESS',
): ReturnType<typeof group> {
  const nodes = group(count, states, 'CHORD')
  nodes.unlock = node({ task_id: 'unlock', name: 'celery.chord_unlock', state: unlockState })
  // first_seen orders the heads, so the unlock is the `position`th by time
  const heads = nodes.g.children.filter((id) => id !== 'unlock')
  heads.splice(Math.min(position, heads.length), 0, 'unlock')
  nodes.g.children = heads
  for (const [i, id] of heads.entries()) {
    nodes[id].first_seen = new Date(2026, 0, 1, 0, 0, i).toISOString()
    nodes[id].name = id === 'unlock' ? 'celery.chord_unlock' : 'app.add'
  }
  return nodes
}

test.describe('layoutFlow: chord_unlock is not a member', () => {
  test('the recorded chord@chord_unlock is a chord of 3 add and still draws the unlock', () => {
    const { root_id, nodes } = capture('chord@chord_unlock')
    const layout = layoutFlow(nodes, root_id, new Set())
    const box = layout.containers.find((entry) => entry.id === root_id)

    expect(box).toMatchObject({ memberCount: 3, sharedName: 'add', other: 0 })
    expect(layout.tasks.filter((task) => task.containerId === root_id)).toHaveLength(4)
  })

  for (const count of [3, 12, 13, 20]) {
    for (const position of [0, 1, 99]) {
      test(`a chord of ${count} with the unlock at ${position} has ${count} members and keeps the unlock in view`, () => {
        const layout = layoutFlow(chordWithUnlock(count, position), 'g', new Set())

        expect(layout.containers[0]).toMatchObject({
          memberCount: count,
          sharedName: 'add',
          failed: 0,
          other: 0,
          collapsible: count > COLLAPSE_AT,
        })
        const drawn = layout.tasks.map((task) => task.id)
        expect(drawn).toContain('unlock')
        expect(layout.tasks.find((task) => task.id === 'unlock')?.sharedTask).toBe(false)
        if (count > COLLAPSE_AT) {
          // 3 members and the unlock are drawn; the other members are behind "+N more"
          expect(layout.more[0]).toMatchObject({ hiddenCount: count - 3 })
          expect(drawn).toHaveLength(4)
        } else {
          expect(drawn).toHaveLength(count + 1)
        }
      })
    }
  }

  test('a failed unlock stays drawn but is not a failed member', () => {
    const layout = layoutFlow(chordWithUnlock(13, 0, {}, 'FAILURE'), 'g', new Set())

    expect(layout.containers[0]).toMatchObject({ memberCount: 13, failed: 0, succeeded: 13 })
    expect(layout.tasks.map((task) => task.id)).toContain('unlock')
  })
})
