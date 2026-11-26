import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, Plus, Search, ShieldOff, Trash2, Upload, Users, UserMinus, X } from 'lucide-react'
import {
  displayName,
  SUBSCRIPTION_LABELS,
  type BulkAction,
  type Contact,
  type ContactGroup,
  type ContactPage,
  type ContactQuery,
  type ContactSelection,
  type ContactSort,
  type ContactStats
} from '@shared/contacts'
import { StatusBadge } from '../../components/Card'
import { ConfirmDialog } from '../../components/Overlay'
import { Pagination } from '../../components/Pagination'
import { errorMessage, useToast } from '../../components/Toast'
import { useDebounced } from '../../hooks/useDebounced'
import { formatDate, formatInt } from '../../lib/format'
import { ContactForm } from './ContactForm'
import { ImportWizard } from './ImportWizard'
import { SuppressionList } from './SuppressionList'

type Dialog =
  | { kind: 'add' }
  | { kind: 'edit'; contact: Contact }
  | { kind: 'import' }
  | { kind: 'confirm'; action: BulkAction; title: string; message: string; label: string; danger?: boolean }
  | null

const PAGE_SIZE = 50

export function Contacts({ initialGroupId }: { initialGroupId: number | null }) {
  const [tab, setTab] = useState<'contacts' | 'suppression'>('contacts')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<ContactQuery['status']>('')
  const [groupId, setGroupId] = useState<number | null>(initialGroupId)
  const [consent, setConsent] = useState<ContactQuery['consent']>('')
  const [sort, setSort] = useState<ContactSort>('created_desc')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<ContactPage | null>(null)
  const [stats, setStats] = useState<ContactStats | null>(null)
  const [groups, setGroups] = useState<ContactGroup[]>([])
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [allMatching, setAllMatching] = useState(false)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const debouncedSearch = useDebounced(search)

  const query = useMemo<ContactQuery>(
    () => ({ search: debouncedSearch, status, groupId, consent, sort, page, pageSize: PAGE_SIZE }),
    [debouncedSearch, status, groupId, consent, sort, page]
  )

  const load = useCallback(async () => {
    try {
      const [d, s, g] = await Promise.all([window.api.contacts.list(query), window.api.contacts.stats(), window.api.groups.list()])
      setData(d)
      setStats(s)
      setGroups(g)
    } catch (err) {
      toast('danger', 'Could not load contacts', errorMessage(err))
    }
  }, [query, toast])

  useEffect(() => {
    load()
  }, [load])

  // Changing filters starts again at page 1 and clears the selection.
  useEffect(() => {
    setPage(1)
    setSelected(new Set())
    setAllMatching(false)
  }, [debouncedSearch, status, groupId, consent, sort])

  const groupName = (id: number) => groups.find((g) => g.id === id)?.name ?? ''
  const filtersActive = !!(debouncedSearch || status || groupId || consent)
  const rows = data?.rows ?? []
  const pageAllSelected = rows.length > 0 && rows.every((r) => selected.has(r.id))
  const selectionCount = allMatching ? data?.total ?? 0 : selected.size
  const selection: ContactSelection = allMatching
    ? { query: { search: debouncedSearch, status, groupId, consent } }
    : { ids: [...selected] }

  function togglePage() {
    setAllMatching(false)
    setSelected((s) => {
      const next = new Set(s)
      if (pageAllSelected) rows.forEach((r) => next.delete(r.id))
      else rows.forEach((r) => next.add(r.id))
      return next
    })
  }

  async function runBulk(action: BulkAction) {
    setBusy(true)
    try {
      const r = await window.api.contacts.bulk(selection, action)
      const verb = {
        delete: 'deleted',
        addToGroup: 'added to the group',
        removeFromGroup: 'removed from the group',
        unsubscribe: 'unsubscribed'
      }[action.kind]
      toast('success', `${formatInt(r.affected)} contact${r.affected === 1 ? '' : 's'} ${verb}`)
      setSelected(new Set())
      setAllMatching(false)
      setDialog(null)
      load()
    } catch (err) {
      toast('danger', 'Action failed', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function exportCsv() {
    try {
      const r = await window.api.contacts.export({ search: debouncedSearch, status, groupId, consent, sort })
      if (r) toast('success', `Exported ${formatInt(r.rows)} contacts`, r.path)
    } catch (err) {
      toast('danger', 'Export failed', errorMessage(err))
    }
  }

  const n = selectionCount
  const plural = `${formatInt(n)} contact${n === 1 ? '' : 's'}`

  return (
    <div className="page">
      <div className="tabs">
        <button className={tab === 'contacts' ? 'active' : ''} onClick={() => setTab('contacts')}>
          <Users size={15} /> Contacts {stats && <span className="tab-count">{formatInt(stats.total)}</span>}
        </button>
        <button className={tab === 'suppression' ? 'active' : ''} onClick={() => setTab('suppression')}>
          <ShieldOff size={15} /> Suppression list {stats && stats.suppressed > 0 && <span className="tab-count">{formatInt(stats.suppressed)}</span>}
        </button>
      </div>

      {tab === 'suppression' ? (
        <SuppressionList onChanged={load} />
      ) : (
        <>
          {stats && stats.total > 0 && (
            <div className="stat-pills">
              <Pill label="All" value={stats.total} active={!status} onClick={() => setStatus('')} />
              <Pill label="Can be emailed" value={stats.sendable} tone="success" active={status === 'sendable'} onClick={() => setStatus('sendable')} />
              <Pill label="Pending" value={stats.pending} tone="accent" active={status === 'pending'} onClick={() => setStatus('pending')} />
              <Pill label="Unsubscribed" value={stats.unsubscribed} active={status === 'unsubscribed'} onClick={() => setStatus('unsubscribed')} />
              <Pill label="Bounced" value={stats.bounced} tone="warning" active={status === 'bounced'} onClick={() => setStatus('bounced')} />
              <Pill label="No consent recorded" value={stats.withoutConsent} tone="danger" active={consent === 'without'} onClick={() => setConsent(consent === 'without' ? '' : 'without')} />
            </div>
          )}

          <div className="toolbar">
            <div className="search">
              <Search size={15} />
              <input className="input" placeholder="Search name, email, company, phone, country…" value={search} onChange={(e) => setSearch(e.target.value)} />
              {search && (
                <button className="clear" onClick={() => setSearch('')} aria-label="Clear search">
                  <X size={14} />
                </button>
              )}
            </div>
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value as ContactQuery['status'])} aria-label="Status">
              <option value="">Any status</option>
              <option value="sendable">Can be emailed</option>
              {Object.entries(SUBSCRIPTION_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
              <option value="suppressed">On suppression list</option>
            </select>
            <select className="input" value={groupId ?? ''} onChange={(e) => setGroupId(e.target.value ? Number(e.target.value) : null)} aria-label="Group">
              <option value="">All groups</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <select className="input" value={sort} onChange={(e) => setSort(e.target.value as ContactSort)} aria-label="Sort">
              <option value="created_desc">Newest first</option>
              <option value="created_asc">Oldest first</option>
              <option value="name">Name</option>
              <option value="email">Email</option>
              <option value="company">Company</option>
            </select>
            <span className="spacer" />
            <button className="btn" onClick={exportCsv} disabled={!data || data.total === 0} title="Export the contacts shown (all pages) to CSV">
              <Download size={15} /> Export
            </button>
            <button className="btn" onClick={() => setDialog({ kind: 'import' })}>
              <Upload size={15} /> Import
            </button>
            <button className="btn btn-primary" onClick={() => setDialog({ kind: 'add' })}>
              <Plus size={15} /> Add contact
            </button>
          </div>

          {n > 0 && (
            <div className="selection-bar">
              <strong>{plural} selected</strong>
              {!allMatching && pageAllSelected && data && data.total > rows.length && (
                <button className="link" onClick={() => setAllMatching(true)}>
                  Select all {formatInt(data.total)} matching
                </button>
              )}
              <span className="spacer" />
              <select
                className="input input-sm"
                value=""
                onChange={(e) => {
                  const g = Number(e.target.value)
                  if (g) runBulk({ kind: 'addToGroup', groupId: g })
                }}
                disabled={busy || groups.length === 0}
                aria-label="Add selected to group"
              >
                <option value="">Add to group…</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              {groupId && (
                <button className="btn btn-sm" disabled={busy} onClick={() => runBulk({ kind: 'removeFromGroup', groupId })}>
                  Remove from {groupName(groupId)}
                </button>
              )}
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  setDialog({
                    kind: 'confirm',
                    action: { kind: 'unsubscribe' },
                    title: `Unsubscribe ${plural}?`,
                    message: 'They will be added to the suppression list and excluded from all marketing campaigns.',
                    label: 'Unsubscribe'
                  })
                }
              >
                <UserMinus size={14} /> Unsubscribe
              </button>
              <button
                className="btn btn-sm danger-text"
                disabled={busy}
                onClick={() =>
                  setDialog({
                    kind: 'confirm',
                    action: { kind: 'delete' },
                    title: `Delete ${plural}?`,
                    message: 'This permanently removes them. Addresses on the suppression list stay there.',
                    label: 'Delete',
                    danger: true
                  })
                }
              >
                <Trash2 size={14} /> Delete
              </button>
              <button className="icon-btn" onClick={() => { setSelected(new Set()); setAllMatching(false) }} aria-label="Clear selection">
                <X size={14} />
              </button>
            </div>
          )}

          {data && data.total === 0 && !filtersActive ? (
            <div className="card empty-contacts">
              <Users size={34} />
              <h2>No contacts yet</h2>
              <p className="muted">
                Import a CSV or Excel file, or add people one by one. Only add people who agreed to hear from you; consent details are
                stored with every contact.
              </p>
              <div className="btn-row">
                <button className="btn btn-primary" onClick={() => setDialog({ kind: 'import' })}>
                  <Upload size={15} /> Import contacts
                </button>
                <button className="btn" onClick={() => setDialog({ kind: 'add' })}>
                  <Plus size={15} /> Add a contact
                </button>
              </div>
            </div>
          ) : (
            <div className="card table-card">
              <table className="table contacts-table">
                <thead>
                  <tr>
                    <th className="check">
                      <input type="checkbox" checked={pageAllSelected} onChange={togglePage} aria-label="Select page" />
                    </th>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Company</th>
                    <th>Status</th>
                    <th>Groups</th>
                    <th>Consent</th>
                    <th>Added</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id} className={selected.has(c.id) || allMatching ? 'selected' : ''} onClick={() => setDialog({ kind: 'edit', contact: c })}>
                      <td className="check" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={allMatching || selected.has(c.id)}
                          onChange={() => {
                            setAllMatching(false)
                            setSelected((s) => {
                              const next = new Set(s)
                              if (next.has(c.id)) next.delete(c.id)
                              else next.add(c.id)
                              return next
                            })
                          }}
                          aria-label={`Select ${c.email}`}
                        />
                      </td>
                      <td>
                        <strong>{displayName(c) === c.email ? '—' : displayName(c)}</strong>
                      </td>
                      <td className="selectable">{c.email}</td>
                      <td>{c.company ?? <span className="muted">—</span>}</td>
                      <td>
                        <StatusBadge status={c.subscriptionStatus} />
                        {c.suppressed && c.subscriptionStatus === 'subscribed' && <span className="badge tone-danger">suppressed</span>}
                      </td>
                      <td>
                        <div className="chip-row compact">
                          {c.groupIds.slice(0, 2).map((g) => (
                            <span key={g} className="chip static">
                              {groupName(g)}
                            </span>
                          ))}
                          {c.groupIds.length > 2 && <span className="muted small">+{c.groupIds.length - 2}</span>}
                        </div>
                      </td>
                      <td className="small" title={c.consentSource ?? ''}>
                        {c.consentSource ? (
                          <span className="consent">
                            {c.consentSource}
                            {c.consentDate && <span className="muted"> · {formatDate(c.consentDate)}</span>}
                          </span>
                        ) : (
                          <span className="fail">Not recorded</span>
                        )}
                      </td>
                      <td className="small muted">{formatDate(c.createdAt)}</td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={8} className="table-empty-cell">
                        No contacts match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
            </div>
          )}
        </>
      )}

      {(dialog?.kind === 'add' || dialog?.kind === 'edit') && (
        <ContactForm
          contact={dialog.kind === 'edit' ? dialog.contact : undefined}
          groups={groups}
          defaultGroupId={groupId}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null)
            load()
          }}
        />
      )}
      {dialog?.kind === 'import' && (
        <ImportWizard groups={groups} defaultGroupId={groupId} onClose={() => { setDialog(null); load() }} onFinished={load} />
      )}
      {dialog?.kind === 'confirm' && (
        <ConfirmDialog
          title={dialog.title}
          message={<p>{dialog.message}</p>}
          confirmLabel={dialog.label}
          danger={dialog.danger}
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => runBulk(dialog.action)}
        />
      )}
    </div>
  )
}

function Pill({ label, value, tone = 'neutral', active, onClick }: { label: string; value: number; tone?: string; active?: boolean; onClick: () => void }) {
  return (
    <button className={`stat-pill${active ? ' active' : ''}`} onClick={onClick}>
      <span className={`dot-tone tone-${tone}`} />
      {label} <strong>{formatInt(value)}</strong>
    </button>
  )
}
