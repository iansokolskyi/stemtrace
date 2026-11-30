import { createFileRoute, Link } from '@tanstack/react-router'
import { useMemo } from 'react'
import type { Worker } from '@/api/client'
import { useGroups, useRecentExecutions, useWorkers } from '@/api/queries'
import { Icon } from '@/components/Icon'
import { LoadFailure } from '@/components/Notice'
import { PageHeader } from '@/components/PageHeader'
import { PageStale } from '@/components/PageStale'
import { Skeleton, SkeletonRegion } from '@/components/Skeleton'
import { Fact, Meta } from '@/components/Tag'
import { TaskName } from '@/components/TaskName'
import { Panel } from '@/components/task/Panel'
import { RecentRuns } from '@/components/workers/RecentRuns'
import { WorkerStatus } from '@/components/workers/WorkerStatus'
import { leadingWorker, registeredTasks, TD, TH } from '@/components/workers/workers'
import { useCarriedRange } from '@/hooks/useCarriedRange'
import { useViewState } from '@/hooks/useViewState'
import { formatAgo, formatUtcDateTime } from '@/utils/format'

export const Route = createFileRoute('/workers_/$hostname')({
  component: WorkerPage,
  staticData: { section: { label: 'Workers', to: '/workers' } },
})

const BUTTON =
  'inline-flex h-[30px] items-center rounded-[3px] bg-raised px-3 text-small font-medium whitespace-nowrap hover:bg-press'

function WorkerPage() {
  const { hostname } = Route.useParams()
  // The list, not the per-host route: only the list asks Celery for the current state first
  const query = useWorkers()
  const { data } = query
  const view = useViewState(query, 'workers')
  const recent = useRecentExecutions(hostname)
  const recentView = useViewState(recent, `executions/recent/${hostname}`)
  const processes = useMemo(
    () => (data?.workers ?? []).filter((worker) => worker.hostname === hostname),
    [data, hostname],
  )

  if (view.phase === 'loading') return <WorkerSkeleton />
  if (view.phase === 'error') return <LoadFailure what="the worker" view={view} />
  if (processes.length === 0) {
    return (
      <>
        <PageStale views={[view]} />
        <div className="rounded-lg bg-surface px-4 py-10 text-center text-small text-muted">
          <p className="m-0">No worker named {hostname}</p>
          <Link to="/workers" className="link mt-2 inline-block">
            Back to workers
          </Link>
        </div>
      </>
    )
  }

  const worker = leadingWorker(processes)
  return (
    <div>
      <PageStale views={[view, recentView]} />
      <WorkerHeader worker={worker} />
      <div className="grid grid-cols-1 items-start gap-x-4 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          <RegisteredTasks tasks={registeredTasks(processes)} />
          <RecentRuns key={hostname} runs={recent.data?.tasks} view={recentView} />
        </div>
        <Details worker={worker} />
      </div>
    </div>
  )
}

/** The page's own shape while the worker loads: the title row and the two panels. */
function WorkerSkeleton() {
  return (
    <SkeletonRegion label="worker">
      <Skeleton className="mb-4 h-8 w-72 max-w-full" />
      <div className="grid grid-cols-1 items-start gap-x-4 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-4">
          <Skeleton card className="h-40" />
          <Skeleton card className="h-40" />
        </div>
        <Skeleton card className="h-28" />
      </div>
    </SkeletonRegion>
  )
}

function WorkerHeader({ worker }: { worker: Worker }) {
  const carried = useCarriedRange()
  const offline = worker.status === 'offline'
  return (
    <>
      <PageHeader
        mono
        title={worker.hostname}
        status={<WorkerStatus status={worker.status} />}
        actions={
          <Link
            to="/executions"
            search={{ hostname: worker.hostname, ...carried }}
            className={BUTTON}
          >
            All executions on this worker
          </Link>
        }
      />
      {offline && (
        <div
          role="note"
          className="mb-4 flex gap-3 rounded-lg bg-[color-mix(in_srgb,var(--failure)_12%,var(--surface))] px-4 py-3.5"
        >
          <span className="inline-flex size-7 flex-none items-center justify-center rounded-[3px] bg-failure text-on-failure">
            <Icon name="x" size={18} />
          </span>
          <div>
            <h2 className="m-0 text-body font-medium">Offline</h2>
            <Meta className="text-body">
              <Fact label="Last seen">{formatUtcDateTime(worker.last_seen)} UTC</Fact>
              <span>{formatAgo(worker.last_seen)}</span>
            </Meta>
          </div>
        </div>
      )}
    </>
  )
}

function RegisteredTasks({ tasks }: { tasks: string[] }) {
  const carried = useCarriedRange()
  const { data: groups } = useGroups()
  // A group column only when some group has one of these tasks
  const groupOf = (name: string): string =>
    groups?.groups.find((group) => group.task_names.includes(name))?.name ?? ''
  const showGroup = tasks.some((name) => groupOf(name) !== '')

  return (
    <Panel
      title="Registered tasks"
      aside={tasks.length > 0 && <span className="text-small text-muted">{tasks.length}</span>}
    >
      {tasks.length === 0 ? (
        <p className="m-0 px-4 pt-2 pb-5 text-small text-muted">No tasks</p>
      ) : (
        <div className="max-h-[420px] overflow-auto">
          <table className="w-full min-w-[320px] border-collapse">
            <thead>
              <tr>
                <th scope="col" className={`${TH} sticky top-0`}>
                  Task
                </th>
                {showGroup && (
                  <th scope="col" className={`${TH} sticky top-0`}>
                    Group
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {tasks.map((name) => (
                <tr key={name} className="relative border-t border-rule hover:bg-hover">
                  <td className={TD}>
                    <Link
                      to="/executions"
                      search={{ name_exact: name, ...carried }}
                      aria-label={name}
                      title={name}
                      className="block max-w-[420px] after:absolute after:inset-0"
                    >
                      <TaskName name={name} />
                    </Link>
                  </td>
                  {showGroup && <td className={TD}>{groupOf(name)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

/** The tooltip of an ago value: the exact time, with the zone. */
const utcTitle = (timestamp: string): string => `${formatUtcDateTime(timestamp)} UTC`

function Details({ worker }: { worker: Worker }) {
  const facts: [string, string, string][] = [
    ['PID', String(worker.pid), ''],
    ['Started', formatAgo(worker.registered_at), utcTitle(worker.registered_at)],
    ['Last seen', formatAgo(worker.last_seen), utcTitle(worker.last_seen)],
  ]
  return (
    <Panel title="Details">
      <dl className="m-0 grid grid-cols-[80px_minmax(0,1fr)] gap-x-3 gap-y-[7px] px-4 pt-2 pb-3.5 text-small sm:grid-cols-[96px_minmax(0,1fr)]">
        {facts.map(([label, value, title]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="m-0" title={title || undefined}>
              {label === 'PID' ? <span className="font-mono">{value}</span> : value}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}
