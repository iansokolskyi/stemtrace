import { clsx } from 'clsx'
import type { ReactElement, ReactNode } from 'react'

/** A fact that is only sometimes true (R3): the caller renders it only when it is. */
export function Tag({
  children,
  title,
  tone = 'quiet',
  testId,
  className,
}: {
  children: ReactNode
  title?: string
  /** `loud` for a fact that needs a look, such as a failure count. */
  tone?: 'quiet' | 'loud'
  testId?: string
  className?: string
}): ReactElement {
  return (
    <span
      data-testid={testId}
      title={title}
      className={clsx(
        'inline-flex h-5 items-center whitespace-nowrap rounded-[5px] bg-raised px-[7px] text-small',
        tone === 'loud' ? 'font-medium text-failure-t' : 'text-muted',
        className,
      )}
    >
      {children}
    </span>
  )
}

/** A row of tags. */
export function Tags({
  children,
  className,
  testId,
}: {
  children: ReactNode
  className?: string
  testId?: string
}): ReactElement {
  return (
    <span data-testid={testId} className={clsx('flex flex-wrap items-center gap-1.5', className)}>
      {children}
    </span>
  )
}

/** The metadata line under a row's primary line: separate elements divided by a CSS rule (R3). */
export function Meta({
  children,
  className,
  testId,
}: {
  children: ReactNode
  className?: string
  testId?: string
}): ReactElement {
  return (
    <span
      data-testid={testId}
      className={clsx(
        'flex min-w-0 flex-wrap items-center text-small text-muted [&>*+*]:ml-2 [&>*+*]:border-l [&>*+*]:border-rule [&>*+*]:pl-2',
        className,
      )}
    >
      {children}
    </span>
  )
}

/** A labelled value in a metadata line: a muted label beside its value. */
export function Fact({
  label,
  children,
  title,
}: {
  label: string
  children: ReactNode
  title?: string
}): ReactElement {
  return (
    <span title={title} className="inline-flex min-w-0 items-baseline gap-1">
      <span className="text-muted">{label}</span>{' '}
      <span className="min-w-0 text-ink">{children}</span>
    </span>
  )
}
