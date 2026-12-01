import { createFileRoute, Link } from '@tanstack/react-router'
import { clsx } from 'clsx'
import { useState } from 'react'
import { useRegistryPage } from '@/api/queries'
import { Icon } from '@/components/Icon'
import { LoadFailure } from '@/components/Notice'
import { PageHeader } from '@/components/PageHeader'
import { PageStale } from '@/components/PageStale'
import { RegistryStatus } from '@/components/registry/RegistryStatus'
import { matchesQuery, registeringWorkers } from '@/components/registry/registry'
import { RowTip, rowLink } from '@/components/rowLink'
import { TableSkeleton } from '@/components/TableSkeleton'
import { Tag, Tags } from '@/components/Tag'
import { TaskName } from '@/components/TaskName'
import { NUM, TD, TH } from '@/components/workers/workers'
import { useCarriedRange } from '@/hooks/useCarriedRange'
import { useViewState } from '@/hooks/useViewState'
import { formatAgo, formatCount, formatPercent, formatSpan } from '@/utils/format'

export const Route = createFileRoute('/registry')({
  component: RegistryPage,
  staticData: { crumb: 'Registry' },
})

// A not-registered row is tinted like the prototype's: anomaly at 9%, 15% under the pointer.
const PROBLEM_ROW =
  'bg-[color-mix(in_srgb,var(--anomaly)_9%,var(--surface))] hover:bg-[color-mix(in_srgb,var(--anomaly)_15%,var(--surface))]'

/** The window the stats columns cover, and the label that says so. */
const STATS_WITHIN = '6h'

/** A failure rate above this is shown loud, as the prototype does. */
const HIGH_FAILURE_RATE = 0.01

/** A runtime cell: empty while stats are unknown, a dash with no samples (the prototype's). */
function spanCell(statsKnown: boolean, ms: number | null | undefined): string {
  if (!statsKnown) return ''
  return ms == null ? '—' : formatSpan(ms)
}

function RegistryPage() {
  const registryQuery = useRegistryPage(STATS_WITHIN)
  const view = useViewState(registryQuery, 'registry')
  const page = registryQuery.data
  const data = page?.registry
  const stats = page?.stats
  // Joined by exact name. While loading, or when the request fails, no cell shows a number.
  const statsKnown = stats != null
  const statsByName = new Map(stats?.tasks.map((row) => [row.name, row]))
  const carried = useCarriedRange()
  const [query, setQuery] = useState('')
  const tasks = data?.tasks ?? []
  const shown = tasks.filter((task) => matchesQuery(task, query))
  // A group column only when some task has a real group: older servers send none, and a default
  // install sends "ungrouped" on every row
  const showGroup = tasks.some((task) => task.task_group && task.task_group !== 'ungrouped')

  return (
    <div className="space-y-4">
      <PageHeader title="Registry" />

      {tasks.length > 0 && (
        <div className="relative max-w-[360px]">
          <label htmlFor="registry-search" className="sr-only">
            Search the registry
          </label>
          <input
            id="registry-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search task name, group or status"
            autoComplete="off"
            className="h-8 w-full rounded-[3px] border-0 bg-raised pr-8 pl-2.5 text-small text-ink placeholder:text-muted"
          />
          <Icon
            name="search"
            size={14}
            className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted"
          />
        </div>
      )}

      <PageStale views={[view]} className="" />

      {view.phase === 'loading' ? (
        <TableSkeleton label="task registry" />
      ) : view.phase === 'error' ? (
        <LoadFailure what="the task registry" view={view} />
      ) : tasks.length === 0 ? (
        <div className="rounded-lg bg-surface px-4 py-10 text-center text-small text-muted">
          <p className="m-0">No tasks</p>
          <p className="m-0 mt-1">Run a Celery task to see it here.</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="rounded-lg bg-surface px-4 py-10 text-center text-small text-muted">
          No tasks match “{query.trim()}”.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg bg-surface">
          <table aria-label="Registry" className="w-full min-w-[820px] border-collapse">
            <thead>
              <tr>
                <th scope="col" className={TH}>
                  Task
                </th>
                {showGroup && (
                  <th scope="col" className={TH}>
                    Group
                  </th>
                )}
                <th scope="col" className={TH}>
                  Status
                </th>
                <th scope="col" title="Last 6 hours" className={clsx(TH, NUM)}>
                  Runs
                </th>
                <th scope="col" className={clsx(TH, NUM)}>
                  Fail %
                </th>
                <th scope="col" className={clsx(TH, NUM)}>
                  p50
                </th>
                <th scope="col" className={clsx(TH, NUM)}>
                  p95
                </th>
                <th scope="col" className={clsx(TH, NUM)}>
                  Last run
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((task) => {
                const problem = task.status === 'not_registered'
                const workers = registeringWorkers(task)
                // A loaded answer with no row for a name means it has no records, so no runs
                const row = statsByName.get(task.name)
                const runs = statsKnown ? (row?.runs ?? 0) : null
                const rate = row?.failure_rate ?? null
                return (
                  <tr
                    key={task.name}
                    data-problem={problem || undefined}
                    className={clsx(
                      'relative border-b border-rule last:border-b-0',
                      problem ? PROBLEM_ROW : 'hover:bg-hover',
                    )}
                  >
                    <td className="min-w-0 px-3 py-1.5 text-small first:pl-4 last:pr-4">
                      <Link
                        to="/executions"
                        search={{ name_exact: task.name, ...carried }}
                        aria-label={task.name}
                        {...rowLink('block max-w-[46ch]')}
                      >
                        <TaskName name={task.name} />
                      </Link>
                      {workers && (
                        <Tags testId="registry-note" className="mt-1 max-w-[420px]">
                          {workers.hosts.map((host) => (
                            <RowTip key={host} title="Registers this task" className="inline-flex">
                              <Tag>{host}</Tag>
                            </RowTip>
                          ))}
                          {workers.more > 0 && <Tag>+{workers.more} more</Tag>}
                        </Tags>
                      )}
                    </td>
                    {showGroup && <td className={TD}>{task.task_group}</td>}
                    <td className={TD}>
                      <RegistryStatus status={task.status} />
                    </td>
                    <td className={clsx(TD, NUM)}>{runs === null ? '' : formatCount(runs)}</td>
                    <td
                      className={clsx(
                        TD,
                        NUM,
                        rate !== null && rate > HIGH_FAILURE_RATE && 'font-medium text-failure-t',
                      )}
                    >
                      {rate === null ? '' : formatPercent(rate)}
                    </td>
                    <td className={clsx(TD, NUM)}>{spanCell(statsKnown, row?.p50_ms)}</td>
                    <td className={clsx(TD, NUM)}>{spanCell(statsKnown, row?.p95_ms)}</td>
                    <td className={clsx(TD, NUM, 'text-muted')}>
                      {task.last_run ? formatAgo(task.last_run) : 'Never'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
