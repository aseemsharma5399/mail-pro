import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Ban, Pause, Play, RotateCcw, Search, Send, ShieldAlert, X } from 'lucide-react'
import { QUEUE_LABELS, type EngineState, type QueueCounts, type QueueFilter, type QueueListItem } from '@shared/queue'
import { StatusBadge } from '../../components/Card'
import { ConfirmDialog } from '../../components/Overlay'
import { Pagination } from '../../components/Pagination'
import { errorMessage, useToast } from '../../components/Toast'
import { useDebounced } from '../../hooks/useDebounced'
import { formatDateTime, formatInt } from '../../lib/format'
import { AccountAlerts } from '../../components/AccountAlerts'

const FILTERS: QueueFilter[] = ['all', 'pending', 'processing', 'accepted', 'failed', 'retryable', 'permanently_failed', 'cancelled', 'needs_review']
const PAGE = 100

/** Re-runs fn when the queue changes, at most every `ms`. */
export function useQueueLive(fn: () => void, ms = 800) {
  const last = useRef(0)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () =>
      window.api.queue.onChanged(() => {
        const wait = Math.max(0, last.current + ms - Date.now())
        if (pending.current) return
        pending.current = setTimeout(() => {
          pending.current = null
          last.current = Date.now()
          fn()
        }, wait)
      }),
    [fn, ms]
  )
}

export function SendingQueue() {
  const [filter, setFilter] = useState<QueueFilter>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<{ rows: QueueListItem[]; total: number } | null>(null)
  const [counts, setCounts] = useState<QueueCounts | null>(null)
  const [engine, setEngine] = useState<EngineState | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [confirmRetry, setConfirmRetry] = useState(false)
  const toast = useToast()
  const q = useDebounced(search)

  const load = useCallback(() => {
    window.api.queue.list({ status: filter, search: q, page, pageSize: PAGE }).then(setData)
    window.api.queue.counts().then(setCounts)
    window.api.engine.status().then(setEngine)
  }, [filter, q, page])

  useEffect(() => {
    load()
    const t = setInterval(() => window.api.engine.status().then(setEngine), 5000)
    return () => clearInterval(t)
  }, [load])
  useQueueLive(load)
  useEffect(() => {
    setPage(1)
    setSelected(new Set())
  }, [filter, q])

  const rows = data?.rows ?? []
  const chosen = rows.filter((r) => selected.has(r.id))
  const canRetry = chosen.filter((r) => ['failed', 'permanently_failed', 'retryable'].includes(r.status))
  const canCancel = chosen.filter((r) => ['pending', 'retryable'].includes(r.status))
  const reviewInSelection = canRetry.some((r) => r.needsReview)

  async function retry() {
    try {
      const r = await window.api.queue.retry(canRetry.map((x) => x.id))
      toast('success', `${formatInt(r.retried)} message${r.retried === 1 ? '' : 's'} queued again`, r.skipped ? `${r.skipped} skipped (cancelled campaign)` : undefined)
      setSelected(new Set())
      setConfirmRetry(false)
      load()
    } catch (e) {
      toast('danger', 'Retry failed', errorMessage(e))
    }
  }
  async function cancelSel() {
    try {
      const r = await window.api.queue.cancel(canCancel.map((x) => x.id))
      toast('success', `${formatInt(r.cancelled)} message${r.cancelled === 1 ? '' : 's'} cancelled`)
      setSelected(new Set())
      load()
    } catch (e) {
      toast('danger', 'Cancel failed', errorMessage(e))
    }
  }
  async function togglePause() {
    if (!engine) return
    await window.api.engine.setPaused(!engine.paused)
    toast('info', engine.paused ? 'Sending resumed' : 'All sending paused', engine.paused ? undefined : 'Messages already being sent will finish.')
    load()
  }

  const state = !engine ? '' : engine.paused ? 'paused' : engine.inFlight > 0 ? 'sending' : engine.running.length ? 'waiting' : 'idle'

  return (
    <div className="page">
      <AccountAlerts onChanged={load} />
      {engine && (
        <div className={`card engine-card state-${state}`}>
          <div className="engine-main">
            <div className="engine-dot" />
            <div>
              <h3>
                {state === 'paused' && 'All sending is paused'}
                {state === 'sending' && `Sending · ${engine.inFlight} in progress`}
                {state === 'waiting' && 'Campaigns running · waiting for the next message'}
                {state === 'idle' && 'Idle · nothing to send'}
              </h3>
              <p className="muted small">
                {formatInt(engine.sentLastHour)} accepted in the last hour · {engine.running.length} running campaign{engine.running.length === 1 ? '' : 's'}
              </p>
            </div>
            <span className="spacer" />
            <button className={`btn ${engine.paused ? 'btn-primary' : ''}`} onClick={togglePause}>
              {engine.paused ? <Play size={15} /> : <Pause size={15} />} {engine.paused ? 'Resume sending' : 'Pause all sending'}
            </button>
          </div>
          {engine.running.length > 0 && (
            <ul className="engine-campaigns">
              {engine.running.map((c) => (
                <li key={c.id}>
                  <Send size={13} /> <strong>{c.name}</strong> <span className="muted small">{c.note ?? 'Sending'}</span>
                </li>
              ))}
            </ul>
          )}
          {engine.accounts.length > 0 && (
            <div className="chip-row">
              {engine.accounts.map((a) => (
                <span key={a.id} className={`chip static acct-${a.state.split(' ')[0]}`} title={a.state}>
                  {a.name}: {a.state}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {engine && engine.recoveredOnStart > 0 && (
        <div className="notice tone-warning">
          <ShieldAlert size={15} /> {engine.recoveredOnStart} message{engine.recoveredOnStart === 1 ? ' was' : 's were'} being sent when the app last stopped. They may have been delivered, so they were not resent. Review them under “Needs review”.
        </div>
      )}

      <div className="tabs scroll">
        {FILTERS.map((f) => (
          <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
            {f === 'needs_review' && <AlertTriangle size={13} />} {QUEUE_LABELS[f]}
            {counts && <span className="tab-count">{formatInt(counts[f])}</span>}
          </button>
        ))}
      </div>

      <div className="toolbar">
        <div className="search">
          <Search size={15} />
          <input className="input" placeholder="Search recipient…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <span className="spacer" />
        {selected.size > 0 && (
          <div className="selection-bar inline">
            <strong>{selected.size} selected</strong>
            <button className="btn btn-sm" disabled={!canRetry.length} onClick={() => (reviewInSelection ? setConfirmRetry(true) : retry())}>
              <RotateCcw size={13} /> Retry {canRetry.length || ''}
            </button>
            <button className="btn btn-sm danger-text" disabled={!canCancel.length} onClick={cancelSel}>
              <Ban size={13} /> Cancel {canCancel.length || ''}
            </button>
            <button className="icon-btn" onClick={() => setSelected(new Set())} aria-label="Clear selection">
              <X size={14} />
            </button>
          </div>
        )}
      </div>

      <div className="card table-card">
        <table className="table queue-table">
          <thead>
            <tr>
              <th className="check">
                <input
                  type="checkbox"
                  aria-label="Select page"
                  checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                />
              </th>
              <th>Recipient</th>
              <th>Campaign</th>
              <th>Account</th>
              <th>Status</th>
              <th className="num">Attempts</th>
              <th>Last error</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={selected.has(r.id) ? 'selected' : ''}>
                <td className="check">
                  <input
                    type="checkbox"
                    checked={selected.has(r.id)}
                    aria-label={`Select ${r.email}`}
                    onChange={() =>
                      setSelected((s) => {
                        const n = new Set(s)
                        if (n.has(r.id)) n.delete(r.id)
                        else n.add(r.id)
                        return n
                      })
                    }
                  />
                </td>
                <td className="selectable">{r.email}</td>
                <td>{r.campaign}</td>
                <td className="small muted">{r.account ?? '—'}</td>
                <td>
                  <StatusBadge status={r.status} />
                  {r.needsReview && <span className="badge tone-warning">needs review</span>}
                </td>
                <td className="num">{r.attempts}</td>
                <td className="small error-cell" title={r.lastError ?? ''}>
                  {r.lastError ?? ''}
                  {r.status === 'retryable' && r.nextAttemptAt && <span className="muted"> · next try {formatDateTime(r.nextAttemptAt)}</span>}
                </td>
                <td className="small muted">{formatDateTime(r.updatedAt)}</td>
              </tr>
            ))}
            {data && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="table-empty-cell">
                  {filter === 'all' ? 'The queue is empty. Confirm a campaign to add messages.' : `No ${QUEUE_LABELS[filter].toLowerCase()} messages.`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {data && data.total > PAGE && <Pagination page={page} pageSize={PAGE} total={data.total} onPage={setPage} />}
      </div>

      {confirmRetry && (
        <ConfirmDialog
          title="Retry messages that may have been delivered?"
          confirmLabel="Yes, send again"
          message={
            <p>
              Some selected messages lost their connection after the server received them, so the recipient may already have the email. Retry only if you are sure it
              did not arrive; otherwise they will get it twice.
            </p>
          }
          onCancel={() => setConfirmRetry(false)}
          onConfirm={retry}
        />
      )}
    </div>
  )
}
