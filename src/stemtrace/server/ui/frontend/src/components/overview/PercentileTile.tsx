import type { ReactElement, ReactNode } from 'react'
import type { PercentileKpi, RunSort } from '@/api/client'
import { Fact, Tag } from '@/components/Tag'
import { openerProps, usePanel } from '@/components/triage/PanelContext'
import { encodeScope, type RunsScope } from '@/components/triage/runsScope'
import { formatCount, formatSpan } from '@/utils/format'
import {
  baselineHint,
  baselineNote,
  gradeOf,
  P95_MIN_RISE_MS,
  P95_MIN_SAMPLES,
  ZERO_P95_HINT,
} from './model'
import { Sparkline } from './Sparkline'
import { TILE, TileFace } from './TileFace'

interface PercentileTileProps {
  label: string
  /** The order its runs open in: the sample the tile takes its p95 from. */
  sort: RunSort
  /** What the panel calls the runs it opens. */
  panelLabel: string
  /** `warn` and `bad` ratios of a rise over the window before. */
  thresholds: readonly [number, number]
  kpi: PercentileKpi | undefined
  /** The p95 per bucket, when the series has it. */
  series: readonly (number | null)[] | undefined
  /** The Overview's window (`6h`); none for All, which compares nothing. */
  within: string | undefined
}

/**
 * A p95 tile: the window's p95, graded against the window before it only when both windows hold
 * enough runs, and a click that opens the runs behind it, slowest first.
 */
export function PercentileTile({
  label,
  sort,
  panelLabel,
  thresholds,
  kpi,
  series,
  within,
}: PercentileTileProps): ReactElement {
  const panel = usePanel()
  const scope: RunsScope = { kind: 'kpi', within, label: panelLabel, sort }
  const [warn, bad] = thresholds

  let value = ''
  let note = ''
  let noteHint: string | undefined
  let sub: ReactNode = null
  let grade: ReturnType<typeof gradeOf> = 'ok'
  if (kpi && kpi.value === null) {
    value = 'No data'
  } else if (kpi?.value != null) {
    value = formatSpan(kpi.value)
    const comparable =
      within !== undefined &&
      kpi.baseline !== null &&
      kpi.samples >= P95_MIN_SAMPLES &&
      kpi.baseline_samples >= P95_MIN_SAMPLES
    if (comparable && kpi.baseline !== null) {
      // A p95 is whole milliseconds, and a few ms is noise: grade only a rise of at least
      // P95_MIN_RISE_MS (from a 0 ms baseline that is "Above baseline", with no ratio), or a fall
      // from a baseline above 0 ("In baseline")
      const rise = kpi.value - kpi.baseline
      const real = rise >= P95_MIN_RISE_MS || (rise <= 0 && kpi.baseline > 0)
      if (real) {
        grade = gradeOf(kpi.value, kpi.baseline, warn, bad)
        note = baselineNote(grade, kpi.value, kpi.baseline)
        // A p95 of 0 ms is a measurement, not an empty window: the rate tiles' words don't fit
        noteHint = kpi.baseline <= 0 ? ZERO_P95_HINT : baselineHint(grade, kpi.value, kpi.baseline)
      }
      sub = <Fact label="Earlier">{formatSpan(kpi.baseline)}</Fact>
    } else if (kpi.samples > 0) {
      sub = (
        <Tag title="The runs this p95 comes from">
          {formatCount(kpi.samples)} {kpi.samples === 1 ? 'run' : 'runs'}
        </Tag>
      )
    }
  }

  return (
    <button
      type="button"
      {...openerProps(panel, { kind: 'runs', id: encodeScope(scope) })}
      className={TILE}
      data-grade={grade}
    >
      <TileFace
        label={label}
        value={value}
        grade={grade}
        note={note}
        noteHint={noteHint}
        noteIcon="up"
        sub={sub}
        spark={series ? <Sparkline values={series} height={26} grade={grade} /> : undefined}
      />
    </button>
  )
}
