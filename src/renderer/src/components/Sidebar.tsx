import { Mail } from 'lucide-react'
import { NAV_ITEMS, type NavItem, type PageId } from '../lib/nav'

interface Props {
  active: PageId
  onNavigate: (page: PageId) => void
}

export function Sidebar({ active, onNavigate }: Props) {
  const sections = NAV_ITEMS.reduce<Record<string, NavItem[]>>((acc, item) => {
    ;(acc[item.section] ??= []).push(item)
    return acc
  }, {})

  return (
    <aside className="sidebar">
      <div className="brand drag">
        <div className="brand-mark">
          <Mail size={18} strokeWidth={2.4} />
        </div>
        <div className="brand-text">
          <div className="brand-name">Mail Studio Pro</div>
          <div className="brand-tag">Design. Personalise. Deliver.</div>
        </div>
      </div>

      <nav className="nav" aria-label="Main navigation">
        {Object.entries(sections).map(([section, items]) => (
          <div className="nav-section" key={section}>
            <div className="nav-section-label">{section}</div>
            {items.map((item) => {
              const Icon = item.icon
              const isActive = item.id === active
              return (
                <button
                  key={item.id}
                  className={`nav-item${isActive ? ' active' : ''}`}
                  onClick={() => onNavigate(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <Icon size={17} strokeWidth={2} />
                  <span>{item.label}</span>
                  {item.phase > 1 && <span className="nav-soon" title={`Arrives in phase ${item.phase}`}>P{item.phase}</span>}
                </button>
              )
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar-footer">
        <span className="dot dot-success" /> Local workspace · offline ready
      </div>
    </aside>
  )
}
