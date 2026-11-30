import type { ReactElement } from 'react'
import { useTheme } from '@/hooks/useTheme'

/** Switches between the light and dark themes; the choice overrides the OS and is remembered. */
export function ThemeToggle(): ReactElement {
  const { theme, setTheme } = useTheme()
  const next = theme === 'dark' ? 'light' : 'dark'
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={`Switch to ${next} theme`}
      className="inline-flex h-[30px] items-center whitespace-nowrap rounded-[3px] bg-raised px-3 text-small font-medium hover:bg-press active:translate-y-px"
    >
      {next === 'dark' ? 'Dark' : 'Light'}
    </button>
  )
}
