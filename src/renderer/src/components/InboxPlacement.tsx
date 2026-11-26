import { Inbox, MailCheck, Settings2 } from 'lucide-react'
import type { PlacementCounts } from '@shared/inbox'
import { formatInt } from '../lib/format'

/** Short "83%" style rate, or a dash when nothing has been measured. */
export function rateText(c: PlacementCounts | null | undefined): string {
  return !c || c.inboxRate == null ? '—' : `${Math.round(c.inboxRate * 100)}%`
}

export function rateTone(c: PlacementCounts | null | undefined): 'success' | 'warning' | 'danger' | 'neutral' {
  if (!c || c.inboxRate == null) return 'neutral'
  return c.inboxRate >= 0.85 ? 'success' : c.inboxRate >= 0.6 ? 'warning' : 'danger'
}

/** Stacked bar: inbox / spam / other folder / not delivered. */
export function PlacementBar({ c }: { c: PlacementCounts }) {
  const parts = [
    { key: 'inbox', n: c.inbox, label: 'Inbox' },
    { key: 'spam', n: c.spam, label: 'Spam' },
    { key: 'other', n: c.other, label: 'Other folder' },
    { key: 'missing', n: c.notFound, label: 'Not delivered' }
  ]
  return (
    <div className="placement-bar" aria-label="Inbox placement breakdown">
      {c.measured > 0 ? (
        parts.filter((p) => p.n > 0).map((p) => <span key={p.key} className={`pb-${p.key}`} style={{ flexGrow: p.n }} title={`${p.label}: ${p.n}`} />)
      ) : (
        <span className="pb-empty" />
      )}
    </div>
  )
}

/** The headline inbox placement card used on the Dashboard, Reports and Usage Analytics. */
export function InboxHero({
  counts,
  seedMailboxes,
  scope,
  onManage,
  compact
}: {
  counts: PlacementCounts
  seedMailboxes: number
  scope: string
  onManage: () => void
  compact?: boolean
}) {
  const tone = rateTone(counts)
  return (
    <section className={`card inbox-hero${compact ? ' compact' : ''}`}>
      <div className="inbox-hero-main">
        <div className={`inbox-hero-icon tone-${tone}`}>
          <Inbox size={22} />
        </div>
        <div>
          <div className="inbox-hero-label">Inbox placement · {scope}</div>
          <div className={`inbox-hero-value tone-text-${tone}`}>{rateText(counts)}</div>
          <div className="inbox-hero-sub">
            {counts.measured > 0 ? (
              <>
                <strong>{formatInt(counts.inbox)}</strong> of {formatInt(counts.measured)} test emails reached the inbox
              </>
            ) : seedMailboxes === 0 ? (
              'Add test mailboxes to measure where your emails land.'
            ) : counts.pending > 0 ? (
              'Test emails sent; checking the test mailboxes…'
            ) : (
              'No inbox test results yet. Each new campaign is tested automatically.'
            )}
          </div>
        </div>
      </div>
      <div className="inbox-hero-side">
        <PlacementBar c={counts} />
        <div className="placement-legend">
          <span>
            <i className="pb-inbox" /> Inbox {formatInt(counts.inbox)}
          </span>
          <span>
            <i className="pb-spam" /> Spam {formatInt(counts.spam)}
          </span>
          <span>
            <i className="pb-other" /> Other folder {formatInt(counts.other)}
          </span>
          <span>
            <i className="pb-missing" /> Not delivered {formatInt(counts.notFound)}
          </span>
          {counts.pending > 0 && <span className="muted">Checking {formatInt(counts.pending)}</span>}
        </div>
        <div className="inbox-hero-foot">
          <span className="muted small">
            <MailCheck size={13} /> Measured on {formatInt(seedMailboxes)} test mailbox{seedMailboxes === 1 ? '' : 'es'} you own: a sample of where your
            emails land, not a count for every recipient.
          </span>
          <button className="btn btn-sm btn-ghost" onClick={onManage}>
            <Settings2 size={14} /> Test mailboxes
          </button>
        </div>
      </div>
    </section>
  )
}
