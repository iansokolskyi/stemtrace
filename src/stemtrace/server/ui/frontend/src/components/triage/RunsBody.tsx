import { Link } from '@tanstack/react-router'
import type { ReactElement } from 'react'
import { endsOpen } from '@/components/overview/model'
import { Tag } from '@/components/Tag'
import { formatCount, formatPercent } from '@/utils/format'
import { useEntryView } from './PanelContext'
import { BUTTON_QUIET, Figures, type PanelData, rangeOf, Section } from './PanelParts'
import { STATE_CHIPS } from './panelState'
import { RunRows } from './RunRows'
import { decodeScope, scopeFilters } from './runsScope'

interface RunsBodyProps {
  id: string
  data: PanelData
}

/**
 * The runs of a bar, a brushed span, a KPI tile or one task name: the full-rate counts of the
 * span when the chart has them, then the runs themselves with the state chips that narrow them.
 */
export function RunsBody({ id, data }: RunsBodyProps): ReactElement {
  const scope = decodeScope(id)
  const [view, setView] = useEntryView()
  // A tile fixes its state: the URL's chips do not apply to it
  const scopeState = scope?.state
  const chosen = scopeState ? [] : (view.states ?? [])
  const setChosen = (next: (now: string[]) => string[]) =>
    setView((now) => ({ ...now, states: next(now.states ?? []) }))
  if (!scope)
    return <p className="m-0 pt-4 text-small text-muted">This link does not name any runs.</p>

  const span =
    scope.from && scope.to
      ? data.buckets.filter(
          (b) =>
            Date.parse(b.start) >= Date.parse(scope.from ?? '') &&
            Date.parse(b.start) < Date.parse(scope.to ?? ''),
        )
      : []
  const success = span.reduce((sum, b) => sum + b.success, 0)
  const failure = span.reduce((sum, b) => sum + b.failure, 0)
  const retry = span.reduce((sum, b) => sum + b.retry, 0)
  const outcomes = span.reduce((sum, b) => sum + b.outcomes, 0)

  // A span's upper bound depends on which bucket is last, so it waits for the series; if the
  // series fails it lists with no bound (a superset) and says so
  const isSpan = scope.to !== undefined
  const waiting = isSpan && data.seriesStatus === 'loading'
  const chartFailed = isSpan && data.seriesStatus === 'failed'
  const unbounded = chartFailed || (isSpan && endsOpen(data.buckets, scope.to ?? ''))
  const filters = scopeFilters(scope, unbounded)
  // A tile fixes its state; the chips narrow a span or a name
  const chipsShown = !scope.state
  if (chosen.length) filters.state = chosen.join(',')

  const wholeWindow = scope.kind === 'kpi' || scope.kind === 'name'
  const toExecutions = wholeWindow
    ? {
        state: scope.state,
        name_exact: scope.name,
        range: rangeOf(scope.within),
      }
    : null

  return (
    <>
      {span.length > 0 && (
        <Section>
          <Figures
            items={[
              { label: 'Success', value: formatCount(success) },
              { label: 'Failure', value: formatCount(failure), loud: failure > 0 },
              { label: 'Retry', value: formatCount(retry) },
              { label: 'Failure rate', value: formatPercent(outcomes ? failure / outcomes : 0) },
            ]}
          />
        </Section>
      )}
      <Section title="Runs">
        {chipsShown && (
          <fieldset
            aria-label="Filter by state"
            className="m-0 mb-2 flex min-w-0 flex-wrap gap-1.5 border-0 p-0"
          >
            <Chip pressed={chosen.length === 0} onClick={() => setChosen(() => [])}>
              All
            </Chip>
            {STATE_CHIPS.map((state) => (
              <Chip
                key={state}
                pressed={chosen.includes(state)}
                onClick={() =>
                  setChosen((now) =>
                    now.includes(state) ? now.filter((s) => s !== state) : [...now, state],
                  )
                }
              >
                {state.charAt(0) + state.slice(1).toLowerCase()}
              </Chip>
            ))}
          </fieldset>
        )}
        {chartFailed && (
          <div data-testid="chart-unavailable" className="mb-2">
            <Tag title="This list has no upper time limit">Chart unavailable</Tag>
          </div>
        )}
        {scope.sort && (
          <p
            data-testid="runs-order"
            title="Runs the tile does not count come last"
            className="mb-2 text-small text-muted"
          >
            {scope.sort === 'runtime' ? 'Slowest first' : 'Longest wait first'}
          </p>
        )}
        <RunRows filters={filters} enabled={!waiting} />
        {toExecutions && !scope.sort && (
          <div className="mt-2.5">
            <Link to="/executions" search={toExecutions} className={BUTTON_QUIET}>
              Open in Executions
            </Link>
          </div>
        )}
      </Section>
    </>
  )
}

function Chip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean
  onClick: () => void
  children: string
}): ReactElement {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className="inline-flex h-[26px] items-center rounded-[3px] bg-raised px-2.5 text-small font-medium text-muted hover:bg-press hover:text-ink aria-pressed:bg-ink aria-pressed:text-on-ink"
    >
      {children}
    </button>
  )
}
