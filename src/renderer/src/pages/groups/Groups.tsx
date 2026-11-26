import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, Pencil, Plus, Trash2, UsersRound } from 'lucide-react'
import type { ContactGroup } from '@shared/contacts'
import { Modal } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { formatDate, formatInt } from '../../lib/format'

type Dialog = { kind: 'create' } | { kind: 'edit'; group: ContactGroup } | { kind: 'delete'; group: ContactGroup } | null

export function Groups({ onOpenGroup }: { onOpenGroup: (id: number) => void }) {
  const [groups, setGroups] = useState<ContactGroup[] | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const toast = useToast()

  const load = useCallback(() => {
    window.api.groups.list().then(setGroups, (e) => toast('danger', 'Could not load groups', errorMessage(e)))
  }, [toast])
  useEffect(() => {
    load()
  }, [load])

  if (!groups) return <div className="loading">Loading groups…</div>

  return (
    <div className="page">
      <div className="page-actions">
        <p className="muted small no-margin">
          Groups decide who receives a campaign. Only subscribed contacts who are not on the suppression list can be emailed.
        </p>
        {groups.length > 0 && (
          <button className="btn btn-primary" onClick={() => setDialog({ kind: 'create' })}>
            <Plus size={15} /> New group
          </button>
        )}
      </div>

      {groups.length === 0 ? (
        <div className="card empty-contacts">
          <UsersRound size={34} />
          <h2>No groups yet</h2>
          <p className="muted">Create a group such as “Newsletter” or “Customers”. You can also create one while importing contacts.</p>
          <button className="btn btn-primary" onClick={() => setDialog({ kind: 'create' })}>
            <Plus size={15} /> Create a group
          </button>
        </div>
      ) : (
        <div className="group-grid">
          {groups.map((g) => (
            <div key={g.id} className="card group-card">
              <div className="group-head">
                <div className="group-icon">
                  <UsersRound size={18} />
                </div>
                <div className="group-title">
                  <h3>{g.name}</h3>
                  <p className="muted small">{g.description || `Created ${formatDate(g.createdAt)}`}</p>
                </div>
                <div className="btn-row tight">
                  <button className="icon-btn" onClick={() => setDialog({ kind: 'edit', group: g })} aria-label={`Rename ${g.name}`} title="Rename">
                    <Pencil size={14} />
                  </button>
                  <button className="icon-btn danger" onClick={() => setDialog({ kind: 'delete', group: g })} aria-label={`Delete ${g.name}`} title="Delete">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div className="group-numbers">
                <div>
                  <div className="mini-value">{formatInt(g.members)}</div>
                  <div className="muted small">members</div>
                </div>
                <div>
                  <div className="mini-value ok">{formatInt(g.sendable)}</div>
                  <div className="muted small">can be emailed</div>
                </div>
                <div>
                  <div className="mini-value muted">{formatInt(g.members - g.sendable)}</div>
                  <div className="muted small">excluded</div>
                </div>
              </div>
              <button className="btn btn-sm view-btn" onClick={() => onOpenGroup(g.id)}>
                View contacts <ArrowRight size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {(dialog?.kind === 'create' || dialog?.kind === 'edit') && (
        <GroupForm
          group={dialog.kind === 'edit' ? dialog.group : undefined}
          onClose={() => setDialog(null)}
          onSaved={(g) => {
            toast('success', dialog.kind === 'edit' ? 'Group updated' : 'Group created', g.name)
            setDialog(null)
            load()
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteGroup
          group={dialog.group}
          onClose={() => setDialog(null)}
          onDeleted={(n) => {
            toast('success', `Group “${dialog.group.name}” deleted`, n ? `${formatInt(n)} contacts deleted` : 'Its contacts were kept')
            setDialog(null)
            load()
          }}
        />
      )}
    </div>
  )
}

function GroupForm({ group, onClose, onSaved }: { group?: ContactGroup; onClose: () => void; onSaved: (g: ContactGroup) => void }) {
  const [name, setName] = useState(group?.name ?? '')
  const [description, setDescription] = useState(group?.description ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true)
    try {
      const r = group ? await window.api.groups.update(group.id, name, description) : await window.api.groups.create(name, description)
      if (r.ok) onSaved(r.value)
      else setError(Object.values(r.errors)[0])
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={group ? 'Rename group' : 'New group'}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={saving || !name.trim()}>
            {saving ? 'Saving…' : group ? 'Save' : 'Create group'}
          </button>
        </>
      }
    >
      <label className={`field${error ? ' has-error' : ''}`}>
        <span>Name</span>
        <input className="input" value={name} onChange={(e) => { setName(e.target.value); setError(null) }} onKeyDown={(e) => e.key === 'Enter' && save()} />
        {error && <em className="field-error">{error}</em>}
      </label>
      <label className="field" style={{ marginTop: 12 }}>
        <span>Description (optional)</span>
        <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
    </Modal>
  )
}

function DeleteGroup({ group, onClose, onDeleted }: { group: ContactGroup; onClose: () => void; onDeleted: (n: number) => void }) {
  const [alsoContacts, setAlsoContacts] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run() {
    setBusy(true)
    try {
      const r = await window.api.groups.delete(group.id, alsoContacts)
      onDeleted(r.deletedContacts)
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Delete “${group.name}”?`}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-danger" onClick={run} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete group'}
          </button>
        </>
      }
    >
      <p className="muted">The group is removed. Its {formatInt(group.members)} contacts stay in Mail Studio Pro unless you choose otherwise.</p>
      <label className="check-row">
        <input type="checkbox" checked={alsoContacts} onChange={(e) => setAlsoContacts(e.target.checked)} />
        <span>Also delete contacts that are not in any other group</span>
      </label>
      {error && <div className="notice tone-danger">{error}</div>}
    </Modal>
  )
}
