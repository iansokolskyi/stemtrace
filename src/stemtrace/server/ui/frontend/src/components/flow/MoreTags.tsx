import type { ReactElement } from 'react'
import { IconGlyph } from '@/components/Icon'
import { stateLook } from '@/components/StatusChip'
import type { StateCount } from './layoutFlow'

const ICON = 12
const ICON_GAP = 3
const DIGIT_W = 6.6
const TAG_GAP = 8

/** The width a tag takes: its icon, then the count. */
const tagWidth = ({ count }: StateCount): number =>
  ICON + ICON_GAP + String(count).length * DIGIT_W + TAG_GAP

/** The room the most severe tag needs, the one a "+N more" row always draws. */
export const leastTagsWidth = (counts: readonly StateCount[]): number =>
  counts.length === 0 ? 0 : tagWidth(counts[0]) - TAG_GAP

/**
 * The hidden members of a "+N more" row or block, one tag per state: the state's icon and its
 * count, nothing else. Tags are drawn left to right from `x`; one that would pass `x + room`
 * is left out (its state stays in the owner's accessible name).
 */
export function MoreTags({
  counts,
  x,
  y,
  room,
  className,
}: {
  counts: readonly StateCount[]
  x: number
  /** Top of the tag row; the tags are as tall as their icon. */
  y: number
  room: number
  className?: string
}): ReactElement {
  let left = x
  const drawn: { tag: StateCount; at: number }[] = []
  for (const tag of counts) {
    if (left + tagWidth(tag) - TAG_GAP > x + room) break
    drawn.push({ tag, at: left })
    left += tagWidth(tag)
  }
  return (
    <g data-testid="more-tags">
      {drawn.map(({ tag, at }) => {
        const word = stateLook(tag.state).word
        return (
          <g key={tag.state} data-testid="more-tag" data-state={tag.state} className={className}>
            <title>{`${tag.count} ${word}`}</title>
            <IconGlyph name={stateLook(tag.state).icon} x={at} y={y} size={ICON} />
            <text x={at + ICON + ICON_GAP} y={y + ICON - 2}>
              {tag.count}
            </text>
          </g>
        )
      })}
    </g>
  )
}
