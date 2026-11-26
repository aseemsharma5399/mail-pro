import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

export function Card({
  title,
  subtitle,
  action,
  children,
  className = ''
}: {
  title?: string
  subtitle?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={`card ${className}`}>
      {(title || action) && (
        <header className="card-header">
          <div>
            {title && <h3>{title}</h3>}
            {subtitle && <p className="card-sub">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'accent'
}: {
  label: string
  value: string
  hint?: string
  icon: LucideIcon
  tone?: 'accent' | 'success' | 'danger' | 'warning' | 'info' | 'neutral'
}) {
  return (
    <div className="stat card">
      <div className={`stat-icon tone-${tone}`}>
        <Icon size={18} />
      </div>
      <div className="stat-body">
        <div className="stat-label">{label}</div>
        <div className="stat-value">{value}</div>
        {hint && <div className="stat-hint">{hint}</div>}
      </div>
    </div>
  )
}

export function ChartEmpty({ message }: { message: string }) {
  return <div className="chart-empty">{message}</div>
}

const STATUS_TONE: Record<string, string> = {
  active: 'success',
  running: 'info',
  scheduled: 'accent',
  completed: 'success',
  paused: 'warning',
  draft: 'neutral',
  disabled: 'neutral',
  cancelled: 'neutral',
  failed: 'danger',
  error: 'danger',
  subscribed: 'success',
  pending: 'accent',
  unsubscribed: 'neutral',
  bounced: 'warning',
  complained: 'danger',
  manual: 'neutral',
  accepted: 'success',
  processing: 'info',
  retryable: 'warning',
  permanently_failed: 'danger'
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge tone-${STATUS_TONE[status] ?? 'neutral'}`}>{status.replace(/_/g, ' ')}</span>
}
