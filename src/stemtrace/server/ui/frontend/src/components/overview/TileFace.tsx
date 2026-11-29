import { clsx } from 'clsx'
import type { ReactElement, ReactNode } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import type { Grade } from './model'

/** A tile's grade: off baseline (`warn`, `bad`) or, for the Anomalies tile, `anomaly`. */
export type TileGrade = Grade | 'anomaly'

export const TILE =
  'flex min-w-0 flex-col gap-[3px] rounded-lg bg-surface px-3.5 pt-3.5 pb-2.5 text-left text-ink hover:bg-[color-mix(in_srgb,var(--ink)_6%,var(--surface))] data-[on]:outline-2 data-[on]:-outline-offset-2 data-[on]:outline-ink'

const VALUE_TONE: Record<TileGrade, string> = {
  ok: '',
  warn: 'text-retry-t',
  bad: 'text-failure-t',
  anomaly: 'text-anomaly-t',
}
const NOTE_BLOCK: Record<Exclude<TileGrade, 'ok'>, string> = {
  anomaly: 'bg-anomaly text-on-anomaly',
  warn: 'retry-hatch text-on-retry',
  bad: 'bg-failure text-on-failure',
}

interface TileFaceProps {
  label: string
  value: ReactNode
  grade: TileGrade
  /** The loud line under the value: a delta, a tag or a count; nothing when normal. */
  note: ReactNode
  /** The words behind the note, as its tooltip. */
  noteHint?: string
  noteIcon: IconName
  /** Muted facts under the note, as separate elements. */
  sub?: ReactNode
  spark?: ReactNode
}

/** What every tile shows: label, value, the note (loud only when off baseline), the earlier value, a graphic. */
export function TileFace({
  label,
  value,
  grade,
  note,
  noteHint,
  noteIcon,
  sub,
  spark,
}: TileFaceProps): ReactElement {
  return (
    <>
      <span className="block text-small font-medium text-muted">{label}</span>
      <span
        className={clsx(
          'block text-figure leading-[1.15] font-medium tracking-[-0.02em]',
          VALUE_TONE[grade],
        )}
      >
        {value}
      </span>
      <span
        className={clsx(
          'flex h-12 items-start gap-1.5 overflow-hidden text-small',
          grade === 'ok' ? 'text-muted' : 'font-medium text-ink',
        )}
      >
        {grade !== 'ok' && (
          <span
            className={clsx(
              'inline-flex size-4 flex-none items-center justify-center rounded-[3px]',
              NOTE_BLOCK[grade],
            )}
          >
            <Icon name={noteIcon} size={12} />
          </span>
        )}
        <span title={noteHint} className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]">
          {note}
        </span>
      </span>
      <span className="flex min-h-4 min-w-0 items-center gap-1.5 text-small text-muted">{sub}</span>
      <span className="mt-1.5 block h-[26px]">{spark}</span>
    </>
  )
}
