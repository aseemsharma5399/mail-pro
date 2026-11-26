import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, Plus, Trash2 } from 'lucide-react'
import {
  SUBSCRIPTION_LABELS,
  validateContactInput,
  type Contact,
  type ContactFieldErrors,
  type ContactGroup,
  type ContactInput,
  type CustomFieldDef,
  type SubscriptionStatus
} from '@shared/contacts'
import { isValidEmail } from '@shared/smtp'
import { ConfirmDialog, Modal } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { formatDateTime, localIsoDate } from '../../lib/format'


function fromContact(c?: Contact, defaultGroupId?: number | null): ContactInput {
  return {
    email: c?.email ?? '',
    firstName: c?.firstName ?? '',
    lastName: c?.lastName ?? '',
    company: c?.company ?? '',
    phone: c?.phone ?? '',
    country: c?.country ?? '',
    customFields: { ...(c?.customFields ?? {}) },
    subscriptionStatus: c?.subscriptionStatus ?? 'subscribed',
    consentSource: c?.consentSource ?? '',
    consentDate: c?.consentDate ?? (c ? '' : localIsoDate()),
    groupIds: c?.groupIds ?? (defaultGroupId ? [defaultGroupId] : [])
  }
}

const OPTED_OUT: SubscriptionStatus[] = ['unsubscribed', 'bounced', 'complained']

export function ContactForm({
  contact,
  groups,
  defaultGroupId,
  onClose,
  onSaved
}: {
  contact?: Contact
  groups: ContactGroup[]
  defaultGroupId?: number | null
  onClose: () => void
  onSaved: () => void
}) {
  const isEdit = !!contact
  const [form, setForm] = useState<ContactInput>(() => fromContact(contact, defaultGroupId))
  const [errors, setErrors] = useState<ContactFieldErrors>({})
  const [defs, setDefs] = useState<CustomFieldDef[]>([])
  const [newField, setNewField] = useState('')
  const [saving, setSaving] = useState(false)
  const [resubscribeOk, setResubscribeOk] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const toast = useToast()

  useEffect(() => {
    window.api.fields.list().then(setDefs)
  }, [])

  const wasOptedOut = !!contact && (OPTED_OUT.includes(contact.subscriptionStatus) || !!contact.suppressed)
  const resubscribing = wasOptedOut && (form.subscriptionStatus === 'subscribed' || form.subscriptionStatus === 'pending')

  const set = <K extends keyof ContactInput>(k: K, v: ContactInput[K]) => {
    setForm((f) => ({ ...f, [k]: v }))
    setErrors((e) => ({ ...e, [k]: undefined }))
  }

  async function addField() {
    if (!newField.trim()) return
    try {
      const d = await window.api.fields.create(newField)
      setDefs((all) => (all.some((x) => x.key === d.key) ? all : [...all, d]))
      setNewField('')
    } catch (err) {
      toast('danger', 'Could not add field', errorMessage(err))
    }
  }

  async function save() {
    const e = validateContactInput(form, isValidEmail)
    setErrors(e)
    if (Object.keys(e).length) return
    if (resubscribing && !resubscribeOk) return
    setSaving(true)
    try {
      const r = isEdit ? await window.api.contacts.update(contact!.id, form) : await window.api.contacts.create(form)
      if (!r.ok) {
        setErrors(r.errors as ContactFieldErrors)
        return
      }
      toast('success', isEdit ? 'Contact updated' : 'Contact added', r.value.email)
      onSaved()
    } catch (err) {
      toast('danger', 'Could not save the contact', errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    setSaving(true)
    try {
      await window.api.contacts.bulk({ ids: [contact!.id] }, { kind: 'delete' })
      toast('success', 'Contact deleted', contact!.email)
      onSaved()
    } catch (err) {
      toast('danger', 'Could not delete', errorMessage(err))
      setSaving(false)
    }
  }

  // Custom fields: known definitions plus any keys this contact already has.
  const fieldKeys = [...new Set([...defs.map((d) => d.key), ...Object.keys(form.customFields)])]
  const labelFor = (k: string) => defs.find((d) => d.key === k)?.label ?? k

  return (
    <>
      <Modal
        title={isEdit ? 'Edit contact' : 'Add contact'}
        subtitle={isEdit ? `Added ${formatDateTime(contact!.createdAt)}` : undefined}
        onClose={onClose}
        width={760}
        dismissible={!saving}
        footer={
          <>
            {isEdit && (
              <button className="btn btn-ghost danger-text" onClick={() => setConfirmDelete(true)} disabled={saving}>
                <Trash2 size={15} /> Delete
              </button>
            )}
            <span className="spacer" />
            <button className="btn" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={save} disabled={saving || (resubscribing && !resubscribeOk)}>
              {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Add contact'}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <F label="Email" error={errors.email} wide>
            <input className="input" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="name@example.com" />
          </F>
          <F label="First name" error={errors.firstName}>
            <input className="input" value={form.firstName} onChange={(e) => set('firstName', e.target.value)} />
          </F>
          <F label="Last name" error={errors.lastName}>
            <input className="input" value={form.lastName} onChange={(e) => set('lastName', e.target.value)} />
          </F>
          <F label="Company" error={errors.company}>
            <input className="input" value={form.company} onChange={(e) => set('company', e.target.value)} />
          </F>
          <F label="Phone" error={errors.phone}>
            <input className="input" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          </F>
          <F label="Country" error={errors.country}>
            <input className="input" value={form.country} onChange={(e) => set('country', e.target.value)} />
          </F>
          <F label="Subscription status" error={errors.subscriptionStatus}>
            <select className="input" value={form.subscriptionStatus} onChange={(e) => set('subscriptionStatus', e.target.value as SubscriptionStatus)}>
              {(Object.keys(SUBSCRIPTION_LABELS) as SubscriptionStatus[]).map((s) => (
                <option key={s} value={s}>
                  {SUBSCRIPTION_LABELS[s]}
                </option>
              ))}
            </select>
          </F>
          {resubscribing && (
            <label className="inline-warning wide check-row">
              <input type="checkbox" checked={resubscribeOk} onChange={(e) => setResubscribeOk(e.target.checked)} />
              <span>
                <AlertTriangle size={14} /> This person previously {contact!.suppressed ?? contact!.subscriptionStatus}. Only re-subscribe them if they have given
                fresh permission. This also removes them from the suppression list.
              </span>
            </label>
          )}
          <F label="Consent source" error={errors.consentSource} hint="Where this person agreed to receive email">
            <input className="input" value={form.consentSource} onChange={(e) => set('consentSource', e.target.value)} placeholder="e.g. Website signup form" />
          </F>
          <F label="Consent date" error={errors.consentDate}>
            <input className="input" type="date" value={form.consentDate} onChange={(e) => set('consentDate', e.target.value)} />
          </F>
        </div>

        <h3 className="section-title">Groups</h3>
        {groups.length === 0 ? (
          <p className="muted small">No groups yet. Create groups on the Contact Groups page.</p>
        ) : (
          <div className="chip-row">
            {groups.map((g) => {
              const on = form.groupIds.includes(g.id)
              return (
                <button
                  key={g.id}
                  type="button"
                  className={`chip${on ? ' on' : ''}`}
                  onClick={() => set('groupIds', on ? form.groupIds.filter((x) => x !== g.id) : [...form.groupIds, g.id])}
                >
                  {g.name}
                </button>
              )
            })}
          </div>
        )}

        <h3 className="section-title">Custom fields</h3>
        <div className="form-grid">
          {fieldKeys.map((k) => (
            <F key={k} label={labelFor(k)}>
              <input
                className="input"
                value={form.customFields[k] ?? ''}
                onChange={(e) => set('customFields', { ...form.customFields, [k]: e.target.value })}
              />
            </F>
          ))}
          <div className="field wide">
            <span>New field</span>
            <div className="input-with-btn">
              <input
                className="input"
                value={newField}
                placeholder="e.g. Membership level"
                onChange={(e) => setNewField(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addField()}
              />
              <button type="button" className="btn btn-sm" onClick={addField} disabled={!newField.trim()}>
                <Plus size={14} /> Add field
              </button>
            </div>
          </div>
        </div>
      </Modal>
      {confirmDelete && (
        <ConfirmDialog
          title="Delete contact?"
          danger
          busy={saving}
          confirmLabel="Delete contact"
          message={
            <p>
              <strong>{contact!.email}</strong> will be removed. If they unsubscribed, their address stays on the suppression list so
              they are never emailed again.
            </p>
          }
          onCancel={() => setConfirmDelete(false)}
          onConfirm={remove}
        />
      )}
    </>
  )
}

function F({ label, error, hint, wide, children }: { label: string; error?: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`field${wide ? ' wide' : ''}${error ? ' has-error' : ''}`}>
      <span>{label}</span>
      {children}
      {error ? <em className="field-error">{error}</em> : hint ? <em className="field-hint">{hint}</em> : null}
    </label>
  )
}
