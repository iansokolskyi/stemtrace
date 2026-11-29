import type { RegisteredTask, TaskStatus } from '@/api/client'
import type { IconName } from '@/components/Icon'

/** What each status is called and drawn as. Only `not_registered` is loud: it is the problem. */
export const STATUS_LOOK: Record<TaskStatus, { word: string; icon: IconName; loud: boolean }> = {
  active: { word: 'Active', icon: 'check', loud: false },
  never_run: { word: 'Never run', icon: 'clock', loud: false },
  not_registered: { word: 'Unregistered', icon: 'alert', loud: true },
}

/** How many worker names a never-run note lists before it counts the rest. */
const MAX_HOSTS_IN_NOTE = 2

/** The tooltip of the Unregistered word: what it means for the task's runs. */
export const UNREGISTERED_HINT =
  'No worker has this task registered. New runs with this name may stay in Pending.'

/** The workers that register a never-run task: the first few by name, and how many more. */
export function registeringWorkers(task: RegisteredTask): { hosts: string[]; more: number } | null {
  // The server only calls a name never_run when a worker registers it, so there is a host
  if (task.status !== 'never_run') return null
  return {
    hosts: task.registered_by.slice(0, MAX_HOSTS_IN_NOTE),
    more: Math.max(0, task.registered_by.length - MAX_HOSTS_IN_NOTE),
  }
}

/** Whether a task matches the search: every word is in its name, group or status word. */
export function matchesQuery(task: RegisteredTask, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const haystack =
    `${task.name} ${task.task_group ?? ''} ${STATUS_LOOK[task.status].word}`.toLowerCase()
  return words.every((word) => haystack.includes(word))
}
