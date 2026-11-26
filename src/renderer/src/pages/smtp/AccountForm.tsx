import { useMemo, useState, type ReactNode } from 'react'
import { CheckCircle2, Eye, EyeOff, Info, PlugZap, ShieldAlert, XCircle } from 'lucide-react'
import {
  AUTH_LABELS,
  ENCRYPTION_LABELS,
  PROVIDER_PRESETS,
  emptyAccountInput,
  validateAccountInput,
  type FieldErrors,
  type SmtpAccount,
  type SmtpAccountInput,
  type SmtpProvider,
  type SmtpTestResult
} from '@shared/smtp'
import { Modal } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { ProviderMark } from './ProviderMark'

function fromAccount(a: SmtpAccount): SmtpAccountInput {
  return {
    name: a.name,
    provider: a.provider,
    senderName: a.senderName,
    senderEmail: a.senderEmail,
    replyTo: a.replyTo ?? '',
    host: a.host,
    port: a.port,
    encryption: a.encryption,
    username: a.username,
    authMethod: a.authMethod,
    password: '',
    oauthClientId: a.oauthClientId ?? '',
    oauthClientSecret: '',
    oauthRefreshToken: '',
    oauthTokenUrl: a.oauthTokenUrl ?? PROVIDER_PRESETS[a.provider].oauthTokenUrl ?? '',
    allowSelfSigned: a.allowSelfSigned,
    hourlyLimit: a.hourlyLimit,
    dailyLimit: a.dailyLimit,
    weight: a.weight
  }
}

const PROVIDERS: SmtpProvider[] = ['gmail', 'outlook', 'icloud', 'custom']

export function AccountForm({
  account,
  initialProvider,
  onClose,
  onSaved
}: {
  account?: SmtpAccount
  initialProvider?: SmtpProvider
  onClose: () => void
  onSaved: (a: SmtpAccount) => void
}) {
  const isEdit = !!account
  const [form, setForm] = useState<SmtpAccountInput>(() =>
    account ? fromAccount(account) : emptyAccountInput(initialProvider ?? 'gmail')
  )
  const [errors, setErrors] = useState<FieldErrors>({})
  const [showSecret, setShowSecret] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [test, setTest] = useState<SmtpTestResult | null>(null)
  const toast = useToast()
  const preset = PROVIDER_PRESETS[form.provider]
  const storedSecretUsable = isEdit && account!.hasSecret && (account!.authMethod === 'oauth2') === (form.authMethod === 'oauth2')

  const set = <K extends keyof SmtpAccountInput>(key: K, value: SmtpAccountInput[K]) => {
    setForm((f) => ({ ...f, [key]: value }))
    setErrors((e) => ({ ...e, [key]: undefined }))
    setTest(null)
  }

  function chooseProvider(p: SmtpProvider) {
    const next = PROVIDER_PRESETS[p]
    setForm((f) => ({
      ...f,
      provider: p,
      host: next.host || (f.provider === 'custom' ? f.host : ''),
      port: next.port,
      encryption: next.encryption,
      authMethod: isEdit && next.authMethods.includes(f.authMethod) ? f.authMethod : next.defaultAuth,
      oauthTokenUrl: next.oauthTokenUrl ?? '',
      allowSelfSigned: p === 'custom' ? f.allowSelfSigned : false
    }))
    setErrors({})
    setTest(null)
  }

  const validate = (): boolean => {
    const e = validateAccountInput(form, { isUpdate: isEdit, hasStoredSecret: storedSecretUsable })
    setErrors(e)
    return Object.keys(e).length === 0
  }

  async function runTest() {
    if (!validate()) return
    setTesting(true)
    setTest(null)
    try {
      const r = await window.api.smtp.testUnsaved(form, account?.id)
      if (r.fieldErrors) setErrors(r.fieldErrors as FieldErrors)
      setTest(r)
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err), durationMs: 0 })
    } finally {
      setTesting(false)
    }
  }

  async function save() {
    if (!validate()) return
    setSaving(true)
    try {
      const r = isEdit ? await window.api.smtp.update(account!.id, form) : await window.api.smtp.create(form)
      if (!r.ok) {
        setErrors(r.errors as FieldErrors)
        return
      }
      toast('success', isEdit ? 'Account updated' : 'Account added', r.account.name)
      onSaved(r.account)
    } catch (err) {
      toast('danger', 'Could not save the account', errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const secretPlaceholder = useMemo(
    () => (storedSecretUsable ? 'Saved — leave blank to keep it' : ''),
    [storedSecretUsable]
  )

  return (
    <Modal
      title={isEdit ? `Edit ${account!.name}` : 'Add SMTP account'}
      subtitle="Passwords are encrypted with Windows data protection and never leave this PC."
      onClose={onClose}
      width={980}
      dismissible={!saving}
      footer={
        <>
          <button className="btn" onClick={runTest} disabled={testing || saving}>
            <PlugZap size={15} /> {testing ? 'Testing…' : 'Test connection'}
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={saving || testing}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Add account'}
          </button>
        </>
      }
    >
      <div className="provider-picker">
        {PROVIDERS.map((p) => (
          <button
            key={p}
            type="button"
            className={`provider-tile${form.provider === p ? ' active' : ''}`}
            onClick={() => chooseProvider(p)}
          >
            <ProviderMark provider={p} />
            <span>{PROVIDER_PRESETS[p].label}</span>
          </button>
        ))}
      </div>

      <div className="form-layout">
        <div className="form-main">
          <Section title="Identity">
            <Field label="Account name" error={errors.name} hint="Only shown inside Mail Studio Pro">
              <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder={`e.g. Sales – ${preset.label}`} />
            </Field>
            <Field label="Sender name" error={errors.senderName}>
              <input className="input" value={form.senderName} onChange={(e) => set('senderName', e.target.value)} placeholder="e.g. Acme Newsletter" />
            </Field>
            <Field label="Sender email" error={errors.senderEmail}>
              <input
                className="input"
                type="email"
                value={form.senderEmail}
                onChange={(e) => set('senderEmail', e.target.value)}
                onBlur={() => !form.username && form.senderEmail && set('username', form.senderEmail.trim())}
                placeholder="you@example.com"
              />
            </Field>
            <Field label="Reply-to (optional)" error={errors.replyTo}>
              <input className="input" type="email" value={form.replyTo} onChange={(e) => set('replyTo', e.target.value)} />
            </Field>
          </Section>

          <Section title="Server">
            <Field label="SMTP host" error={errors.host} wide>
              <input className="input" value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="smtp.example.com" />
            </Field>
            <Field label="Port" error={errors.port}>
              <input
                className="input"
                type="number"
                value={form.port}
                onChange={(e) => set('port', Number(e.target.value))}
              />
            </Field>
            <Field label="Encryption" error={errors.encryption}>
              <select className="input" value={form.encryption} onChange={(e) => set('encryption', e.target.value as SmtpAccountInput['encryption'])}>
                {(Object.keys(ENCRYPTION_LABELS) as SmtpAccountInput['encryption'][]).map((k) => (
                  <option key={k} value={k}>
                    {ENCRYPTION_LABELS[k]}
                  </option>
                ))}
              </select>
            </Field>
            {form.encryption === 'none' && (
              <div className="inline-warning wide">
                <ShieldAlert size={15} /> Without encryption, your password and messages travel in plain text. Use only on a trusted local network.
              </div>
            )}
          </Section>

          <Section title="Sign-in">
            <Field label="Authentication" error={errors.authMethod}>
              <select className="input" value={form.authMethod} onChange={(e) => set('authMethod', e.target.value as SmtpAccountInput['authMethod'])}>
                {preset.authMethods.map((m) => (
                  <option key={m} value={m}>
                    {AUTH_LABELS[m]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Username" error={errors.username}>
              <input className="input" value={form.username} onChange={(e) => set('username', e.target.value)} placeholder="Usually your full email address" />
            </Field>
            {form.authMethod !== 'oauth2' ? (
              <Field label={AUTH_LABELS[form.authMethod]} error={errors.password} wide>
                <div className="input-with-btn">
                  <input
                    className="input"
                    type={showSecret ? 'text' : 'password'}
                    value={form.password}
                    autoComplete="new-password"
                    placeholder={secretPlaceholder}
                    onChange={(e) => set('password', e.target.value)}
                  />
                  <button type="button" className="icon-btn" onClick={() => setShowSecret((s) => !s)} aria-label={showSecret ? 'Hide' : 'Show'}>
                    {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </Field>
            ) : (
              <>
                <Field label="OAuth client ID" error={errors.oauthClientId}>
                  <input className="input" value={form.oauthClientId} onChange={(e) => set('oauthClientId', e.target.value)} />
                </Field>
                <Field label="OAuth client secret" error={errors.oauthClientSecret}>
                  <input
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={form.oauthClientSecret}
                    placeholder={secretPlaceholder}
                    onChange={(e) => set('oauthClientSecret', e.target.value)}
                  />
                </Field>
                <Field label="Refresh token" error={errors.oauthRefreshToken} wide>
                  <input
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={form.oauthRefreshToken}
                    placeholder={secretPlaceholder}
                    onChange={(e) => set('oauthRefreshToken', e.target.value)}
                  />
                </Field>
                <Field label="Token endpoint" error={errors.oauthTokenUrl} wide>
                  <input className="input" value={form.oauthTokenUrl} onChange={(e) => set('oauthTokenUrl', e.target.value)} />
                </Field>
              </>
            )}
          </Section>

          <Section title="Limits you configure">
            <Field label="Hourly limit" error={errors.hourlyLimit} hint="Blank = no hourly cap">
              <NumberInput value={form.hourlyLimit} onChange={(v) => set('hourlyLimit', v)} />
            </Field>
            <Field label="Daily limit" error={errors.dailyLimit} hint="Blank = no daily cap">
              <NumberInput value={form.dailyLimit} onChange={(v) => set('dailyLimit', v)} />
            </Field>
            <Field label="Rotation weight" error={errors.weight} hint="Used by weighted allocation (1–100)">
              <NumberInput value={form.weight} onChange={(v) => set('weight', v ?? 1)} />
            </Field>
            {form.provider === 'custom' && (
              <label className="check-row wide">
                <input type="checkbox" checked={form.allowSelfSigned} onChange={(e) => set('allowSelfSigned', e.target.checked)} />
                <span>
                  Allow self-signed certificates <span className="muted small">(only for servers you control, such as a local test server)</span>
                </span>
              </label>
            )}
          </Section>
        </div>

        <aside className="form-guide">
          <div className="guide-head">
            <Info size={15} /> {preset.label} setup
          </div>
          <ul>
            {preset.guidance.map((g) => (
              <li key={g}>{g}</li>
            ))}
            {form.authMethod === 'oauth2' && (
              <li>
                OAuth2 needs an app registered with {form.provider === 'gmail' ? 'Google Cloud' : form.provider === 'outlook' ? 'Microsoft Entra' : 'your provider'}, with mail-sending permission. Paste its client ID and secret, plus a refresh token for this mailbox. Built-in browser sign-in is planned.
              </li>
            )}
          </ul>
          <div className="guide-head">Sending limits</div>
          <p>{preset.limitsNote}</p>
          <p className="muted small">
            Mail Studio Pro never sends more than the limits you set here, and rotating between accounts is not a way to get around a provider’s limits or terms.
          </p>

          {test && (
            <div className={`test-result ${test.ok ? 'ok' : 'fail'}`}>
              {test.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
              <div>
                <div className="toggle-title">{test.ok ? 'Connection successful' : 'Connection failed'}</div>
                <div className="small">{test.message}</div>
                {test.hint && <div className="small hint">{test.hint}</div>}
                {test.durationMs > 0 && <div className="small muted">{(test.durationMs / 1000).toFixed(1)} s</div>}
              </div>
            </div>
          )}
        </aside>
      </div>
    </Modal>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="form-section">
      <legend>{title}</legend>
      <div className="form-grid">{children}</div>
    </fieldset>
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

function NumberInput({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  return (
    <input
      className="input"
      type="number"
      min={1}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
    />
  )
}
