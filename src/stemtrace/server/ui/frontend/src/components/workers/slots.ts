import type { Worker } from '@/api/client'

/** What a worker's pool fields let the UI say; each part is null when the server sent no value. */
export interface PoolUsage {
  /** True when the server sent a pool name or a slot count: the cell then shows a pool line. */
  show: boolean
  /** The pool's name, for example `prefork`. */
  pool: string | null
  /** Busy slots out of all (`3/8`); `8 slots` or `3 active` when only one is known; null when idle. */
  usage: string | null
  /** True when a live `active` count backs the line: it then replaces the registered/seen line. */
  counted: boolean
  /** `3/8` for a row; null unless both numbers are known and a slot is busy. */
  count: string | null
  /** Busy share of the slots, clamped to 0..1; null unless both numbers are known. */
  fill: number | null
}

const isCount = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/** Fields an older server doesn't send hide their part; nothing here is ever a placeholder. */
export function poolUsage(worker: Worker): PoolUsage {
  const pool = worker.pool || null
  const slots = isCount(worker.concurrency) && worker.concurrency > 0 ? worker.concurrency : null
  const active = isCount(worker.active) ? worker.active : null
  const known = slots !== null && active !== null
  // R1: no zero count. An idle pool shows its meter and name only.
  const count = known && active > 0 ? `${active}/${slots}` : null
  let usage = count
  if (!known && slots !== null) usage = `${slots} slots`
  else if (!known && active !== null && active > 0) usage = `${active} active`
  const show = Boolean(pool) || slots !== null
  return {
    show,
    pool,
    usage: show ? usage : null,
    counted: show && active !== null,
    count,
    fill: known ? Math.min(active, slots) / slots : null,
  }
}
