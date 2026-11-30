import type { ReactElement, Ref } from 'react'
import { anomalyTotal, useAnomalyBadge } from '@/api/anomalies'
import { useHealth } from '@/api/queries'
import { LogoutButton } from '@/components/LogoutButton'
import { SproutMark } from '@/components/SproutMark'
import { useProblemCounts } from '@/hooks/useProblemCounts'
import { LiveStatus } from './LiveStatus'
import { NavItem } from './NavItem'
import { SidebarGroups } from './SidebarGroups'
import { ThemeToggle } from './ThemeToggle'

interface SidebarProps {
  /** Below 900px the sidebar is an off-canvas drawer. */
  isDrawer: boolean
  open: boolean
  onNavigate: () => void
  ref?: Ref<HTMLElement>
}

/** Fixed navigation: brand, the pages with their problem badges, and the live/theme footer. */
export function Sidebar({ isDrawer, open, onNavigate, ref }: SidebarProps): ReactElement {
  const { offlineWorkers, notRegistered } = useProblemCounts()
  const { data: health } = useHealth()
  const { data: anomalies } = useAnomalyBadge()
  const anomalyCount = anomalies ? anomalyTotal(anomalies.counts) : 0
  const hidden = isDrawer && !open

  return (
    <aside
      ref={ref}
      id="sidebar"
      aria-label="Primary navigation"
      inert={hidden}
      className={`z-40 flex h-dvh flex-col bg-surface ${
        isDrawer
          ? `fixed inset-y-0 left-0 w-[272px] max-w-[86vw] shadow-pop transition-transform duration-200 ${open ? 'translate-x-0' : 'invisible -translate-x-[102%]'}`
          : 'sticky top-0 self-start'
      }`}
    >
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
        <SproutMark size={30} className="flex-none" />
        <div>
          <b className="block text-title font-semibold tracking-[-0.01em]">stemtrace</b>
          {health?.broker && (
            <small className="flex gap-1 text-meta leading-snug text-muted">
              <span>Broker</span>
              <span className="text-ink">{health.broker}</span>
            </small>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-2 pb-3">
        <nav aria-label="Sections" className="flex flex-col gap-0.5">
          <NavItem to="/" label="Overview" icon="grid" onNavigate={onNavigate} />
          <NavItem to="/executions" label="Executions" icon="list" onNavigate={onNavigate} />
          <NavItem to="/flows" label="Flows" icon="flow" onNavigate={onNavigate} />
          <NavItem
            to="/workers"
            label="Workers"
            icon="server"
            onNavigate={onNavigate}
            badge={
              offlineWorkers
                ? { count: offlineWorkers, word: 'offline', tone: 'failure' }
                : undefined
            }
          />
          <NavItem
            to="/registry"
            label="Registry"
            icon="book"
            onNavigate={onNavigate}
            badge={
              notRegistered
                ? { count: notRegistered, word: 'unregistered', tone: 'anomaly' }
                : undefined
            }
          />
          <NavItem
            to="/anomalies"
            label="Anomalies"
            icon="alert"
            onNavigate={onNavigate}
            badge={
              anomalyCount
                ? {
                    count: anomalyCount,
                    word: anomalyCount === 1 ? 'anomaly' : 'anomalies',
                    tone: 'anomaly',
                  }
                : undefined
            }
          />
        </nav>
        <SidebarGroups onNavigate={onNavigate} />
      </div>
      <div className="flex flex-col items-start gap-2.5 px-4 pt-2.5 pb-3.5">
        <LiveStatus />
        <div className="flex flex-wrap items-center gap-2.5">
          <ThemeToggle />
          <LogoutButton />
        </div>
        {health?.version && (
          <span className="text-meta leading-snug text-muted">Version {health.version}</span>
        )}
      </div>
    </aside>
  )
}
