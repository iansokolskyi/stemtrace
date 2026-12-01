export function formatDuration(ms: number | null): string {
  if (ms === null) return ''
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${(ms / 60000).toFixed(1)}m`
}

/** A UTC clock time, `11:58:00` (24 hour); empty when none. The panel names the zone once. */
export function formatUtcTime(timestamp: string | null | undefined): string {
  if (!timestamp) return ''
  const time = new Date(timestamp).getTime()
  return Number.isNaN(time) ? '' : new Date(time).toISOString().slice(11, 19)
}

/** A UTC date, `Oct 17, 2026`; empty when none. */
export function formatUtcDate(timestamp: string | null | undefined): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
}

/** A UTC date and time, `Oct 17, 2026 11:58:00`; empty when none. The panel names the zone once. */
export function formatUtcDateTime(timestamp: string | null | undefined): string {
  const date = formatUtcDate(timestamp)
  return date && `${date} ${formatUtcTime(timestamp)}`
}

/** A date as the YYYY-MM-DD the filters send: its UTC day, the zone the server reads them in. */
export function formatDateParam(date: Date | undefined): string | undefined {
  if (!date) return undefined
  return date.toISOString().slice(0, 10)
}

/** Parses YYYY-MM-DD to midnight UTC; undefined when it isn't a real date. */
export function parseDateParam(str: string | undefined): Date | undefined {
  if (!str) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str)
  if (!match) return undefined
  // Date rolls 2026-02-30 over to March, so check it didn't
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined
  }
  return date
}

/** A YYYY-MM-DD filter value as a UTC date, `Oct 17, 2026`. */
export function formatDateParamLabel(value: string | undefined): string | undefined {
  const date = parseDateParam(value)
  return date && formatUtcDate(date.toISOString())
}

/** A span as `120ms`, `1.5s`, `42s`, `3m 5s` or `1h 20m`; empty when unknown. */
export function formatSpan(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** How long ago a timestamp was: `just now`, `5m ago`, `3h ago`, else the date; empty if none. */
export function formatAgo(timestamp: string | null): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  const diff = Date.now() - date.getTime()
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return formatUtcDate(timestamp)
}

/** A URL date filter if it is a real YYYY-MM-DD date, else undefined. */
export function dateSearchParam(value: unknown): string | undefined {
  return typeof value === 'string' && parseDateParam(value) ? value : undefined
}

/** A count with thousands separators (`1,204`), the same wherever the page shows one. */
export function formatCount(count: number): string {
  return count.toLocaleString('en-US')
}

/** A sidebar badge's count, capped so a long list never widens it (`99+`). */
export function formatBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}

/** A rate as `0%`, `3.4%` (under 10%, one decimal) or `12%`. */
export function formatPercent(rate: number): string {
  if (rate === 0) return '0%'
  return `${(rate * 100).toFixed(rate < 0.1 ? 1 : 0)}%`
}

/** Strips the `celery@` every default worker name starts with. */
export const shortHost = (hostname: string): string => hostname.replace(/^celery@/, '')
