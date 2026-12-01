/**
 * TanStack Query hooks for API data fetching.
 *
 * Most hooks poll only while the WebSocket is disconnected; with it connected, WS events
 * invalidate them. A hook that polls with the socket up (the registry page) says so itself.
 */

import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { isNotFound } from '@/api/client'
import { useWebSocketContext } from '@/hooks/WebSocketContext'
import { TERMINAL_STATES } from '@/utils/events'
import {
  type ExecutionListResponse,
  type FetchExecutionsParams,
  type FetchGraphsParams,
  type FetchTasksParams,
  fetchExecutions,
  fetchGraph,
  fetchGraphs,
  fetchGroups,
  fetchGroupTimeseries,
  fetchHealth,
  fetchTask,
  fetchTaskRegistry,
  fetchTaskStats,
  fetchTasks,
  fetchWorkers,
  type GraphListResponse,
  type GraphResponse,
  type HealthResponse,
  HttpError,
  type TaskDetailResponse,
  type TaskGroupListResponse,
  type TaskListResponse,
  type TaskRegistryResponse,
  type TaskStatsResponse,
  type WorkerListResponse,
} from './client'
import { groupFailureRates } from './groupStats'

// Polling interval when WebSocket is disconnected
const POLL_INTERVAL = 5000
const PAGE_SIZE = 50

export function useTasks(
  params?: Omit<FetchTasksParams, 'limit' | 'offset'>,
  options: { enabled?: boolean } = {},
) {
  const { isConnected } = useWebSocketContext()

  return useQuery<TaskListResponse>({
    enabled: options.enabled,
    queryKey: ['tasks', params],
    queryFn: () => fetchTasks({ ...params, limit: PAGE_SIZE }),
    // Only poll when WS is disconnected
    refetchInterval: isConnected ? false : POLL_INTERVAL,
  })
}

/** Runs the Worker page lists. */
export const RECENT_RUNS = 25

/** The latest runs of one worker (no time window), for its page. Keyed under `executions`, so events refresh it. */
export function useRecentExecutions(hostname: string) {
  const { isConnected } = useWebSocketContext()

  return useQuery<ExecutionListResponse>({
    queryKey: ['executions', 'recent', hostname],
    queryFn: () => fetchExecutions({ hostname }, RECENT_RUNS, 0),
    refetchInterval: isConnected ? false : POLL_INTERVAL,
  })
}

/** Rows per Executions page (the API allows 500). */
export const EXECUTIONS_PAGE_SIZE = 200

/** The Executions list, a page of 200 at a time. A refetch (an event, or the poll while the socket is down) reloads every page loaded so far. */
export function useExecutions(params: FetchExecutionsParams, options: { enabled?: boolean } = {}) {
  const { isConnected } = useWebSocketContext()

  return useInfiniteQuery<
    ExecutionListResponse,
    Error,
    InfiniteData<ExecutionListResponse>,
    unknown[],
    number
  >({
    enabled: options.enabled,
    queryKey: ['executions', params],
    queryFn: ({ pageParam }) => fetchExecutions(params, EXECUTIONS_PAGE_SIZE, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      const nextOffset = lastPage.offset + lastPage.limit
      return nextOffset < lastPage.total ? nextOffset : undefined
    },
    // Only poll when WebSocket is disconnected
    refetchInterval: isConnected ? false : POLL_INTERVAL,
  })
}

/**
 * The task detail. It polls at POLL_INTERVAL while the WebSocket is down. With `watchAnomaly` (the
 * Task page) it also polls, connected or not, while the task is not terminal or carries an
 * anomaly: stuck, interrupted and unregistered anomalies start and end with no task event, so the
 * socket never invalidates for them. A terminal task with no anomaly is left to the socket.
 */
export function useTask(taskId: string, options?: { watchAnomaly?: boolean }) {
  const { isConnected } = useWebSocketContext()
  const watchAnomaly = options?.watchAnomaly ?? false

  return useQuery<TaskDetailResponse>({
    queryKey: ['tasks', taskId],
    queryFn: () => fetchTask(taskId),
    enabled: !!taskId,
    // A task that is no longer stored won't come back
    refetchInterval: (query) => {
      if (isNotFound(query.state.error)) return false
      if (!isConnected) return POLL_INTERVAL
      const detail = query.state.data
      // The server attaches anomalies only to non-terminal tasks, so `anomaly_detail` on a terminal
      // task is data held from before it finished; it keeps polling until a refetch clears it.
      const quiet =
        !watchAnomaly ||
        (detail !== undefined && TERMINAL_STATES.has(detail.task.state) && !detail.anomaly_detail)
      return quiet ? false : POLL_INTERVAL
    },
  })
}

export function useGraphs(
  params?: Omit<FetchGraphsParams, 'limit' | 'offset'>,
  options?: { retry?: boolean },
) {
  const { isConnected } = useWebSocketContext()

  return useQuery<GraphListResponse>({
    queryKey: ['graphs', params],
    queryFn: () => fetchGraphs({ ...params, limit: PAGE_SIZE }),
    // Only poll when WS is disconnected
    refetchInterval: isConnected ? false : POLL_INTERVAL,
    ...options,
  })
}

export function useGraphsInfinite(params?: Omit<FetchGraphsParams, 'limit' | 'offset'>) {
  const { isConnected } = useWebSocketContext()

  return useInfiniteQuery<
    GraphListResponse,
    Error,
    InfiniteData<GraphListResponse>,
    unknown[],
    number
  >({
    queryKey: ['graphs-infinite', params],
    queryFn: ({ pageParam }) =>
      fetchGraphs({
        ...params,
        limit: PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      const nextOffset = lastPage.offset + lastPage.limit
      return nextOffset < lastPage.total ? nextOffset : undefined
    },
    // Only poll first page when WS is disconnected
    refetchInterval: isConnected ? false : POLL_INTERVAL,
  })
}

export function useGraph(rootId: string) {
  const { isConnected } = useWebSocketContext()

  return useQuery<GraphResponse>({
    queryKey: ['graphs', rootId],
    queryFn: () => fetchGraph(rootId),
    enabled: !!rootId,
    // Only poll when WS is disconnected; a flow that is no longer stored won't come back
    refetchInterval: (query) =>
      isConnected || isNotFound(query.state.error) ? false : POLL_INTERVAL,
  })
}

export function useHealth() {
  const { isConnected } = useWebSocketContext()

  return useQuery<HealthResponse>({
    queryKey: ['health'],
    queryFn: fetchHealth,
    // Sync with data polling interval so status changes are consistent
    refetchInterval: isConnected ? false : POLL_INTERVAL,
  })
}

/** What the Registry page shows: the registry and the stats read together, so a row never mixes two moments. */
export interface RegistryPageData {
  registry: TaskRegistryResponse
  /** Null when the stats request failed in this snapshot: the stats cells stay empty. */
  stats: TaskStatsResponse | null
}

const REGISTRY_POLL_MS = 30_000

/**
 * The registry and its `within` stats in one query, one interval, so every row comes from one
 * snapshot. The first load asks Celery (inspect); polls read the stored state (`refresh=false`),
 * because inspect blocks while the broker is slow. The poll runs with the socket up too: events
 * do not invalidate this query. A failed stats request does not fail the page.
 */
export function useRegistryPage(within: string) {
  const queryClient = useQueryClient()
  const queryKey = ['registryPage', within]

  return useQuery<RegistryPageData>({
    queryKey,
    queryFn: async () => {
      const refresh = queryClient.getQueryData(queryKey) === undefined
      const [registry, stats] = await Promise.all([
        fetchTaskRegistry({ refresh }),
        fetchTaskStats(within).catch(() => null),
      ])
      return { registry, stats }
    },
    refetchInterval: REGISTRY_POLL_MS,
  })
}

/** Every worker, refreshed from Celery; the Workers list and each Worker page share it. */
export function useWorkers() {
  return useQuery<WorkerListResponse>({
    queryKey: ['workers'],
    // Every read asks the workers (the server paces and bounds the inspect). A read that only
    // took what the server knows would miss a killed worker, and the socket carries no worker
    // events, so the poll is the only refresh.
    queryFn: () => fetchWorkers(),
    refetchInterval: 30000,
  })
}

const GROUPS_POLL_MS = 30_000

/**
 * The task groups, for the sidebar and the filter suggestions. An error (an older server
 * without `/api/groups` answers 404) is not retried: callers treat "no data" as "no groups".
 */
export function useGroups() {
  return useQuery<TaskGroupListResponse>({
    queryKey: ['groups'],
    queryFn: fetchGroups,
    // A 404 means this server has no such endpoint and will not grow one: stop asking. Any other
    // failure may pass, so the next refresh is still due.
    refetchInterval: (query) => {
      const error = query.state.error
      return error instanceof HttpError && error.status === 404 ? false : GROUPS_POLL_MS
    },
    retry: false,
  })
}

/**
 * Each task group's failure rate over `within`: failures / outcomes, by the run's current state
 * (a run still going has no outcome). Undefined `within` is the whole retention. No data while
 * loading, and none when the request fails (an older server answers 404): callers then show no
 * rate.
 */
export function useGroupFailureRates(within: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['stats', 'group-failure-rates', within],
    queryFn: () => fetchGroupTimeseries(within),
    select: groupFailureRates,
    enabled,
    // A 404 means this server has no such endpoint: stop asking. Other failures may pass.
    refetchInterval: (query) => {
      const error = query.state.error
      return error instanceof HttpError && error.status === 404 ? false : GROUPS_POLL_MS
    },
    retry: false,
  })
}

/**
 * What the server already knows of the registry, read without asking the workers
 * (`refresh=false`: the inspect call blocks while the broker is slow). The sidebar badges and
 * `useRegisteredTask` share it, so it is one request.
 */
export const registrySnapshot = {
  queryKey: ['badges', 'registry'],
  queryFn: () => fetchTaskRegistry({ refresh: false }),
}

/** The registry entry for exactly `name`; idle while `name` is undefined, none when the request fails. */
export function useRegisteredTask(name: string | undefined) {
  return useQuery({
    ...registrySnapshot,
    select: (response) => response.tasks.find((task) => task.name === name),
    enabled: name !== undefined,
    retry: false,
  })
}

/**
 * What the server already knows of the workers, read without asking Celery (`refresh=false`:
 * the inspect call blocks while the broker is slow). The sidebar badge and the command palette
 * share it, so it is one request.
 */
export const workersSnapshot = {
  queryKey: ['badges', 'workers'],
  queryFn: () => fetchWorkers({ refresh: false }),
}
