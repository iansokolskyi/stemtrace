import { Link } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { clsx } from 'clsx'
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ExecutionRow, FetchExecutionsParams } from '@/api/client'
import { useExecutions, useRegisteredTask } from '@/api/queries'
import { useNextPage } from '@/hooks/useNextPage'
import { useViewState } from '@/hooks/useViewState'
import { formatCount } from '@/utils/format'
import { AnomalyFlag } from '../anomalies/AnomalyFlag'
import { LoadFailure, MoreFailed } from '../Notice'
import { PageStale } from '../PageStale'
import { StatusChip } from '../StatusChip'
import { TableSkeleton } from '../TableSkeleton'
import { Tag, Tags } from '../Tag'
import { TaskName } from '../TaskName'
import { type Column, columnsFor } from './columns'
import { type Density, ROW_HEIGHT } from './density'
import { useFrozenRows } from './useFrozenRows'

/** Load the next page when the last visible row is this close to the end of the loaded rows. */
const LOAD_AHEAD_ROWS = 10
/** Space left under the table box, so its bottom edge is not flush with the window. */
const BOTTOM_GAP = 24
const MIN_BOX_HEIGHT = 240

interface ExecutionsTableProps {
  params: FetchExecutionsParams
  density: Density
  /** Removes the filters (the range stays); undefined when none is set, so there is no button. */
  onClear?: () => void
}

/**
 * The Executions table. It remounts when the filters change, which resets what a page load
 * decides once (the column set).
 */
export function ExecutionsTable({ params, density, onClear }: ExecutionsTableProps): ReactElement {
  return (
    <LoadedTable key={JSON.stringify(params)} params={params} density={density} onClear={onClear} />
  )
}

/**
 * The room under the box's top edge, kept current as the window or the content above resizes:
 * the box is as tall as the window allows and scrolls inside, so a long list never makes the
 * page scroll and the virtualiser has a bounded element to measure.
 */
function useBoxMaxHeight(boxRef: React.RefObject<HTMLDivElement | null>): number {
  // Bounded from the first render: an unbounded box would show every row, and the virtualiser
  // would load page after page before the real height is measured
  const [height, setHeight] = useState(MIN_BOX_HEIGHT)
  useLayoutEffect(() => {
    const measure = () => {
      const box = boxRef.current
      if (!box) return
      const top = box.getBoundingClientRect().top + window.scrollY
      setHeight(Math.max(MIN_BOX_HEIGHT, Math.floor(window.innerHeight - top - BOTTOM_GAP)))
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = new ResizeObserver(measure)
    observer.observe(document.body)
    return () => {
      window.removeEventListener('resize', measure)
      observer.disconnect()
    }
  }, [boxRef])
  return height
}

function LoadedTable({ params, density, onClear }: ExecutionsTableProps): ReactElement {
  const query = useExecutions(params)
  const { data, hasNextPage, isFetchingNextPage, fetchNextPage } = query
  const listKey = JSON.stringify(params)
  const view = useViewState(query, `executions/${listKey}`)
  const next = useNextPage(query, listKey)

  const rows = useMemo(() => {
    const seen = new Set<string>()
    const all: ExecutionRow[] = []
    for (const page of data?.pages ?? []) {
      for (const task of page.tasks) {
        // An update that lands between two page requests can list a task twice
        if (seen.has(task.task_id)) continue
        seen.add(task.task_id)
        all.push(task)
      }
    }
    return all
  }, [data])
  const total = data?.pages[0]?.total ?? 0

  // The columns are decided once, from the first page that has rows, and kept for this page
  // load: later pages and live refetches never add or drop one, so the table never re-lays out.
  const [columns, setColumns] = useState<Column[] | null>(null)
  const firstPage = data?.pages[0]?.tasks
  if (columns === null && firstPage && firstPage.length > 0) setColumns(columnsFor(firstPage))

  if (view.phase === 'loading') return <TableSkeleton label="executions" rows={8} />
  if (view.phase === 'error') return <LoadFailure what="executions" view={view} />
  // An empty list that loaded is data too: a failed refresh shows over it
  if (!rows.length || !columns) {
    return (
      <>
        <PageStale views={[view]} className="mb-3" />
        <EmptyTable params={params} onClear={onClear} />
      </>
    )
  }

  return (
    <>
      <PageStale views={[view]} className="mb-3" />
      <TableBox
        rows={rows}
        total={total}
        columns={columns}
        density={density}
        // A failed next page is asked again by its Retry, not by scrolling
        hasNextPage={hasNextPage && !next.failed}
        isFetchingNextPage={isFetchingNextPage}
        fetchNextPage={fetchNextPage}
      />
      {next.failed && <MoreFailed error={next.error} retry={next.retry} busy={next.busy} />}
    </>
  )
}

/** The header stays, so the page keeps its shape; what the message says depends on the filters. */
function EmptyTable({
  params,
  onClear,
}: {
  params: FetchExecutionsParams
  onClear?: () => void
}): ReactElement {
  const columns = columnsFor([])
  const template = columns.map((column) => column.track).join(' ')
  const minWidth = columns.reduce((sum, column) => sum + column.min, 0)
  // An exact name that no run matches may still be a task the workers have registered
  const { data: registered } = useRegisteredTask(params.name_exact)
  const neverRun = registered?.status === 'never_run'

  // Filters set: say so and offer to clear them. None: the page is simply empty.
  const filtered = onClear !== undefined

  return (
    <div data-testid="executions-box" className="overflow-x-auto rounded-lg bg-surface">
      <div style={{ minWidth }}>
        <HeaderRow columns={columns} template={template} />
      </div>
      {/* Outside the min-width strip, so the text wraps inside the box instead of being
          centered in a strip wider than it */}
      <div data-testid="executions-empty" className="px-4 py-8 text-center text-small text-muted">
        <p data-testid="executions-empty-text" className="m-0">
          {filtered ? 'No executions match these filters' : 'No executions'}
        </p>
        {neverRun && (
          <Tags className="mt-2 justify-center">
            <Tag testId="never-run-tag" title="This task is registered but has never run">
              Never run
            </Tag>
          </Tags>
        )}
        {!filtered && <p className="m-0 mt-1">Run a Celery task to see it here.</p>}
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            className="mt-4 h-[26px] rounded-[3px] bg-raised px-2.5 text-small font-medium text-ink hover:bg-press"
          >
            Clear filters
          </button>
        )}
      </div>
    </div>
  )
}

function HeaderRow({ columns, template }: { columns: Column[]; template: string }): ReactElement {
  return (
    <div
      className="th-band sticky top-0 z-10 grid items-center"
      style={{ gridTemplateColumns: template, height: 36 }}
    >
      {columns.map((column, index) => (
        <div key={column.id} data-column-header={column.id} className={cellClass(column, index)}>
          {column.label}
        </div>
      ))}
    </div>
  )
}

interface TableBoxProps {
  rows: ExecutionRow[]
  total: number
  columns: Column[]
  density: Density
  hasNextPage: boolean | undefined
  isFetchingNextPage: boolean
  fetchNextPage: () => void
}

function TableBox({
  rows: liveRows,
  total,
  columns,
  density,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
}: TableBoxProps): ReactElement {
  const boxRef = useRef<HTMLDivElement>(null)
  const maxHeight = useBoxMaxHeight(boxRef)

  // While the pointer is over the table, or it is scrolled away from its top, the order the
  // reader is looking at stays put: updates land in the rows already shown, and tasks that
  // would be inserted above them wait behind the "N new" button.
  const [hovered, setHovered] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const { shown: rows, newCount, apply } = useFrozenRows(liveRows, hovered || scrolled)
  const showNew = () => {
    apply()
    boxRef.current?.scrollTo({ top: 0 })
  }
  const rowHeight = ROW_HEIGHT[density]

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => boxRef.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => rows[index].row.task_id,
    overscan: 8,
  })
  // A new density changes every row's height
  // biome-ignore lint/correctness/useExhaustiveDependencies: rowHeight is the trigger
  useEffect(() => virtualizer.measure(), [rowHeight, virtualizer])

  const items = virtualizer.getVirtualItems()
  const lastIndex = items.length ? items[items.length - 1].index : -1
  useEffect(() => {
    if (lastIndex >= rows.length - LOAD_AHEAD_ROWS && hasNextPage && !isFetchingNextPage) {
      fetchNextPage()
    }
  }, [lastIndex, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage])

  const template = columns.map((column) => column.track).join(' ')
  const minWidth = columns.reduce((sum, column) => sum + column.min, 0)

  return (
    <div>
      <div className="flex h-8 items-center justify-between text-small text-muted">
        <span data-testid="executions-shown" className="tabular-nums">
          {formatCount(rows.length)} of {formatCount(total)}
        </span>
        {/* The slot is always there, so the button appearing never moves the table */}
        {newCount > 0 && (
          <button
            type="button"
            onClick={showNew}
            className="h-6 rounded-[3px] bg-ink px-2.5 text-small font-medium text-on-ink"
          >
            {newCount} new
          </button>
        )}
      </div>
      <div
        ref={boxRef}
        data-testid="executions-scroll"
        className="overflow-auto rounded-lg bg-surface"
        style={{ maxHeight }}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
      >
        <div style={{ minWidth }}>
          <HeaderRow columns={columns} template={template} />
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {items.map((item) => {
              const { row, departed } = rows[item.index]
              return (
                <Link
                  key={item.key}
                  to="/tasks/$taskId"
                  params={{ taskId: row.task_id }}
                  data-departed={departed || undefined}
                  title={departed ? 'No longer matches this view' : undefined}
                  className={clsx(
                    'absolute left-0 grid w-full items-center border-b border-rule text-small text-ink hover:bg-hover',
                    departed && 'opacity-55',
                    row.anomaly && ANOMALY_ROW,
                  )}
                  style={{
                    gridTemplateColumns: template,
                    height: item.size,
                    transform: `translateY(${item.start}px)`,
                  }}
                >
                  {columns.map((column, index) => (
                    <Cell key={column.id} column={column} row={row} first={index === 0} />
                  ))}
                  {departed && <span className="sr-only">No longer matches this view</span>}
                </Link>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}

// An anomaly row is tinted like the prototype's: anomaly at 9%, 15% under the pointer.
const ANOMALY_ROW =
  'bg-[color-mix(in_srgb,var(--anomaly)_9%,var(--surface))] hover:bg-[color-mix(in_srgb,var(--anomaly)_15%,var(--surface))]'

function cellClass(column: Column, index: number): string {
  return clsx(
    'min-w-0 truncate px-3',
    index === 0 && 'pl-4',
    column.align === 'right' && 'text-right tabular-nums',
  )
}

function Cell({
  column,
  row,
  first,
}: {
  column: Column
  row: ExecutionRow
  first: boolean
}): ReactElement {
  const className = cellClass(column, first ? 0 : 1)
  switch (column.id) {
    case 'state':
      return (
        <div className={className}>
          <StatusChip state={row.state} title={row.exception_type ?? undefined} />
        </div>
      )
    case 'name':
      return (
        <div className={className}>
          <TaskName name={row.name} />
        </div>
      )
    case 'anomaly':
      return (
        <div data-cell="anomaly" className={className}>
          {row.anomaly && <AnomalyFlag kind={row.anomaly} />}
        </div>
      )
    default: {
      const text = column.text?.(row) ?? ''
      const mono = column.id === 'worker' || column.id === 'queue'
      return (
        <div
          data-cell={column.id}
          title={column.id === 'worker' ? (row.hostname ?? undefined) : undefined}
          className={clsx(
            className,
            mono && 'font-mono',
            (column.id === 'started' || column.id === 'queue_wait') && 'text-muted',
          )}
        >
          {text}
        </div>
      )
    }
  }
}
