import { clsx } from 'clsx'
import type { MouseEvent, ReactElement, ReactNode } from 'react'

/**
 * A row's link stretched over the whole row (the row is `relative`). It holds a `title` only when
 * the row has no other titled element, so every titled element shows its own on hover.
 */
export function rowLink(className?: string): { className: string; 'data-row-link': '' } {
  return { className: clsx(className, 'after:absolute after:inset-0'), 'data-row-link': '' }
}

/**
 * Clicks the row's link for a raised element that sits outside it (the link serves the keyboard).
 * The click keeps the modifiers (Ctrl, Cmd and Shift open a new tab or window). A middle click
 * opens a new tab only when the row link is an anchor; on a button row it does nothing, as a
 * middle click on that button does.
 */
function openRow(event: MouseEvent<HTMLElement>): void {
  const middle = event.button === 1
  for (let el = event.currentTarget.parentElement; el; el = el.parentElement) {
    const link = el.querySelector<HTMLElement>('[data-row-link]')
    if (link) {
      if (middle && !(link instanceof HTMLAnchorElement)) return
      link.dispatchEvent(
        new window.MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          view: window,
          ctrlKey: event.ctrlKey || middle,
          metaKey: event.metaKey || middle,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        }),
      )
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
  // The outer span only forwards a pointer click to the row's link, which keyboards and screen
  // readers already reach, so it is presentational; the inner span keeps the title.
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the row's link is the keyboard and screen-reader stop
    <span
      role="presentation"
      onClick={openRow}
      onAuxClick={(event) => {
        if (event.button === 1) openRow(event)
      }}
      className={clsx('relative z-1 cursor-pointer', className)}
    >
      <span title={title} data-testid={testId}>
        {children}
      </span>
    </span>
  )
}
