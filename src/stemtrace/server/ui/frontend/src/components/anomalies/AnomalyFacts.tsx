import type { ReactElement } from 'react'
import type { Anomaly } from '@/api/anomalies'
import { Fact, Meta } from '@/components/Tag'
import { anomalyFacts } from './anomalies'

/** Why an item is flagged, as labelled values divided by a rule (the lists; the callout has a sentence). */
export function AnomalyFacts({ anomaly }: { anomaly: Anomaly }): ReactElement | null {
  const facts = anomalyFacts(anomaly)
  if (facts.length === 0) return null
  return (
    <Meta testId="anomaly-facts" className="mt-0.5">
      {facts.map((fact) => (
        <Fact key={fact.label} label={fact.label}>
          {fact.value}
        </Fact>
      ))}
    </Meta>
  )
}
