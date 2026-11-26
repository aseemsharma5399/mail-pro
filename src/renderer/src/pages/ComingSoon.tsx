import { CheckCircle2, Clock } from 'lucide-react'
import type { NavItem } from '../lib/nav'

/** Shown for sections whose phase has not been built yet. Deliberately has no inert buttons. */
export function ComingSoon({ item }: { item: NavItem }) {
  const Icon = item.icon
  return (
    <div className="page">
      <div className="card coming-soon">
        <div className="coming-icon">
          <Icon size={28} />
        </div>
        <div className="badge tone-accent">
          <Clock size={12} /> Planned for phase {item.phase}
        </div>
        <h2>{item.label}</h2>
        <p className="muted">{item.summary}</p>
        <ul className="planned">
          {item.planned.map((p) => (
            <li key={p}>
              <CheckCircle2 size={15} /> {p}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
