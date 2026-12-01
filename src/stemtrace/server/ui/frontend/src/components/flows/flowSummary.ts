import type { GraphNode } from '@/api/client'

/** The root task's own name segment: the flow's title. */
export function flowTitle(name: string): string {
  return name.slice(name.lastIndexOf('.') + 1)
}

/**
 * The title of a GROUP or CHORD box: "Chord of 12 fetch", or "Group of 3 tasks" when the members
 * share no name. The flow page's box and the Flows list both draw it.
 */
export function containerTitle(
  type: 'GROUP' | 'CHORD',
  memberCount: number,
  sharedName: string | null,
): string {
  return `${type === 'CHORD' ? 'Chord' : 'Group'} of ${memberCount} ${sharedName ?? 'tasks'}`
}

/**
 * The title of a flow's row: the container title for a GROUP or CHORD root, the root's own short
 * name for a TASK root and for a server that sends no member fields.
 */
export function flowRowTitle(graph: GraphNode): string {
  return rootTitle(graph, graph.flow?.member_count, graph.flow?.member_name)
}

/**
 * The same title from a root's member fields, for the flow page: its graph has no `flow` summary,
 * so the page passes what its layout counted, which equals the server's (`layout-flow.spec.ts`).
 */
export function rootTitle(
  root: Pick<GraphNode, 'node_type' | 'name'>,
  memberCount: number | null | undefined,
  memberName: string | null | undefined,
): string {
  if ((root.node_type !== 'GROUP' && root.node_type !== 'CHORD') || memberCount == null) {
    return flowTitle(root.name)
  }
  return containerTitle(root.node_type, memberCount, memberName || null)
}

/** One fact about a flow, drawn as a tag: `50 tasks`, `3 failed` or `Callback not run`. */
export interface FlowTag {
  text: string
  /** A failure needs a look; the other facts stay quiet. */
  loud: boolean
}

/**
 * The tags of a flow: its task count, how many failed and whether a chord callback did not run.
 * Each renders only when true; with no summary from the server there are none.
 */
export function flowTags(flow: GraphNode['flow']): FlowTag[] {
  if (!flow) return []
  const failed = (flow.state_counts.FAILURE ?? 0) + (flow.state_counts.REJECTED ?? 0)
  const tags: FlowTag[] = []
  if (flow.task_count > 0) {
    tags.push({
      text: `${flow.task_count} ${flow.task_count === 1 ? 'task' : 'tasks'}`,
      loud: false,
    })
  }
  if (failed > 0) tags.push({ text: `${failed} failed`, loud: true })
  if (flow.not_run_count > 0) tags.push({ text: 'Callback not run', loud: false })
  return tags
}
