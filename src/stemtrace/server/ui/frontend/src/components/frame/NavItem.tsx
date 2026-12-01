import { Link } from '@tanstack/react-router'
import type { ReactElement } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { useCarriedRange } from '@/hooks/useCarriedRange'
import { formatBadge } from '@/utils/format'

interface NavItemProps {
  to: '/' | '/executions' | '/flows' | '/workers' | '/registry' | '/anomalies'
  label: string
  icon: IconName
  /**
   * A problem badge: the count (`99+` when large) with its word in the tooltip and for screen
   * readers; omitted when there is nothing wrong or the count is unknown.
   */
  badge?: { count: number; word: string; tone: 'failure' | 'anomaly' }
  onNavigate?: () => void
}

const BADGE = {
  failure: 'bg-failure text-on-failure',
  anomaly: 'bg-anomaly text-on-anomaly',
}

/** One sidebar destination; the current page gets aria-current and the selected fill. */
export function NavItem({ to, label, icon, badge, onNavigate }: NavItemProps): ReactElement {
  const carried = useCarriedRange()
  const className =
    'nav-item flex items-center gap-2.5 rounded-[3px] px-2.5 py-[7px] font-medium text-muted hover:bg-hover hover:text-ink'
  const content = (
    <>
      <Icon name={icon} size={16} />
      <span>{label}</span>
      {badge && (
        <span
          data-testid="nav-badge"
          title={`${badge.count} ${badge.word}`}
          className={`ml-auto whitespace-nowrap rounded-[3px] px-1.5 py-px text-meta font-medium ${BADGE[badge.tone]}`}
        >
          {formatBadge(badge.count)}
          <span className="sr-only"> {badge.word}</span>
        </span>
      )}
    </>
  )
  // Only Executions has a range; the other pages' search types have no such key, so each branch
  // is typed against its own route and a rename of `range` fails the build here.
  if (to === '/') {
    return (
      <Link
        to={to}
        search={carried}
        onClick={onNavigate}
        activeOptions={{ includeSearch: false, exact: true }}
        className={className}
      >
        {content}
      </Link>
    )
  }
  if (to === '/executions') {
    return (
      <Link
        to={to}
        search={carried}
        onClick={onNavigate}
        activeOptions={{ includeSearch: false }}
        className={className}
      >
        {content}
      </Link>
    )
  }
  return (
    <Link
      to={to}
      onClick={onNavigate}
      activeOptions={{ includeSearch: false }}
      className={className}
    >
      {content}
    </Link>
  )
}
