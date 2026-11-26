import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, Loader2, Pencil, Plus, Trash2, XCircle } from 'lucide-react'
import { SEED_PRESETS, emptySeedInput, type SeedMailbox, type SeedMailboxInput, type SeedProvider, type SeedTestResult } from '@shared/inbox'
import { ConfirmDialog, Drawer } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { relativeTime } from '../../lib/format'

const PROVIDERS = Object.keys(SEED_PRESETS) as SeedProvider[]

/** Manage the test (seed) mailboxes used to measure inbox placement. */
export function SeedMailboxesDrawer({ onClose, onChanged }: { onClose: () => void; onChanged?: () => void }) {
  const [seeds, setSeeds] = useState<SeedMailbox[] | null>(null)
  const [editing, setEditing] = useState<{ id: number | null; input: SeedMailboxInput } | null>(null)
  const [deleting, setDeleting] = useState<SeedMailbox | null>(null)
  const toast = useToast()

  const load = () => window.api.seeds.list().then(setSeeds)
  useEffect(() => {
    load()
  }, [])
  const changed = () => {
    load()
    onChanged?.()
  }

  if (editing) {
    return (
      <SeedForm
        id={editing.id}
        initial={editing.input}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          changed()
        }}
      />
    )
  }

  return (
    <Drawer
      title="Test mailboxes"
      onClose={onClose}
      actions={
        <button className="btn btn-primary" onClick={() => setEditing({ id: null, input: emptySeedInput('gmail') })}>
          <Plus size={15} /> Add test mailbox
        </button>
      }
    >
      <p className="muted small">
        Every campaign is also sent to these mailboxes, from each account that sends it. The app then checks over IMAP whether
        it landed in the inbox or in spam. Use addresses you own and use only for testing, ideally one at each big provider
        (Gmail, Outlook, Yahoo). Test emails count toward each account&apos;s sending limits.
      </p>
      {seeds === null ? (
        <div className="loading">Loading…</div>
      ) : seeds.length === 0 ? (
        <div className="table-empty">
          <span>No test mailboxes yet. Add at least one to measure inbox placement.</span>
        </div>
      ) : (
        <ul className="seed-list">
          {seeds.map((s) => (
            <li key={s.id} className={s.enabled ? '' : 'disabled'}>
              <div className="seed-main">
                <strong>{s.name}</strong>
                <span className="muted small">
                  {SEED_PRESETS[s.provider].label} · {s.email}
                </span>
                <span className="small">
                  {s.lastCheckAt == null ? (
                    <span className="muted">Not checked yet</span>
                  ) : s.lastCheckOk ? (
                    <span className="ok-text">
                      <CheckCircle2 size={12} /> Checked {relativeTime(s.lastCheckAt)}
                    </span>
                  ) : (
                    <span className="danger-text" title={s.lastError ?? ''}>
                      <XCircle size={12} /> {s.lastError}
                    </span>
                  )}
                </span>
              </div>
              <label className="seed-toggle" title={s.enabled ? 'Used for new campaigns' : 'Not used'}>
                <input
                  type="checkbox"
                  className="switch"
                  checked={s.enabled}
                  onChange={async (e) => {
                    await window.api.seeds.update(s.id, { ...toInput(s), enabled: e.target.checked })
                    changed()
                  }}
                />
              </label>
              <button className="icon-btn" title="Edit" onClick={() => setEditing({ id: s.id, input: toInput(s) })}>
                <Pencil size={15} />
              </button>
              <button className="icon-btn" title="Remove" onClick={() => setDeleting(s)}>
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          title="Remove test mailbox?"
          message={`${deleting.email} will no longer be used for inbox tests. Past results stay in the reports.`}
          confirmLabel="Remove"
          danger
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await window.api.seeds.delete(deleting.id)
              setDeleting(null)
              changed()
            } catch (err) {
              toast('danger', 'Could not remove', errorMessage(err))
            }
          }}
        />
      )}
    </Drawer>
  )
}

function toInput(s: SeedMailbox): SeedMailboxInput {
  return { name: s.name, provider: s.provider, email: s.email, imapHost: s.imapHost, imapPort: s.imapPort, imapSecurity: s.imapSecurity, username: s.username, password: '', allowSelfSigned: s.allowSelfSigned, enabled: s.enabled }
}

function SeedForm({ id, initial, onClose, onSaved }: { id: number | null; initial: SeedMailboxInput; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<SeedMailboxInput>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [test, setTest] = useState<SeedTestResult | null>(null)
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const toast = useToast()
  const set = <K extends keyof SeedMailboxInput>(k: K, v: SeedMailboxInput[K]) => setForm((f) => ({ ...f, [k]: v }))
  const preset = SEED_PRESETS[form.provider]

  function chooseProvider(p: SeedProvider) {
    const pr = SEED_PRESETS[p]
    setForm((f) => ({ ...f, provider: p, imapHost: pr.host || f.imapHost, imapPort: pr.port, imapSecurity: pr.security }))
  }

  async function runTest() {
    setBusy('test')
    setTest(null)
    try {
      setTest(await window.api.seeds.test(form, id ?? undefined))
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err), durationMs: 0 })
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    setBusy('save')
    try {
      const input = { ...form, username: form.username || form.email }
      const r = id ? await window.api.seeds.update(id, input) : await window.api.seeds.create(input)
      if (!r.ok) {
        setErrors(r.errors)
        return
      }
      toast('success', id ? 'Test mailbox saved' : 'Test mailbox added', r.value.email)
      onSaved()
    } catch (err) {
      toast('danger', 'Could not save', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Drawer
      title={id ? 'Edit test mailbox' : 'Add test mailbox'}
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            Back
          </button>
          <button className="btn" onClick={runTest} disabled={busy !== null}>
            {busy === 'test' ? <Loader2 size={15} className="spin" /> : null} Test connection
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="provider-picker seed-providers">
        {PROVIDERS.map((p) => (
          <button key={p} type="button" className={`provider-tile${form.provider === p ? ' active' : ''}`} onClick={() => chooseProvider(p)}>
            <span>{SEED_PRESETS[p].label}</span>
          </button>
        ))}
      </div>
      <ul className="seed-notes">
        {preset.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <div className="form-grid">
        <Field label="Email address" error={errors.email} wide>
          <input className="input" type="email" value={form.email} placeholder="inbox-test@gmail.com" onChange={(e) => set('email', e.target.value)} />
        </Field>
        <Field label="Name (optional)">
          <input className="input" value={form.name} placeholder="Gmail test" onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="IMAP username" error={errors.username} hint="Usually the full address">
          <input className="input" value={form.username} placeholder={form.email || 'Full address'} onChange={(e) => set('username', e.target.value)} />
        </Field>
        <Field label={id ? 'Password (leave empty to keep)' : 'Password or app password'} error={errors.password} wide>
          <input className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} />
        </Field>
        <Field label="IMAP server" error={errors.imapHost}>
          <input className="input" value={form.imapHost} onChange={(e) => set('imapHost', e.target.value)} />
        </Field>
        <Field label="Port" error={errors.imapPort}>
          <input className="input" type="number" value={form.imapPort} onChange={(e) => set('imapPort', Number(e.target.value))} />
        </Field>
        <Field label="Security">
          <select className="input" value={form.imapSecurity} onChange={(e) => set('imapSecurity', e.target.value as SeedMailboxInput['imapSecurity'])}>
            <option value="ssl">SSL/TLS (port 993)</option>
            <option value="starttls">STARTTLS (port 143)</option>
            <option value="none">None (local test servers only)</option>
          </select>
        </Field>
        {form.provider === 'custom' && (
          <label className="check-row wide">
            <input type="checkbox" checked={form.allowSelfSigned} onChange={(e) => set('allowSelfSigned', e.target.checked)} />
            <span>Allow self-signed certificates (only for servers you control)</span>
          </label>
        )}
      </div>
      {test && (
        <div className={`test-result ${test.ok ? 'ok' : 'fail'}`}>
          {test.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />} {test.message}
        </div>
      )}
    </Drawer>
  )
}

function Field({ label, error, hint, wide, children }: { label: string; error?: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`field${wide ? ' wide' : ''}${error ? ' has-error' : ''}`}>
      <span>{label}</span>
      {children}
      {error ? <em className="field-error">{error}</em> : hint ? <em className="field-hint">{hint}</em> : null}
    </label>
  )
}
