import type { ReactElement } from 'react'
import type { FailureGroup } from '@/api/client'
import { Icon } from '@/components/Icon'
import { rowLink } from '@/components/rowLink'
import { TableSkeleton } from '@/components/TableSkeleton'
import { TaskName } from '@/components/TaskName'
import { exceptionId } from '@/components/triage/exceptionId'
import { openerProps, usePanel } from '@/components/triage/PanelContext'
import type { ViewState } from '@/hooks/useViewState'
import { failureLine } from '@/utils/failureMessage'
import { formatAgo, formatCount } from '@/utils/format'
import { AnomalyList } from './AnomalyList'
import type { OverviewAnomalies } from './anomalyData'
import { LoadError } from './LoadError'
import { SubHeading } from './SubHeading'

interface WhatsWrongProps {
  groups: FailureGroup[] | undefined
  /** The failures request's state; an error or loading shows instead of the table. */
  view: ViewState
  /** A refresh failed with earlier data held: neither the counts nor "No failures" are current. */
  stale: boolean
  /** Undefined while loading and when the server has no anomalies endpoint. */
  anomalies: OverviewAnomalies | undefined
  /** The anomalies request failed (an older server answers 404): it has answered, with nothing. */
  anomaliesFailed: boolean
}

const TH = 'th-band h-9 whitespace-nowrap px-2.5 text-left first:pl-4 last:pr-4'
const TD = 'px-2.5 py-1 text-small first:pl-4 last:pr-4'

/**
 * Failures grouped by exception class and the anomalies now, each row opening in the triage
 * panel. Always present: a skeleton until both are known, then "No failures" when neither exists.
 */
export function WhatsWrong({
  groups,
  view,
  stale,
  anomalies,
  anomaliesFailed,
}: WhatsWrongProps): ReactElement {
  const panel = usePanel()
  const count = groups?.length ?? 0
  const failuresNone = groups !== undefined && count === 0
  const hasAnomalies = (anomalies?.total ?? 0) > 0
  // The card's structure depends on both queries, so it shows a skeleton until each has answered
  // or failed; the table then never moves on load.
  const pending =
    (groups === undefined && view.phase !== 'error') ||
    (anomalies === undefined && !anomaliesFailed)
  return (
    <section aria-labelledby="h-wrong" className="mb-4 min-w-0 rounded-lg bg-surface">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-4 pt-4 pb-3.5">
        <h2 id="h-wrong" className="text-title font-semibold">
          What’s wrong
        </h2>
      </div>
      {pending ? (
        <TableSkeleton label="failures" rows={3} bare />
      ) : (
        <div
          className={
            hasAnomalies
              ? 'border-t border-rule @min-[1250px]:grid @min-[1250px]:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]'
              : ''
          }
        >
          <div className="min-w-0">
            {hasAnomalies && (
              <SubHeading
                title="Failures"
                count={groups !== undefined && !stale ? count : undefined}
                testId="failures-count"
              />
            )}
            {view.phase === 'error' ? (
              <LoadError what="the failures" view={view} />
            ) : failuresNone ? (
              <p className="m-0 flex items-center gap-2 px-4 py-3 text-small text-muted">
                <Icon name="check" size={16} />
                No failures
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table aria-label="Failures" className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th scope="col" className={TH}>
                        Exception
                      </th>
                      <th scope="col" className={TH}>
                        Task
                      </th>
                      <th scope="col" className={`${TH} text-right`}>
                        Runs
                      </th>
                      <th scope="col" className={TH}>
                        Last seen
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {(groups ?? []).map((group) => {
                      const message = failureLine(group)
                      return (
                        <tr
                          key={group.exception_type ?? ''}
                          className="relative border-b border-rule last:border-b-0 hover:bg-hover has-[[data-on]]:bg-[color-mix(in_srgb,var(--ink)_10%,var(--surface))]"
                        >
                          <td className={TD}>
                            <button
                              type="button"
                              {...openerProps(panel, {
                                kind: 'exception',
                                id: exceptionId(group.exception_type),
                              })}
                              // The overlay covers the message line, so the hover text lives here.
                              title={message}
                              {...rowLink('text-body font-medium text-ink')}
                            >
                              {group.exception_type ?? 'No exception class'}
                            </button>
                            {message && (
                              <div
                                data-testid="failure-message"
                                className="max-w-[300px] truncate text-small text-muted"
                              >
                                {message}
                              </div>
                            )}
                          </td>
                          <td className={`${TD} max-w-[320px]`}>
                            {/* Above the row's overlay so the name's own tooltip shows; the click
                                still opens the row (the overlay button serves the keyboard) */}
                            <button
                              type="button"
                              tabIndex={-1}
                              aria-hidden="true"
                              onClick={() =>
                                panel.open({
                                  kind: 'exception',
                                  id: exceptionId(group.exception_type),
                                })
                              }
                              className="relative z-1 block max-w-full cursor-pointer text-left"
                            >
                              <TaskName name={group.task_names[0] ?? ''} />
                            </button>
                            {group.task_names.length > 1 && (
                              <span className="text-muted">
                                +{group.task_names.length - 1} more
                              </span>
                            )}
                          </td>
                          <td className={`${TD} text-right font-medium tabular-nums`}>
                            {formatCount(group.count)}
                          </td>
                          <td className={`${TD} whitespace-nowrap text-muted`}>
                            {formatAgo(group.last_seen)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {anomalies && hasAnomalies && <AnomalyList anomalies={anomalies} stale={stale} />}
        </div>
      )}
    </section>
  )
}
