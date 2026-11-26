import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, CircleDashed, Pencil, Plus, PlugZap, Send, ShieldCheck, Trash2, XCircle } from 'lucide-react'
import { AUTH_LABELS, ENCRYPTION_LABELS, PROVIDER_PRESETS, type SmtpAccount, type SmtpProvider } from '@shared/smtp'
import { StatusBadge } from '../../components/Card'
import { ConfirmDialog } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { formatInt, relativeTime } from '../../lib/format'
import { AccountForm } from './AccountForm'
import { AccountDetails } from './AccountDetails'
import { ProviderMark } from './ProviderMark'
import { SendTestDialog } from './SendTestDialog'

type Dialog =
  | { kind: 'add'; provider?: SmtpProvider }
  | { kind: 'edit'; account: SmtpAccount }
  | { kind: 'delete'; account: SmtpAccount }
  | { kind: 'sendTest'; account: SmtpAccount }
  | { kind: 'details'; id: number }
  | null

export function SmtpAccounts() {
  const [accounts, setAccounts] = useState<SmtpAccount[] | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [busy, setBusy] = useState<Record<number, string>>({})
  const [deleting, setDeleting] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    try {
      setAccounts(await window.api.smtp.list())
    } catch (err) {
      toast('danger', 'Could not load SMTP accounts', errorMessage(err))
      setAccounts([])
    }
  }, [toast])

  useEffect(() => {
    load()
  }, [load])

  const withBusy = async (id: number, label: string, fn: () => Promise<void>) => {
    setBusy((b) => ({ ...b, [id]: label }))
    try {
      await fn()
    } finally {
      setBusy((b) => {
        const { [id]: _removed, ...rest } = b
        return rest
      })
      load()
    }
  }

  const testConnection = (a: SmtpAccount) =>
    withBusy(a.id, 'testing', async () => {
      try {
        const r = await window.api.smtp.test(a.id)
        if (r.ok) toast('success', `${a.name}: connection successful`, `Signed in to ${a.host} in ${(r.durationMs / 1000).toFixed(1)} s`)
        else toast('danger', `${a.name}: connection failed`, [r.message, r.hint].filter(Boolean).join(' — '))
      } catch (err) {
        toast('danger', `${a.name}: connection test failed`, errorMessage(err))
      }
    })

  const toggle = (a: SmtpAccount) =>
    withBusy(a.id, 'toggle', async () => {
      try {
        const enable = a.status === 'disabled'
        await window.api.smtp.setEnabled(a.id, enable)
        toast('info', `${a.name} ${enable ? 'enabled' : 'disabled'}`)
      } catch (err) {
        toast('danger', 'Could not change the account status', errorMessage(err))
      }
    })

  async function confirmDelete(a: SmtpAccount) {
    setDeleting(true)
    try {
      await window.api.smtp.delete(a.id)
      toast('success', 'Account deleted', a.name)
      setDialog(null)
      load()
    } catch (err) {
      toast('danger', 'Could not delete the account', errorMessage(err))
    } finally {
      setDeleting(false)
    }
  }

  if (!accounts) return <div className="loading">Loading accounts…</div>

  return (
    <div className="page">
      <div className="page-actions">
        <div className="policy-note">
          <ShieldCheck size={15} />
          <span>
            Accounts only send within the limits you configure. Rotation spreads sending across accounts; it is never a way around a provider’s limits or terms.
          </span>
        </div>
        {accounts.length > 0 && (
          <button className="btn btn-primary" onClick={() => setDialog({ kind: 'add' })}>
            <Plus size={15} /> Add account
          </button>
        )}
      </div>

      {accounts.length === 0 ? (
        <div className="card empty-accounts">
          <h2>Connect your first sending account</h2>
          <p className="muted">Choose a provider. The server settings are filled in for you, along with step-by-step sign-in guidance.</p>
          <div className="provider-picker large">
            {(Object.keys(PROVIDER_PRESETS) as SmtpProvider[]).map((p) => (
              <button key={p} className="provider-tile" onClick={() => setDialog({ kind: 'add', provider: p })}>
                <ProviderMark provider={p} size={40} />
                <span>{PROVIDER_PRESETS[p].label}</span>
                <span className="muted small">
                  {p === 'custom' ? 'Any SMTP server' : `${PROVIDER_PRESETS[p].host}:${PROVIDER_PRESETS[p].port}`}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="account-list">
          {accounts.map((a) => {
            const pct = a.dailyLimit ? Math.min(100, (a.usage.today / a.dailyLimit) * 100) : 0
            const b = busy[a.id]
            return (
              <div key={a.id} className={`card account-row${a.status === 'disabled' ? ' is-disabled' : ''}`}>
                <button className="account-main" onClick={() => setDialog({ kind: 'details', id: a.id })} title="View statistics and history">
                  <ProviderMark provider={a.provider} size={38} />
                  <div className="account-id">
                    <div className="account-name">
                      {a.name} <StatusBadge status={a.status} />
                    </div>
                    <div className="muted small">
                      {a.senderName} &lt;{a.senderEmail}&gt;
                    </div>
                    <div className="muted small">
                      {a.host}:{a.port} · {ENCRYPTION_LABELS[a.encryption]} · {AUTH_LABELS[a.authMethod]}
                    </div>
                  </div>
                </button>

                <div className="account-test">
                  {a.lastTestOk === null ? (
                    <span className="muted small">
                      <CircleDashed size={14} /> Not tested
                    </span>
                  ) : a.lastTestOk ? (
                    <span className="ok small">
                      <CheckCircle2 size={14} /> Passed {relativeTime(a.lastTestedAt)}
                    </span>
                  ) : (
                    <span className="fail small" title={a.lastError ?? ''}>
                      <XCircle size={14} /> Failed {relativeTime(a.lastTestedAt)}
                    </span>
                  )}
                </div>

                <div className="account-usage">
                  <div className="small muted">Today</div>
                  <div className="usage-line">
                    <strong>{formatInt(a.usage.today)}</strong>
                    <span className="muted small">/ {a.dailyLimit ? formatInt(a.dailyLimit) : 'no limit'}</span>
                  </div>
                  <div className="usage-bar">
                    <span style={{ width: `${pct}%` }} className={pct >= 90 ? 'warn' : ''} />
                  </div>
                </div>

                <div className="account-actions">
                  <button className="btn btn-sm" onClick={() => testConnection(a)} disabled={!!b}>
                    <PlugZap size={14} /> {b === 'testing' ? 'Testing…' : 'Test'}
                  </button>
                  <button className="btn btn-sm" onClick={() => setDialog({ kind: 'sendTest', account: a })} disabled={!!b || a.status === 'disabled'}>
                    <Send size={14} /> Send test
                  </button>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={a.status !== 'disabled'}
                    onChange={() => toggle(a)}
                    disabled={!!b}
                    title={a.status === 'disabled' ? 'Enable account' : 'Disable account'}
                    aria-label={a.status === 'disabled' ? `Enable ${a.name}` : `Disable ${a.name}`}
                  />
                  <button className="icon-btn" onClick={() => setDialog({ kind: 'edit', account: a })} aria-label={`Edit ${a.name}`} title="Edit">
                    <Pencil size={15} />
                  </button>
                  <button className="icon-btn danger" onClick={() => setDialog({ kind: 'delete', account: a })} aria-label={`Delete ${a.name}`} title="Delete">
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {dialog?.kind === 'add' && (
        <AccountForm
          initialProvider={dialog.provider}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null)
            load()
          }}
        />
      )}
      {dialog?.kind === 'edit' && (
        <AccountForm
          account={dialog.account}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null)
            load()
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title="Delete SMTP account?"
          danger
          busy={deleting}
          confirmLabel="Delete account"
          message={
            <>
              <p>
                <strong>{dialog.account.name}</strong> and its saved password will be removed from this PC.
              </p>
              <p>Past campaign statistics are kept, but they will no longer be linked to this account.</p>
            </>
          }
          onCancel={() => setDialog(null)}
          onConfirm={() => confirmDelete(dialog.account)}
        />
      )}
      {dialog?.kind === 'sendTest' && (
        <SendTestDialog
          account={dialog.account}
          onClose={() => {
            setDialog(null)
            load()
          }}
        />
      )}
      {dialog?.kind === 'details' && (
        <AccountDetails
          id={dialog.id}
          onClose={() => {
            setDialog(null)
            load()
          }}
          onEdit={(a) => setDialog({ kind: 'edit', account: a })}
        />
      )}
    </div>
  )
}
