import {
  type ReactElement,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { GraphNode } from '@/api/client'
import { IconGlyph } from '@/components/Icon'
import { stateLook } from '@/components/StatusChip'
import { formatSpan } from '@/utils/format'
import { activate, shortNamesOf, toneOf, truncate } from './flowFacts'
import { type FlowLayout, lastNameSegment, type StateCount } from './layoutFlow'
import { leastTagsWidth, MoreTags } from './MoreTags'
import { type Bar, buildTimeline, MAX_DEPTH, type Timeline, type TimelineRow } from './timeline'

const ROW_H = 24
const AXIS_H = 26
/** Narrowest drawing: below this the panel scrolls inside itself, so labels stay 12 px. */
const MIN_W = 560
const NARROW_W = 760
const LABEL_W_NARROW = 170
const LABEL_W = 250
const PAD_RIGHT = 18
/** Room right of the plot for "running 41m" when a bar is cut. */
const CUT_LABEL_W = 140
/** Characters of a label that fit per pixel of the label column (12 px sans). */
const CHAR_W = 6.6
const MIN_BAR_W = 3
/** Least space between two axis tick labels. */
const AXIS_LABEL_GAP = 6
/** How often a running task's bar grows. */
const NOW_TICK_MS = 1000

interface GanttProps {
  nodes: Record<string, GraphNode>
  layout: FlowLayout
  rootId: string
  /** The chosen node: its row is highlighted. */
  selectedId: string
  /** A row was chosen: select `id`, and centre `centreId` in the diagram. */
  onSelect: (id: string, centreId: string) => void
  onToggleExpanded: (containerId: string) => void
}

/** "running 41m" or "queued 3h 12m" for a bar cut at the axis end; "running" or "queued" before. */
export function elapsedWords(bar: Bar): string {
  const word = bar.hasRun ? 'running' : 'queued'
  return bar.elapsedMs === null ? word : `${word} ${formatSpan(bar.elapsedMs)}`
}

/** How long a bar waited and ran, in words, for a row's accessible name and tooltip. */
function timingWords(bar: Bar | null): string {
  if (!bar) return 'no timing'
  const waited = bar.leadTo - bar.from
  const wait = waited > 0 ? `waited ${formatSpan(waited)}` : ''
  if (!bar.hasRun) return bar.open ? elapsedWords(bar) : wait || 'never started'
  const ran = bar.open ? elapsedWords(bar) : `ran ${formatSpan(bar.end - bar.runFrom)}`
  const tries =
    bar.runFrom > bar.leadTo
      ? `after ${formatSpan(bar.runFrom - bar.leadTo)} of earlier attempts`
      : ''
  return [wait, tries, ran].filter(Boolean).join(', ')
}

/** The container's width, tracked so the drawing is never scaled (a scaled label breaks 12 px). */
function useBoxWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    setWidth(box.clientWidth)
    const observer = new ResizeObserver(() => setWidth(box.clientWidth))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

/**
 * The Timeline model for the flow. Open bars run to now, so the clock ticks once a second while a
 * bar is open and stops otherwise; it lives here so a tick redraws the Timeline, not the diagram.
 */
function useTimeline(
  nodes: Record<string, GraphNode>,
  layout: FlowLayout,
  rootId: string,
): Timeline {
  const [now, setNow] = useState(() => Date.now())
  const timeline = useMemo(
    () => buildTimeline(nodes, layout, rootId, now),
    [nodes, layout, rootId, now],
  )
  const anyOpen = timeline.rows.some((row) => row.bar?.open)
  useEffect(() => {
    if (!anyOpen) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), NOW_TICK_MS)
    return () => clearInterval(timer)
  }, [anyOpen])
  return timeline
}

/**
 * The Timeline: a row per task on a shared time axis, bars from the Timeline model (lead-in,
 * earlier attempts, last run), the critical path outlined and joined, and rows that choose a
 * node, or expand a container for "+N more". Drawn at natural size: when the panel is narrower
 * than the drawing it scrolls inside itself, so the page never does.
 */
export function Gantt({
  nodes,
  layout,
  rootId,
  selectedId,
  onSelect,
  onToggleExpanded,
}: GanttProps): ReactElement {
  const timeline = useTimeline(nodes, layout, rootId)
  const headingId = useId()
  const hatchRun = useId()
  const hatchTries = useId()
  const [boxRef, boxWidth] = useBoxWidth()
  const shortNames = useMemo(() => shortNamesOf(nodes), [nodes])
  const placed = new Map(layout.tasks.map((task) => [task.id, task]))
  const { axis, rows } = timeline

  const width = Math.max(MIN_W, boxWidth)
  const labelW = width < NARROW_W ? LABEL_W_NARROW : LABEL_W
  const plotW = width - labelW - (axis?.cut ? CUT_LABEL_W : PAD_RIGHT)
  const height = rows.length * ROW_H + 8
  const x = (t: number): number =>
    axis ? labelW + 8 + ((t - axis.t0) / (axis.t1 - axis.t0)) * plotW : labelW + 8

  // A "+N more" row shares its container's id, so its join key carries a suffix
  const joinKey = (row: TimelineRow): string => (row.kind === 'more' ? `${row.id}:more` : row.id)
  // The first row of a key wins, as `rows.find` did: a not-run row can share its chord's id
  const rowByKey = new Map<string, TimelineRow>()
  // The tick labels that fit: one that would run into the previous label is left off, its tick
  // mark stays ("start 12:00:00 UTC" is wider than the gap to the next tick at the narrowest width)
  const labelled = new Set<number>()
  let labelEnd = Number.NEGATIVE_INFINITY
  for (const tick of axis?.ticks ?? []) {
    const left = x(tick.t) + 4
    if (left < labelEnd + AXIS_LABEL_GAP) continue
    labelled.add(tick.t)
    labelEnd = left + tick.label.length * CHAR_W
  }
  const yMid = new Map<string, number>()
  rows.forEach((row, index) => {
    const key = joinKey(row)
    if (!rowByKey.has(key)) rowByKey.set(key, row)
    if (row.bar?.hasRun) yMid.set(key, index * ROW_H + ROW_H / 2)
  })
  const joins = timeline.path
    .filter((id) => yMid.has(id))
    .flatMap((id, index, ids) => (index === 0 ? [] : [[ids[index - 1], id] as const]))

  return (
    <section aria-labelledby={headingId} className="min-w-0 rounded-lg bg-surface">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-4 pb-3.5">
        <h2 id={headingId} className="m-0 text-title font-semibold text-ink">
          Timeline
        </h2>
        <span className="text-small text-muted">
          Bars start when each task started running. The grey lead-in is queue wait; a dotted one is
          a countdown or ETA. Outlined bars are the critical path.
          {axis?.cut &&
            ' A bar that has run past the end of the axis is cut with a slash, and says how long it has run.'}
        </span>
      </div>
      {axis === null ? (
        <p className="m-0 px-4 pt-2 pb-6 text-muted">No timing data yet.</p>
      ) : (
        <div ref={boxRef} className="gantt-box" data-testid="gantt-box">
          <svg
            className="gantt-axis"
            width={width}
            height={AXIS_H}
            aria-hidden="true"
            focusable="false"
          >
            {axis.ticks.map((tick) => (
              <g key={tick.t}>
                <line
                  className="gantt-grid"
                  x1={x(tick.t)}
                  x2={x(tick.t)}
                  y1={AXIS_H - 6}
                  y2={AXIS_H}
                />
                {labelled.has(tick.t) && (
                  <text className="gantt-m" x={x(tick.t) + 4} y={17}>
                    {tick.label}
                  </text>
                )}
              </g>
            ))}
          </svg>
          <svg
            className="gantt"
            width={width}
            height={height}
            role="group"
            aria-label="Timeline of task start times and durations"
          >
            <defs>
              <pattern
                id={hatchRun}
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <rect width="6" height="6" style={{ fill: 'var(--running)' }} />
                <rect width="2.5" height="6" style={{ fill: 'var(--surface)' }} />
              </pattern>
              <pattern
                id={hatchTries}
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <rect width="6" height="6" style={{ fill: 'var(--retry)' }} />
                <rect width="2.5" height="6" style={{ fill: 'var(--surface)' }} />
              </pattern>
            </defs>
            {axis.ticks.map((tick) => (
              <line
                key={tick.t}
                className="gantt-grid"
                x1={x(tick.t)}
                x2={x(tick.t)}
                y1={0}
                y2={height}
              />
            ))}
            {rows.map((row, index) => (
              <GanttRow
                key={row.key}
                row={row}
                y={index * ROW_H}
                width={width}
                labelW={labelW}
                x={x}
                node={nodes[row.id]}
                label={rowLabel(row, nodes, placed, shortNames)}
                mono={rowMono(row, placed)}
                detail={detailOf(row, layout)}
                counts={countsOf(row, layout)}
                selected={row.kind !== 'more' && selectedId === row.id}
                hatchRun={hatchRun}
                hatchTries={hatchTries}
                onSelect={onSelect}
                onToggleExpanded={onToggleExpanded}
              />
            ))}
            {joins.map(([from, to]) => {
              const a = rowByKey.get(from)
              const b = rowByKey.get(to)
              if (!a?.bar || !b?.bar) return null
              const x1 = x(a.bar.end)
              const x2 = x(b.bar.runFrom)
              const mid = (x1 + x2) / 2
              return (
                <path
                  key={`${from}>${to}`}
                  className="gantt-cpl"
                  d={`M${x1},${yMid.get(from)} H${mid} V${yMid.get(to)} H${x2}`}
                />
              )
            })}
          </svg>
        </div>
      )}
    </section>
  )
}

/** Whether the row is a container's shared task, which reads as the start of its ID. */
function rowMono(row: TimelineRow, placed: Map<string, { sharedTask: boolean }>): boolean {
  return row.kind === 'task' && Boolean(placed.get(row.id)?.sharedTask)
}

/** A task's row text: its short name, or the start of its ID when it is the shared task. */
function rowLabel(
  row: TimelineRow,
  nodes: Record<string, GraphNode>,
  placed: Map<string, { sharedTask: boolean }>,
  shortNames: Map<string, string>,
): string {
  if (row.kind === 'more') return `+${row.hidden} more`
  if (row.kind === 'notRun') return 'Callback'
  const node = nodes[row.id]
  if (!node) return row.id
  if (rowMono(row, placed)) return row.id.slice(0, 8)
  return shortNames.get(node.name) ?? lastNameSegment(node.name)
}

/** The hidden members' states, for the tags of a "+N more" row. */
function countsOf(row: TimelineRow, layout: FlowLayout): StateCount[] {
  return layout.more.find((b) => b.containerId === row.id && b.kind === 'more')?.stateCounts ?? []
}

/** The words after the label: a "+N more" row's summary, a not-run row's reason. */
function detailOf(row: TimelineRow, layout: FlowLayout): string {
  if (row.kind === 'more') {
    return layout.more.find((b) => b.containerId === row.id && b.kind === 'more')?.summary ?? ''
  }
  if (row.kind === 'notRun') return layout.notRun.find((b) => b.chordId === row.id)?.text ?? ''
  return ''
}

interface GanttRowProps {
  row: TimelineRow
  y: number
  width: number
  labelW: number
  x: (t: number) => number
  node: GraphNode | undefined
  label: string
  mono: boolean
  detail: string
  /** The hidden members' states, for a "+N more" row. */
  counts: StateCount[]
  selected: boolean
  hatchRun: string
  hatchTries: string
  onSelect: (id: string, centreId: string) => void
  onToggleExpanded: (containerId: string) => void
}

interface RowTextLayout {
  /** The label as drawn. */
  text: string
  /** Whether the "critical" word fits in the label column. */
  showCritical: boolean
  /** The span a "+N more" row's tags may use: after the label, inside the label column. */
  tagsLeft: number
  tagsRight: number
}

/**
 * Where a row's label, its "critical" word and a "+N more" row's tags go in the label column.
 * A "+N more" row always has room for its most severe tag: the "critical" word gives way first,
 * then "+N more" shortens to "+N", then the label is cut. The plot starts at `labelW + 8` and
 * the hidden members' bar may start right there, so the tags stay left of it.
 */
function rowTextLayout({
  label,
  kind,
  hidden,
  counts,
  critical,
  labelW,
  indent,
}: {
  label: string
  kind: TimelineRow['kind']
  hidden: number
  counts: readonly StateCount[]
  critical: boolean
  labelW: number
  indent: number
}): RowTextLayout {
  const start = 30 + indent
  const fits = (text: string, showCritical: boolean, tagsNeeded: number): boolean =>
    labelW - 6 - (showCritical ? 70 : 0) - (start + text.length * CHAR_W + 8) >= tagsNeeded
  if (kind !== 'more') {
    const room = Math.floor((labelW - 36 - indent - (critical ? 70 : 0)) / CHAR_W)
    return {
      text: truncate(label, Math.max(room, 4)),
      showCritical: critical,
      tagsLeft: 0,
      tagsRight: 0,
    }
  }
  const need = leastTagsWidth(counts)
  const short = `+${hidden}`
  let text = label
  let showCritical = critical
  if (!fits(text, showCritical, need)) showCritical = false
  if (!fits(text, showCritical, need)) text = short
  if (!fits(text, showCritical, need)) {
    text = truncate(short, Math.max(Math.floor((labelW - 6 - need - 8 - start) / CHAR_W), 1))
  }
  return {
    text,
    showCritical,
    tagsLeft: start + text.length * CHAR_W + 8,
    tagsRight: labelW - 6 - (showCritical ? 70 : 0),
  }
}

function GanttRow({
  row,
  y,
  width,
  labelW,
  x,
  node,
  label,
  mono,
  detail,
  counts,
  selected,
  hatchRun,
  hatchTries,
  onSelect,
  onToggleExpanded,
}: GanttRowProps): ReactElement {
  const look = node ? stateLook(node.state) : null
  const tone = row.kind === 'task' && node ? toneOf(node.state) : 'pending'
  const indent = Math.min(row.depth, MAX_DEPTH) * 8
  const bar = row.bar
  const critical = row.critical
  const named =
    row.kind === 'more'
      ? `+${row.hidden} more, ${detail}`
      : row.kind === 'notRun'
        ? `Callback not run, ${detail}`
        : [
            `${node?.name ?? row.id}${mono ? ` ${row.id.slice(0, 8)}` : ''}`,
            look?.word,
            timingWords(bar),
          ]
            .filter(Boolean)
            .join(', ')
  const accessibleName = critical ? `${named}, on the critical path` : named
  const act = (): void => {
    if (row.kind === 'more') onToggleExpanded(row.id)
    else onSelect(row.id, row.centreId)
  }
  const mid = y + ROW_H / 2
  const { text, showCritical, tagsLeft, tagsRight } = rowTextLayout({
    label,
    kind: row.kind,
    hidden: row.kind === 'more' ? row.hidden : 0,
    counts,
    critical,
    labelW,
    indent,
  })
  const run = bar?.hasRun ? bar : null
  const runX = run ? x(run.runFrom) : 0
  const runW = run ? Math.max(x(run.end) - runX, MIN_BAR_W) : 0
  const retried = run !== null && run.runFrom > run.leadTo

  return (
    <g
      className={`gantt-row s-${tone}${selected ? ' sel' : ''}`}
      data-testid="gantt-row"
      data-row-id={row.id}
      data-row-kind={row.kind}
      data-critical={critical ? 'true' : undefined}
      data-state={node?.state}
      tabIndex={0}
      role="button"
      aria-label={accessibleName}
      aria-current={row.kind !== 'more' && selected ? 'true' : undefined}
      onClick={act}
      onKeyDown={activate(act)}
    >
      <title>{accessibleName}</title>
      <rect className="gantt-bg" x={0} y={y} width={width} height={ROW_H} />
      <rect className="gantt-mark" x={8 + indent} y={y + 4} width={16} height={16} rx={3} />
      <IconGlyph
        className="gantt-ico"
        name={
          row.kind === 'more' ? 'plus' : row.kind === 'notRun' ? 'clock' : (look?.icon ?? 'clock')
        }
        x={10 + indent}
        y={y + 6}
        size={12}
      />
      <text
        className={`${critical ? 'gantt-cp' : ''}${mono ? ' gantt-id' : ''}`}
        x={30 + indent}
        y={y + 16}
      >
        {text}
      </text>
      {critical && showCritical && (
        <text className="gantt-m gantt-cp" x={labelW - 6} y={y + 16} textAnchor="end">
          critical
        </text>
      )}
      <line className="gantt-rl" x1={labelW + 8} x2={width - 10} y1={mid} y2={mid} />
      {bar && (
        <>
          {bar.scheduledTo > bar.from && (
            <path className="gantt-sched" d={`M${x(bar.from)},${mid} H${x(bar.scheduledTo)}`} />
          )}
          {bar.leadTo > bar.scheduledTo && (
            <rect
              className="gantt-wait"
              x={x(bar.scheduledTo)}
              y={y + 9}
              width={Math.max(x(bar.leadTo) - x(bar.scheduledTo), 0)}
              height={6}
              rx={3}
            />
          )}
          {retried && (
            <rect
              className="gantt-tries"
              x={x(bar.leadTo)}
              y={y + 5}
              width={Math.max(x(bar.runFrom) - x(bar.leadTo), 0)}
              height={ROW_H - 10}
              style={{ fill: `url(#${hatchTries})` }}
            />
          )}
          {run && (
            <rect
              className={`gantt-run${critical ? ' gantt-crit' : ''}`}
              x={runX}
              y={y + 5}
              width={runW}
              height={ROW_H - 10}
              rx={3}
              data-open={run.open ? 'true' : undefined}
              style={run.open ? { fill: `url(#${hatchRun})` } : undefined}
            />
          )}
        </>
      )}
      {bar?.cut && (
        <>
          <path
            className="gantt-cutmark"
            d={`M${x(bar.end) - 2},${y + 4} L${x(bar.end) + 4},${y + ROW_H - 4}`}
          />
          <text className="gantt-m" x={x(bar.end) + 10} y={y + 16}>
            {elapsedWords(bar)}
          </text>
        </>
      )}
      {row.kind === 'more' && (
        <MoreTags
          counts={counts}
          x={tagsLeft}
          y={y + 6}
          room={Math.max(tagsRight - tagsLeft, 0)}
          className="gantt-tag"
        />
      )}
      {row.kind === 'notRun' && (
        <>
          <path className="gantt-notrun" d={`M${labelW + 8},${mid} H${labelW + 8 + 150}`} />
          <text className="gantt-m" x={labelW + 16 + 150} y={y + 16}>
            not run
          </text>
        </>
      )}
      {row.kind === 'task' && !bar && (
        <text className="gantt-m" x={labelW + 16} y={y + 16}>
          no timing
        </text>
      )}
    </g>
  )
}
