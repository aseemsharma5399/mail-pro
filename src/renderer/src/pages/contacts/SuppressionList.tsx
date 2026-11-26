import { useCallback, useEffect, useState } from 'react'
import { Plus, Search, Trash2 } from 'lucide-react'
import type { SuppressionEntry, SuppressionReason } from '@shared/contacts'
import { StatusBadge } from '../../components/Card'
import { ConfirmDialog } from '../../components/Overlay'
import { Pagination } from '../../components/Pagination'
import { errorMessage, useToast } from '../../components/Toast'
import { useDebounced } from '../../hooks/useDebounced'
import { formatDate, formatInt } from '../../lib/format'

const PAGE_SIZE = 100

export function SuppressionList({ onChanged }: { onChanged: () => void }) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<{ rows: SuppressionEntry[]; total: number } | null>(null)
  const [text, setText] = useState('')
  const [reason, setReason] = useState<SuppressionReason>('manual')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const q = useDebounced(search)

  const load = useCallback(() => window.api.suppression.list(q, page).then(setData), [q, page])
  useEffect(() => {
    load()
  }, [load])
  useEffect(() => setPage(1), [q])

  const pasted = text
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)

  async function add() {
    if (pasted.length === 0) return
    setBusy(true)
    try {
      const r = await window.api.suppression.add(pasted, reason, 'Manual entry')
      const parts = [`${formatInt(r.added)} added`]
      if (r.alreadyPresent) parts.push(`${formatInt(r.alreadyPresent)} already listed`)
      if (r.invalid.length) parts.push(`${formatInt(r.invalid.length)} invalid`)
      toast(r.invalid.length ? 'info' : 'success', 'Suppression list updated', parts.join(' · ') + (r.invalid.length ? `: ${r.invalid.slice(0, 3).join(', ')}` : ''))
      setText(r.invalid.join('\n'))
      load()
      onChanged()
    } catch (err) {
      toast('danger', 'Could not update the list', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    try {
      const r = await window.api.suppression.remove([...selected])
      toast('success', `${formatInt(r.removed)} removed from the suppression list`)
      setSelected(new Set())
      setConfirm(false)
      load()
      onChanged()
    } catch (err) {
      toast('danger', 'Could not remove', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="grid-3-1">
        <div className="card table-card">
          <div className="toolbar inner">
            <div className="search">
              <Search size={15} />
              <input className="input" placeholder="Search addresses…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <span className="spacer" />
            {selected.size > 0 && (
              <button className="btn btn-sm danger-text" onClick={() => setConfirm(true)}>
                <Trash2 size={14} /> Remove {formatInt(selected.size)}
              </button>
            )}
          </div>
          <table className="table">
            <thead>
              <tr>
                <th className="check" />
                <th>Email</th>
                <th>Reason</th>
                <th>Source</th>
                <th>Added</th>
              </tr>
            </thead>
            <tbody>
              {data?.rows.map((s) => (
                <tr key={s.id}>
                  <td className="check">
                    <input
                      type="checkbox"
                      checked={selected.has(s.id)}
                      onChange={() =>
                        setSelected((sel) => {
                          const n = new Set(sel)
                          if (n.has(s.id)) n.delete(s.id)
                          else n.add(s.id)
                          return n
                        })
                      }
                      aria-label={`Select ${s.email}`}
                    />
                  </td>
                  <td className="selectable">
                    {s.email} {!s.hasContact && <span className="muted small">(no contact)</span>}
                  </td>
                  <td>
                    <StatusBadge status={s.reason} />
                  </td>
                  <td className="small muted">{s.source ?? '—'}</td>
                  <td className="small muted">{formatDate(s.createdAt)}</td>
                </tr>
              ))}
              {data && data.rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="table-empty-cell">
                    {q ? 'No matching addresses.' : 'The suppression list is empty.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {data && data.total > PAGE_SIZE && <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onPage={setPage} />}
        </div>

        <div className="card">
          <h3>Block addresses</h3>
          <p className="muted small">
            Addresses on this list are never sent marketing email, even if they are imported again later. Unsubscribes and bounces are
            added automatically.
          </p>
          <label className="field">
            <span>Email addresses (one per line, or separated by commas)</span>
            <textarea className="input" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={'someone@example.com\nother@example.com'} />
          </label>
          <label className="field">
            <span>Reason</span>
            <select className="input" value={reason} onChange={(e) => setReason(e.target.value as SuppressionReason)}>
              <option value="manual">Do not contact (manual)</option>
              <option value="unsubscribed">Unsubscribed</option>
              <option value="bounced">Bounced</option>
              <option value="complained">Spam complaint</option>
            </select>
          </label>
          <div className="btn-row">
            <button className="btn btn-primary" onClick={add} disabled={busy || pasted.length === 0}>
              <Plus size={15} /> Add {pasted.length > 0 ? formatInt(pasted.length) : ''} to list
            </button>
          </div>
        </div>
      </div>

      {confirm && (
        <ConfirmDialog
          title={`Remove ${formatInt(selected.size)} address${selected.size === 1 ? '' : 'es'}?`}
          confirmLabel="Remove from list"
          busy={busy}
          message={
            <p>
              Removing an address does not re-subscribe the contact; they stay unsubscribed. Only re-subscribe someone from their contact
              record, and only with fresh permission.
            </p>
          }
          onCancel={() => setConfirm(false)}
          onConfirm={remove}
        />
      )}
    </>
  )
}
