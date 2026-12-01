import { clsx } from 'clsx'
import type { MouseEvent, ReactElement, ReactNode } from 'react'

/**
 * A row's link stretched over the whole row (the row is `relative`): it holds no `title`, so
 * every titled element in the row, the task name included, shows its own on hover.
 */
export function rowLink(className?: string): { className: string; 'data-row-link': '' } {
  return { className: clsx(className, 'after:absolute after:inset-0'), 'data-row-link': '' }
}

/** Clicks the row's link, for a raised element that sits outside it (the link serves the keyboard). */
function openRow(event: MouseEvent<HTMLElement>): void {
  for (let el = event.currentTarget.parentElement; el; el = el.parentElement) {
    const link = el.querySelector<HTMLElement>('[data-row-link]')
    if (link) {
      link.click()
      return
    }
  }
}

/** A titled element in an overlaid row: above the overlay so its `title` shows; a click opens the row. */
export function RowTip({
  title,
  className,
  testId,
  children,
}: {
  title: string | undefined
  className?: string
  testId?: string
  children: ReactNode
}): ReactElement {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the row's link is the keyboard and screen-reader stop
    <span
      title={title}
      data-testid={testId}
      onClick={openRow}
      className={clsx('relative z-1 cursor-pointer', className)}
    >
      {children}
    </span>
  )
}
