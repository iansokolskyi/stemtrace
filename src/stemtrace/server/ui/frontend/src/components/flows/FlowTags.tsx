import type { ReactElement } from 'react'
import type { GraphNode } from '@/api/client'
import { Tag, Tags } from '@/components/Tag'
import { flowTags } from './flowSummary'

/** A flow's facts as tags (task count, failures, a chord callback that did not run); none when it has none. */
export function FlowTags({
  flow,
  className,
}: {
  flow: GraphNode['flow']
  className?: string
}): ReactElement | null {
  const tags = flowTags(flow)
  if (tags.length === 0) return null
  return (
    <Tags testId="flow-tags" className={className}>
      {tags.map((tag) => (
        <Tag key={tag.text} tone={tag.loud ? 'loud' : 'quiet'}>
          {tag.text}
        </Tag>
      ))}
    </Tags>
  )
}
