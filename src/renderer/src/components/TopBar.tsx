import { Moon, Sun, Monitor } from 'lucide-react'
import type { ThemeSetting } from '@shared/types'
import { useTheme } from '../hooks/useTheme'
import type { NavItem } from '../lib/nav'

const ORDER: ThemeSetting[] = ['dark', 'light', 'system']
const ICONS = { dark: Moon, light: Sun, system: Monitor }
const LABELS = { dark: 'Dark theme', light: 'Light theme', system: 'Follow Windows theme' }

export function TopBar({ item }: { item: NavItem }) {
  const { setting, setTheme } = useTheme()
  const Icon = ICONS[setting]
  const next = ORDER[(ORDER.indexOf(setting) + 1) % ORDER.length]

  return (
    <header className="topbar drag">
      <div className="topbar-title">
        <h1>{item.label}</h1>
        <span className="topbar-sub">{item.summary}</span>
      </div>
      <button
        className="icon-btn no-drag"
        onClick={() => setTheme(next)}
        title={`${LABELS[setting]} — click for ${LABELS[next].toLowerCase()}`}
        aria-label={`Switch to ${LABELS[next].toLowerCase()}`}
      >
        <Icon size={17} />
      </button>
    </header>
  )
}
