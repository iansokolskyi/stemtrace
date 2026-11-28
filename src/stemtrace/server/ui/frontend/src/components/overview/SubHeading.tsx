import type { ReactElement } from 'react'

interface SubHeadingProps {
  title: string
  /** Shown as a muted figure beside the title; nothing at 0 or when unknown. */
  count: number | undefined
  testId: string
}

/**
 * The heading of one list in a card that holds two (13/500 ink, more room above than below).
 * The count is a sibling of the heading, so the heading's accessible name stays the title.
 */
export function SubHeading({ title, count, testId }: SubHeadingProps): ReactElement {
  return (
    <div className="flex items-baseline gap-2 px-4 pt-3 pb-2.5">
      <h3 className="m-0 text-body font-medium text-ink">{title}</h3>
      {count !== undefined && count > 0 && (
        <span data-testid={testId} className="text-small text-muted tabular-nums">
          {count}
        </span>
      )}
    </div>
  )
}
