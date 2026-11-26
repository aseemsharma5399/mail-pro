import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Ban, Copy, Info, Megaphone, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { CAN_CANCEL, CAN_DELETE, CAN_PAUSE, CAN_RESUME, STRATEGY_INFO, type Campaign, type QueueRow } from '@shared/campaigns'
import { StatusBadge } from '../../components/Card'
import { ConfirmDialog } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { formatDateTime, formatInt } from '../../lib/format'
import { Wizard } from './Wizard'
import { useQueueLive } from '../queue/SendingQueue'

type View = { kind: 'list' } | { kind: 'wizard'; id: number } | { kind: 'detail'; id: number }

export function Campaigns() {
  const [view, setView] = useState<View>({ kind: 'list' })
  if (view.kind === 'wizard') {
    return <Wizard id={view.id} onExit={() => setView({ kind: 'list' })} onLaunched={(c) => setView({ kind: 'detail', id: c.id })} />
  }
  if (view.kind === 'detail') return <Detail id={view.id} onBack={() => setView({ kind: 'list' })} onOpen={setView} />
  return <List onOpen={setView} />
}

function Progress({ c }: { c: Campaign }) {
  const p = c.progress
  const total = c.totalRecipients || 1
  const seg = (n: number, cls: string) => (n > 0 ? <span className={cls} style={{ width: `${(n / total) * 100}%` }} /> : null)
  return (
    <div className="camp-progress" title={`${p.accepted} accepted · ${p.failed + p.permanentlyFailed} failed · ${p.pending + p.retryable + p.processing} waiting · ${p.cancelled} cancelled`}>
      {seg(p.accepted, 'fill-accepted')}
      {seg(p.failed + p.permanentlyFailed, 'fill-failed')}
      {seg(p.cancelled, 'fill-cancelled')}
    </div>
  )
}

function useActions(reload: () => void) {
  const toast = useToast()
  const [confirm, setConfirm] = useState<{ c: Campaign; kind: 'cancel' | 'delete' } | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true)
    try {
      await fn()
      toast('success', msg)
      reload()
    } catch (e) {
      toast('danger', 'Action failed', errorMessage(e))
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }
  const dialog = confirm && (
    <ConfirmDialog
      title={confirm.kind === 'cancel' ? `Cancel “${confirm.c.name}”?` : `Delete “${confirm.c.name}”?`}
      danger
      busy={busy}
      confirmLabel={confirm.kind === 'cancel' ? 'Cancel campaign' : 'Delete campaign'}
      message={
        <p>
          {confirm.kind === 'cancel'
            ? 'Emails not yet sent will not be sent. Emails already accepted by the server cannot be recalled. This cannot be undone.'
            : 'The campaign and its recipient list are removed. Sending statistics already recorded stay in reports.'}
        </p>
      }
      onCancel={() => setConfirm(null)}
      onConfirm={() =>
        confirm.kind === 'cancel'
          ? run(() => window.api.campaigns.cancel(confirm.c.id), 'Campaign cancelled')
          : run(() => window.api.campaigns.delete(confirm.c.id), 'Campaign deleted')
      }
    />
  )
  return { run, setConfirm, dialog, busy }
}

function ActionButtons({ c, a, onOpen }: { c: Campaign; a: ReturnType<typeof useActions>; onOpen: (v: View) => void }) {
  return (
    <div className="btn-row tight">
      {c.status === 'draft' && (
        <button className="btn btn-sm btn-primary" onClick={() => onOpen({ kind: 'wizard', id: c.id })}>
          <Pencil size={13} /> Continue
        </button>
      )}
      {CAN_PAUSE.includes(c.status) && (
        <button className="btn btn-sm" disabled={a.busy} onClick={() => a.run(() => window.api.campaigns.pause(c.id), 'Campaign paused')}>
          <Pause size={13} /> Pause
        </button>
      )}
      {CAN_RESUME.includes(c.status) && (
        <button className="btn btn-sm" disabled={a.busy} onClick={() => a.run(() => window.api.campaigns.resume(c.id), 'Campaign resumed')}>
          <Play size={13} /> Resume
        </button>
      )}
      {CAN_CANCEL.includes(c.status) && (
        <button className="btn btn-sm danger-text" disabled={a.busy} onClick={() => a.setConfirm({ c, kind: 'cancel' })}>
          <Ban size={13} /> Cancel
        </button>
      )}
      <button className="icon-btn" title="Duplicate as a new draft" aria-label="Duplicate" disabled={a.busy} onClick={() => a.run(() => window.api.campaigns.duplicate(c.id), 'Copied as a new draft')}>
        <Copy size={14} />
      </button>
      {CAN_DELETE.includes(c.status) && (
        <button className="icon-btn danger" title="Delete" aria-label="Delete" onClick={() => a.setConfirm({ c, kind: 'delete' })}>
          <Trash2 size={14} />
        </button>
      )}
    </div>
  )
}

function StatusNote({ c }: { c: Campaign }) {
  if (!c.statusNote) return null
  return (
    <div className={`notice ${c.status === 'paused' ? 'tone-warning' : 'tone-info'} engine-note`}>
      <Info size={15} /> {c.statusNote}
    </div>
  )
}

function List({ onOpen }: { onOpen: (v: View) => void }) {
  const [list, setList] = useState<Campaign[] | null>(null)
  const toast = useToast()
  const load = useCallback(() => window.api.campaigns.list().then(setList, (e) => toast('danger', 'Could not load campaigns', errorMessage(e))), [toast])
  useEffect(() => {
    load()
  }, [load])
  useQueueLive(load)
  const a = useActions(load)

  async function create() {
    try {
      const c = await window.api.campaigns.create('Untitled campaign')
      onOpen({ kind: 'wizard', id: c.id })
    } catch (e) {
      toast('danger', 'Could not create a campaign', errorMessage(e))
    }
  }

  if (!list) return <div className="loading">Loading campaigns…</div>
  return (
    <div className="page">
      <div className="page-actions">
        <p className="muted small no-margin">Create a campaign in ten guided steps. Drafts are saved as you go.</p>
        {list.length > 0 && (
          <button className="btn btn-primary" onClick={create}>
            <Plus size={15} /> New campaign
          </button>
        )}
      </div>
      {list.length === 0 ? (
        <div className="card empty-contacts">
          <Megaphone size={34} />
          <h2>No campaigns yet</h2>
          <p className="muted">You need a contact group, a template and an SMTP account. The wizard checks each one as you go.</p>
          <button className="btn btn-primary" onClick={create}>
            <Plus size={15} /> Create your first campaign
          </button>
        </div>
      ) : (
        <div className="card table-card">
          <table className="table camp-table">
            <thead>
              <tr>
                <th>Campaign</th>
                <th>Status</th>
                <th className="num">Recipients</th>
                <th>Progress</th>
                <th>Schedule</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td>
                    <button className="link-plain" onClick={() => onOpen(c.status === 'draft' ? { kind: 'wizard', id: c.id } : { kind: 'detail', id: c.id })}>
                      <strong>{c.name}</strong>
                    </button>
                    <div className="muted small">
                      {c.status === 'draft' ? `Draft · step ${c.wizardStep} of 10` : c.statusNote ?? `${c.groupName ?? 'Deleted group'} · ${STRATEGY_INFO[c.strategy].label}`}
                    </div>
                  </td>
                  <td>
                    <StatusBadge status={c.status} />
                  </td>
                  <td className="num">{c.status === 'draft' ? '—' : formatInt(c.totalRecipients)}</td>
                  <td>{c.status === 'draft' ? <span className="muted small">—</span> : <Progress c={c} />}</td>
                  <td className="small">{c.status === 'draft' ? '—' : c.scheduledAt ? formatDateTime(c.scheduledAt) : '—'}</td>
                  <td>
                    <ActionButtons c={c} a={a} onOpen={onOpen} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {a.dialog}
    </div>
  )
}

function Detail({ id, onBack, onOpen }: { id: number; onBack: () => void; onOpen: (v: View) => void }) {
  const [c, setC] = useState<Campaign | null>(null)
  const [rows, setRows] = useState<QueueRow[]>([])
  const toast = useToast()
  const load = useCallback(() => {
    window.api.campaigns.get(id).then(setC, (e) => toast('danger', 'Could not load the campaign', errorMessage(e)))
    window.api.campaigns.recipients(id).then(setRows)
  }, [id, toast])
  useEffect(() => {
    load()
  }, [load])
  useQueueLive(load)
  const a = useActions(() => {
    load()
  })
  if (!c) return <div className="loading">Loading…</div>
  const p = c.progress
  return (
    <div className="page">
      <div className="page-actions">
        <button className="btn btn-ghost" onClick={onBack}>
          <ArrowLeft size={15} /> All campaigns
        </button>
        <ActionButtons
          c={c}
          a={{
            ...a,
            run: async (fn, msg) => {
              await a.run(fn, msg)
              if (msg.startsWith('Campaign deleted')) onBack()
            }
          }}
          onOpen={onOpen}
        />
      </div>
      <div className="card camp-head">
        <div>
          <h2>
            {c.name} <StatusBadge status={c.status} />
          </h2>
          <p className="muted small">
            Confirmed {c.launchedAt ? formatDateTime(c.launchedAt) : '—'} · {c.scheduledAt ? `starts ${formatDateTime(c.scheduledAt)}` : ''}
          </p>
        </div>
        <Progress c={c} />
      </div>
      <StatusNote c={c} />
      <div className="stats-grid six">
        <Tile label="Recipients" value={c.totalRecipients} />
        <Tile label="Excluded" value={c.excludedRecipients} />
        <Tile label="SMTP accepted" value={p.accepted} tone="success" />
        <Tile label="Failed" value={p.failed + p.permanentlyFailed} tone="danger" />
        <Tile label="Waiting" value={p.pending + p.retryable + p.processing} tone="accent" />
        <Tile label="Cancelled" value={p.cancelled} />
      </div>
      <div className="grid-2">
        <div className="card">
          <h3>Details</h3>
          <dl className="summary">
            <div>
              <dt>Group</dt>
              <dd>{c.groupName ?? '—'}</dd>
            </div>
            <div>
              <dt>Template</dt>
              <dd>{c.templateName ?? '—'} (content frozen when confirmed)</dd>
            </div>
            <div>
              <dt>Subject</dt>
              <dd>{c.subject}</dd>
            </div>
            <div>
              <dt>Sender</dt>
              <dd>
                {c.senderName} · {c.config.senderMode === 'account' ? 'each account’s own address' : c.senderEmail}
              </dd>
            </div>
            <div>
              <dt>Rotation</dt>
              <dd>
                {STRATEGY_INFO[c.strategy].label} · {c.config.accountIds.length} account(s)
              </dd>
            </div>
            <div>
              <dt>Rate</dt>
              <dd>{c.ratePerHour ? `Up to ${formatInt(c.ratePerHour)} / hour` : 'Account limits only'}</dd>
            </div>
            <div>
              <dt>Test email</dt>
              <dd>{c.testSentAt ? `${c.testRecipient}, ${formatDateTime(c.testSentAt)}` : 'Not sent'}</dd>
            </div>
          </dl>
        </div>
        <div className="card table-card">
          <h3 style={{ padding: '10px 10px 0' }}>Recipients {rows.length >= 200 && <span className="muted small">(first 200)</span>}</h3>
          <div className="issues-scroll tall">
            <table className="table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Status</th>
                  <th className="num">Attempts</th>
                  <th>Account</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} title={r.lastError ?? ''}>
                    <td className="selectable">{r.email}</td>
                    <td>
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="num">{r.attempts}</td>
                    <td className="small muted">{r.account ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {a.dialog}
    </div>
  )
}

function Tile({ label, value, tone = 'neutral' }: { label: string; value: number; tone?: string }) {
  return (
    <div className={`mini-stat tone-${tone}`}>
      <div className="mini-value">{formatInt(value)}</div>
      <div className="mini-label">{label}</div>
    </div>
  )
}
