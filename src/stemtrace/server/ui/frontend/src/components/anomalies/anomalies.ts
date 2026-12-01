import type { Anomaly, AnomalyEvidence, AnomalyKind } from '@/api/anomalies'
import { formatAgo, formatSpan, shortHost } from '@/utils/format'

/** The word an anomaly kind is shown with (never colour alone: the chip pairs it with an icon). */
export const KIND_WORD: Record<AnomalyKind, string> = {
  stuck: 'Stuck',
  interrupted: 'Interrupted',
  unregistered: 'Unregistered',
  no_workers_online: 'No workers online',
}

/** The callout heading of an anomaly: its kind word; the sentence under it says why (R8). */
export function kindHeading(anomaly: Anomaly): string {
  return KIND_WORD[anomaly.kind]
}

const STOPPED: Record<AnomalyEvidence, string> = {
  worker_shutdown: 'shut down',
  worker_terminating: 'was terminated',
  worker_restarted: 'restarted',
  cancelled_retry: 'stopped and cancelled the task',
}

/** What stopped the worker, as a value for a labelled fact. */
const CAUSE: Record<AnomalyEvidence, string> = {
  worker_shutdown: 'Shut down',
  worker_terminating: 'Terminated',
  worker_restarted: 'Restarted',
  cancelled_retry: 'Cancelled',
}

/** One labelled value of an anomaly row (`Running` `2h 10m`). */
export interface AnomalyFact {
  label: string
  value: string
}

/** Why the item is flagged as labelled values, for the rows of a list (the callout has `explain`). */
export function anomalyFacts(anomaly: Anomaly): AnomalyFact[] {
  const host = anomaly.hostname ? shortHost(anomaly.hostname) : null
  const facts: AnomalyFact[] = []
  switch (anomaly.kind) {
    case 'stuck':
      facts.push({ label: 'Running', value: formatSpan(anomaly.elapsed_ms) })
      facts.push({ label: 'Limit', value: formatSpan(anomaly.threshold_ms) })
      break
    case 'interrupted':
      if (anomaly.evidence) facts.push({ label: 'Cause', value: CAUSE[anomaly.evidence] })
      break
    case 'unregistered':
      facts.push({ label: 'Pending', value: tasks(anomaly.task_count) })
      if (anomaly.similar_name) facts.push({ label: 'Similar to', value: anomaly.similar_name })
      break
    case 'no_workers_online':
      facts.push({ label: 'Waiting', value: tasks(anomaly.task_count) })
      break
  }
  if (host) facts.unshift({ label: 'Worker', value: host })
  return facts
}

const tasks = (count: number): string => `${count} ${count === 1 ? 'task' : 'tasks'}`

/** Why the item is flagged, in a sentence built from the API's fields (the server sends no text). */
export function explain(anomaly: Anomaly): string {
  const host = anomaly.hostname ? shortHost(anomaly.hostname) : null
  switch (anomaly.kind) {
    case 'stuck': {
      const parts = [`No result seen for ${formatSpan(anomaly.elapsed_ms)}`]
      if (host) parts[0] += ` on ${host}`
      let limit = `the limit for this task is ${formatSpan(anomaly.threshold_ms)}`
      if (anomaly.p95_ms !== null) {
        limit += ` (p95 ${formatSpan(anomaly.p95_ms)} over ${anomaly.runtime_samples} runs)`
      }
      return `${parts[0]}; ${limit}.`
    }
    case 'interrupted': {
      const verb = anomaly.evidence ? STOPPED[anomaly.evidence] : 'stopped'
      return `${host ?? 'The worker'} ${verb} while this task was running; no result seen since.`
    }
    case 'unregistered': {
      const base = `${tasks(anomaly.task_count)} pending; no online worker registers this name`
      return anomaly.similar_name ? `${base}. Similar to ${anomaly.similar_name}.` : `${base}.`
    }
    case 'no_workers_online':
      return `${tasks(anomaly.task_count)} waiting and no worker is online to run them.`
  }
}

/** `38m ago`: the item's age, muted beside it; the start in UTC is its tooltip (`sinceTitle`). */
export const sinceAge = (since: string): string => formatAgo(since)

/** `38m`: how long the item has lasted, to the minute, for the callout's age slot (a row says `38m ago`). */
export function sinceSpan(since: string): string {
  const ms = Math.max(0, Date.now() - Date.parse(since))
  return ms < 60_000 ? '<1m' : formatSpan(Math.floor(ms / 60_000) * 60_000)
}

/** `Since 11:20 UTC`: the start of the item in UTC, so a report reads the same everywhere. */
export function sinceTitle(since: string, lead = 'Since'): string {
  return `${lead} ${new Date(since).toISOString().slice(11, 16)} UTC`
}

/** Shared look of the anomaly links, the same as the task page's quiet buttons. */
export const ACTION =
  'inline-flex h-[30px] min-w-0 max-w-full items-center gap-1.5 rounded-[3px] bg-raised px-3 text-small font-medium whitespace-nowrap text-ink hover:bg-press'
