import type { TaskNode } from '@/api/client'

/**
 * How many times the task retried: the highest retry number any event reports, and for a RETRY
 * event one more than its own number, because the worker stamps a retry with the attempt that
 * asked for it (the first RETRY reports 0, and the second attempt starts at 1).
 */
export function retryCount(task: TaskNode): number {
  return task.events.reduce((most, event) => {
    const retries = event.retries ?? 0
    return Math.max(most, event.state === 'RETRY' ? retries + 1 : retries)
  }, 0)
}
