import type { ReactElement } from 'react'
import type { Anomaly } from '@/api/anomalies'
import { AnomalyFacts } from '@/components/anomalies/AnomalyFacts'
import { AnomalyFlag } from '@/components/anomalies/AnomalyFlag'
import { sinceAge, sinceTitle } from '@/components/anomalies/anomalies'
import { TaskName } from '@/components/TaskName'
import { ALL_ANOMALIES_ID, anomalyEntryId } from '@/components/triage/anomalyId'
import { openerProps, usePanel } from '@/components/triage/PanelContext'
import type { OverviewAnomalies } from './anomalyData'
import { LoadError } from './LoadError'
import { SubHeading } from './SubHeading'

/** Items listed before "Show all". */
const SHOWN = 5

/**
 * The anomalies half of "What's wrong": the fleet item first, then the oldest items, each opening
 * in the triage panel. More than `SHOWN` end in a button that opens the full list.
 */
export function AnomalyList({
  anomalies,
  stale,
}: {
  anomalies: OverviewAnomalies
  /** A refresh failed with earlier data held: the count is not current, so it is hidden. */
  stale: boolean
}): ReactElement {
  const panel = usePanel()
  const rows: Anomaly[] = [...(anomalies.fleet ? [anomalies.fleet] : []), ...anomalies.items]
  return (
    <div
      className="min-w-0 border-t border-rule @min-[1250px]:border-t-0 @min-[1250px]:border-l"
      data-testid="overview-anomalies"
    >
      <SubHeading
        title="Anomalies"
        count={stale ? undefined : anomalies.total}
        testId="anomalies-count"
      />
      {anomalies.fleetFailure && (
        <LoadError what="the notice that no workers are online" view={anomalies.fleetFailure} />
      )}
      <ul className="m-0 list-none p-0">
        {rows.slice(0, SHOWN).map((anomaly) => (
          <li
            key={anomalyEntryId(anomaly)}
            data-testid="overview-anomaly"
            data-kind={anomaly.kind}
            className="relative flex gap-3 border-t border-rule px-4 py-3 first:border-t-0 hover:bg-hover has-[[data-on]]:bg-[color-mix(in_srgb,var(--ink)_10%,var(--surface))]"
          >
            <AnomalyFlag kind={anomaly.kind} className="mt-0.5 self-start" />
            <div className="min-w-0 flex-1">
              <button
                type="button"
                {...openerProps(panel, { kind: 'anomaly', id: anomalyEntryId(anomaly) })}
                title={anomaly.name ?? undefined}
                className="block max-w-full text-left after:absolute after:inset-0"
              >
                {anomaly.name ? (
                  <TaskName name={anomaly.name} />
                ) : (
                  <span className="text-small font-medium">Fleet</span>
                )}
              </button>
              <AnomalyFacts anomaly={anomaly} />
            </div>
            <span
              data-testid="anomaly-age"
              title={sinceTitle(anomaly.since)}
              className="flex-none text-small text-muted"
            >
              {sinceAge(anomaly.since)}
            </span>
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && (
        <div className="px-4 pt-1 pb-2">
          <button
            type="button"
            {...openerProps(panel, { kind: 'anomaly', id: ALL_ANOMALIES_ID })}
            className="inline-flex h-[30px] items-center rounded-[3px] bg-raised px-3 text-small font-medium hover:bg-press"
          >
            Show all {rows.length}
          </button>
        </div>
      )}
    </div>
  )
}
