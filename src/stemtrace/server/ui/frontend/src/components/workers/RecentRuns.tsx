import { Link } from '@tanstack/react-router'
import { clsx } from 'clsx'
import { type ReactElement, useState } from 'react'
import type { ExecutionRow } from '@/api/client'
import { type Column, columnsFor } from '@/components/executions/columns'
import { RowTip, rowLink } from '@/components/rowLink'
import { Panel } from '@/components/task/Panel'
import type { ViewState } from '@/hooks/useViewState'
import { LoadFailure } from '../Notice'
import { StatusChip } from '../StatusChip'
import { TableSkeleton } from '../TableSkeleton'
import { TaskName } from '../TaskName'
import { NUM, TD, TH } from './workers'

interface RecentRunsProps {
  runs: ExecutionRow[] | undefined
  /** The worker page's recent-runs query: its page shows the stale line. */
  view: ViewState
}

/** The worker's latest runs: the Executions columns that have a value, each row opening its task. */
export function RecentRuns({ runs: held, view }: RecentRunsProps): ReactElement {
  const runs = held ?? []
  // Decided once, from the first runs that arrive, like the Executions table: a refetch never
  // adds or drops a column. The Worker column would repeat this page's own host on every row.
  const [columns, setColumns] = useState<Column[] | null>(null)
  if (columns === null && runs.length > 0) {
    setColumns(columnsFor(runs).filter((column) => column.id !== 'worker'))
  }

  return (
    <Panel title="Recent executions">
      {view.phase === 'loading' ? (
        <TableSkeleton label="recent executions" rows={3} bare />
      ) : view.phase === 'error' ? (
        <LoadFailure what="recent executions" view={view} />
      ) : runs.length === 0 || !columns ? (
        <p className="m-0 px-4 pt-2 pb-5 text-small text-muted">No executions</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] border-collapse">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th
                    key={column.id}
                    scope="col"
                    className={clsx(TH, column.align === 'right' && NUM)}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.task_id} className="relative border-t border-rule hover:bg-hover">
                  {columns.map((column) => (
                    <td
                      key={column.id}
                      className={clsx(
                        TD,
                        column.align === 'right' && NUM,
                        // The name takes the room the other columns leave, 180 px at least: the
                        // panel is about 690 px wide at 1280 and the seven columns need the rest;
                        // max-w-0 lets it shrink below its text
                        column.id === 'name' && 'w-full max-w-0 min-w-[180px]',
                        // A long queue name ("billing.reports.high_priority") would push Runtime
                        // and Started out of the panel: it is cut, and `title` has it in full
                        column.id === 'queue' && 'max-w-[112px] truncate',
                      )}
                    >
                      {column.id === 'state' ? (
                        <RowTip title={run.exception_type ?? undefined} className="inline-flex">
                          <StatusChip state={run.state} />
                        </RowTip>
                      ) : column.id === 'name' ? (
                        <Link
                          to="/tasks/$taskId"
                          params={{ taskId: run.task_id }}
                          aria-label={run.name}
                          {...rowLink('block')}
                        >
                          <TaskName name={run.name} />
                        </Link>
                      ) : (
                        <RowTip
                          title={column.id === 'queue' ? (run.queue ?? undefined) : undefined}
                          className={clsx(
                            column.id === 'queue' && 'font-mono',
                            (column.id === 'started' || column.id === 'queue_wait') && 'text-muted',
                          )}
                        >
                          {column.text?.(run)}
                        </RowTip>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}
