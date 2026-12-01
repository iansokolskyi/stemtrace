import { clsx } from 'clsx'
import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTask } from '@/api/queries'
import { KIND_WORD } from '@/components/anomalies/anomalies'
import { Icon } from '@/components/Icon'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { shortHost } from '@/utils/format'
import { AnomalyBody, findAnomaly } from './AnomalyBody'
import { ALL_ANOMALIES_ID } from './anomalyId'
import { ExceptionBody } from './ExceptionBody'
import { exceptionOfId } from './exceptionId'
import { GroupBody } from './GroupBody'
import { EntryIndex, openerKey, usePanel } from './PanelContext'
import type { PanelData } from './PanelParts'
import type { PanelEntry } from './panelState'
import { RunsBody } from './RunsBody'
import { decodeScope, scopeTitle } from './runsScope'
import { TaskBody } from './TaskBody'
import { WorkerBody } from './WorkerBody'
import { ALL_WORKERS_ID } from './workerId'

/** The entry's title (its heading and its crumb) and the muted line under the heading. */
function useEntryText(entry: PanelEntry, panelData: PanelData): { title: string; sub?: string } {
  // The task page's own query, so a task row costs no request of its own
  const { data } = useTask(entry.kind === 'task' ? entry.id : '')
  switch (entry.kind) {
    case 'runs': {
      const scope = decodeScope(entry.id)
      if (!scope) return { title: 'Runs' }
      if (scope.kind === 'name') return { title: scopeTitle(scope), sub: scope.name }
      return { title: scopeTitle(scope) }
    }
    case 'exception':
      return { title: exceptionOfId(entry.id) ?? 'No exception class' }
    case 'worker':
      if (entry.id === ALL_WORKERS_ID) return { title: 'Workers' }
      return { title: shortHost(entry.id), sub: entry.id }
    case 'group':
      return { title: entry.id }
    case 'task': {
      const name = data?.task.name.split('.').pop()
      return { title: `${name ?? 'Task'} ${entry.id.slice(0, 8)}`, sub: data?.task.name }
    }
    case 'anomaly': {
      if (entry.id === ALL_ANOMALIES_ID) return { title: 'Anomalies' }
      const anomaly = findAnomaly(panelData, entry.id)
      if (!anomaly) return { title: 'Anomaly' }
      const name = anomaly.name?.split('.').pop()
      return {
        title: name ? `${KIND_WORD[anomaly.kind]} ${name}` : KIND_WORD[anomaly.kind],
        sub: anomaly.name ?? undefined,
      }
    }
  }
}

function Body({ entry, data }: { entry: PanelEntry; data: PanelData }): ReactElement {
  switch (entry.kind) {
    case 'runs':
      return <RunsBody id={entry.id} data={data} />
    case 'exception':
      return <ExceptionBody id={entry.id} data={data} />
    case 'worker':
      return <WorkerBody id={entry.id} data={data} />
    case 'group':
      return <GroupBody id={entry.id} data={data} />
    case 'task':
      return <TaskBody id={entry.id} />
    case 'anomaly':
      return <AnomalyBody id={entry.id} data={data} />
  }
}

function Crumb({
  entry,
  data,
  current,
  onClick,
}: {
  entry: PanelEntry
  data: PanelData
  current: boolean
  onClick: () => void
}): ReactElement {
  const { title } = useEntryText(entry, data)
  return current ? (
    <span
      aria-current="page"
      title={title}
      className="max-w-[280px] truncate text-small font-medium text-ink"
    >
      {title}
    </span>
  ) : (
    <>
      <button
        type="button"
        onClick={onClick}
        title={title}
        className="link-quiet max-w-[150px] truncate text-small"
      >
        {title}
      </button>
      <Icon name="chev" size={12} className="flex-none text-muted" />
    </>
  )
}

const ICON_BUTTON =
  'inline-flex size-8 flex-none items-center justify-center rounded-[3px] bg-raised text-ink hover:bg-press'

/** The drawer's width: 46% of the page beside the sidebar, or 80% when expanded. */
const panelWidth = (wide: boolean): string =>
  `clamp(420px, calc((100vw - 244px) * ${wide ? '.8' : '.46'}), ${wide ? '1100px' : '720px'})`

/**
 * The triage panel: a drawer on the right (a full-screen sheet below 900px). From 1280px the page
 * beside it narrows by the drawer's width, so the tiles and the chart stay in reach; below that,
 * and while expanded, it is an overlay. It shows the top of the stack in the `panel` URL value; rows push
 * deeper entries, the crumb (from two entries) and Esc go back, and × closes. The heading takes
 * focus on every change, and closing returns focus to the opener.
 */
export function TriagePanel({ data }: { data: PanelData }): ReactElement | null {
  const panel = usePanel()
  const isSheet = useMediaQuery('(max-width: 899px)')
  const [wide, setWide] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const lastOpener = useRef<string | undefined>(undefined)

  const { stack } = panel
  const top = stack[stack.length - 1]
  const prev = stack[stack.length - 2]
  const topText = useEntryText(top ?? { kind: 'runs', id: '' }, data)
  const prevText = useEntryText(prev ?? { kind: 'runs', id: '' }, data)
  const open = stack.length > 0
  const topKey = top ? openerKey(top) : undefined
  const pushesPage = useMediaQuery('(min-width: 1280px)')

  // The page's column ends where the drawer begins; the expanded drawer would leave it too narrow
  useLayoutEffect(() => {
    const main = document.getElementById('main')
    if (!open || !pushesPage || wide || !main) return
    main.style.marginRight = panelWidth(false)
    return () => {
      main.style.marginRight = ''
    }
  }, [open, pushesPage, wide])

  // Esc goes back one level, unless a dialog (the search palette) or the drawer owns it
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"]'))
        return
      e.preventDefault()
      panel.pop()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, panel])

  // The heading takes focus when the panel opens and on every push or pop
  useEffect(() => {
    if (topKey) titleRef.current?.focus()
  }, [topKey])

  // Closing returns focus to what opened the panel (the chart when that is gone)
  useEffect(() => {
    if (open) {
      lastOpener.current = panel.activeKey
      return
    }
    const key = lastOpener.current
    if (key === undefined) return
    lastOpener.current = undefined
    const opener = document.querySelector<HTMLElement>(`[data-tk="${CSS.escape(key)}"]`)
    const fallback = document.querySelector<HTMLElement>('[data-testid="runs-chart"] svg')
    ;(opener ?? fallback)?.focus()
  }, [open, panel.activeKey])

  // A sheet covers the page: it cannot scroll or take focus behind it
  useEffect(() => {
    if (!open) return
    const page = document.querySelector<HTMLElement>('[data-frame-page]')
    if (isSheet) page?.setAttribute('inert', '')
    return () => {
      page?.removeAttribute('inert')
    }
  }, [open, isSheet])

  if (!open || !top) return null

  return createPortal(
    <aside
      aria-label="Triage panel"
      data-testid="triage-panel"
      style={isSheet ? undefined : { width: panelWidth(wide) }}
      className={clsx(
        'fixed flex flex-col bg-surface',
        isSheet ? 'inset-0 z-50' : 'top-[52px] right-0 bottom-0 z-28 rounded-tl-lg shadow-side',
      )}
    >
      <div className="flex min-h-12 flex-none items-center gap-2 py-2 pr-3 pl-4">
        {isSheet && (
          <button
            type="button"
            onClick={panel.pop}
            aria-label={`Back to ${prev ? prevText.title : 'Overview'}`}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[3px] bg-raised px-3 text-small font-medium hover:bg-press"
          >
            <Icon name="back" size={14} />
            Back
          </button>
        )}
        {stack.length < 2 ? (
          <div className="min-w-0 flex-1" />
        ) : (
          <nav aria-label="Triage path" className="min-w-0 flex-1 overflow-hidden">
            <ol className="m-0 flex list-none items-center gap-1 p-0 whitespace-nowrap">
              {stack.map((entry, i) => (
                <li
                  key={`${openerKey(entry)}#${i}`}
                  className="inline-flex min-w-0 items-center gap-1"
                >
                  <Crumb
                    entry={entry}
                    data={data}
                    current={i === stack.length - 1}
                    onClick={() => panel.popTo(i + 1)}
                  />
                </li>
              ))}
            </ol>
          </nav>
        )}
        {!isSheet && (
          <button
            type="button"
            aria-pressed={wide}
            onClick={() => setWide(!wide)}
            className="inline-flex h-[30px] items-center rounded-[3px] bg-raised px-3 text-small font-medium hover:bg-press aria-pressed:bg-ink aria-pressed:text-on-ink"
          >
            {wide ? 'Collapse' : 'Expand'}
          </button>
        )}
        <button
          type="button"
          onClick={panel.close}
          aria-label="Close triage panel (Esc goes back one level)"
          title="Close"
          className={ICON_BUTTON}
        >
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 pt-1.5 pb-8">
        <h2
          ref={titleRef}
          tabIndex={-1}
          className="m-0 text-title leading-snug font-semibold [overflow-wrap:anywhere]"
        >
          {topText.title}
        </h2>
        {topText.sub && (
          <div className="text-small text-muted [overflow-wrap:anywhere]">{topText.sub}</div>
        )}
        <EntryIndex.Provider value={stack.length - 1}>
          <Body key={`${stack.length - 1}:${openerKey(top)}`} entry={top} data={data} />
        </EntryIndex.Provider>
      </div>
    </aside>,
    document.body,
  )
}
