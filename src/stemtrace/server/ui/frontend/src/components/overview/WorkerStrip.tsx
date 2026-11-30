import { Link } from '@tanstack/react-router'
import { clsx } from 'clsx'
import type { ReactElement } from 'react'
import { Tag } from '@/components/Tag'
import { openerProps, usePanel } from '@/components/triage/PanelContext'
import { poolUsage } from '@/components/workers/slots'
import { WorkerStatus } from '@/components/workers/WorkerStatus'
import { type Host, registeredTasks } from '@/components/workers/workers'
import type { ViewState } from '@/hooks/useViewState'
import { formatAgo, shortHost } from '@/utils/format'
import { LoadError } from './LoadError'

/**
 * A cell per worker host: name, status (offline is the loud one) and what the server knows of
 * it. With a live slot count the pool line and meter replace the registered/seen line; with pool
 * info but no count the line goes below it. A cell opens the worker in the triage panel.
 */
export function WorkerStrip({
  hosts,
  view,
}: {
  hosts: Host[] | undefined
  /** The workers request's state; an error or loading shows instead of the strip. */
  view: ViewState
}): ReactElement {
  const panel = usePanel()
  return (
    <section aria-labelledby="h-workers" className="mb-4 min-w-0 rounded-lg bg-surface">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-4 pt-4 pb-3.5">
        <h2 id="h-workers" className="text-title font-semibold">
          Workers
        </h2>
        <span className="grow" />
        <Link
          to="/workers"
          className="inline-flex h-[30px] items-center rounded-[3px] bg-raised px-3 text-small font-medium hover:bg-press"
        >
          All workers
        </Link>
      </div>
      {view.phase === 'error' ? (
        <LoadError what="the workers" view={view} />
      ) : hosts === undefined ? (
        <p className="m-0 px-4 pt-2 pb-4 text-small text-muted">Loading workers…</p>
      ) : hosts.length === 0 ? (
        <p className="m-0 px-4 pt-2 pb-4 text-small text-muted">No workers</p>
      ) : (
        <div
          data-testid="worker-strip"
          className="worker-strip grid grid-cols-2 overflow-hidden rounded-b-lg min-[900px]:grid-cols-3 min-[1280px]:grid-cols-5"
        >
          {(hosts ?? []).map(({ hostname, processes, leading }) => {
            const offline = leading.status === 'offline'
            const { show, pool, usage, counted, fill } = poolUsage(leading)
            const taskCount = registeredTasks(processes).length
            return (
              <button
                key={hostname}
                type="button"
                {...openerProps(panel, { kind: 'worker', id: hostname })}
                className={clsx(
                  'worker-cell relative flex min-w-0 flex-col items-start gap-1 px-4 py-3 text-left hover:bg-hover data-[on]:outline-2 data-[on]:-outline-offset-2 data-[on]:outline-ink',
                  offline && 'bg-[color-mix(in_srgb,var(--failure)_8%,var(--surface))]',
                )}
              >
                <span title={hostname} className="max-w-full truncate text-body font-medium">
                  {shortHost(hostname)}
                </span>
                <WorkerStatus status={leading.status} />
                {!counted && (
                  <span
                    data-testid="seen-line"
                    className={clsx(
                      'flex items-center gap-1.5 text-small',
                      offline ? 'text-ink' : 'text-muted',
                    )}
                  >
                    {taskCount > 0 && (
                      <Tag>{taskCount === 1 ? '1 task' : `${taskCount} tasks`}</Tag>
                    )}
                    <span title="Last seen">{formatAgo(leading.last_seen)}</span>
                  </span>
                )}
                {show && (pool || usage) && (
                  <span
                    data-testid="pool-line"
                    className="flex items-center gap-1.5 text-small text-muted"
                  >
                    {pool && <Tag>{pool}</Tag>}
                    {pool && usage && ' '}
                    {usage && <span className="tabular-nums">{usage}</span>}
                  </span>
                )}
                {fill !== null && (
                  <span
                    data-testid="slot-meter"
                    aria-hidden="true"
                    className="mt-0.5 block h-1.5 w-full overflow-hidden rounded-[2px] bg-ground"
                  >
                    <i className="block h-full bg-running" style={{ width: `${fill * 100}%` }} />
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
