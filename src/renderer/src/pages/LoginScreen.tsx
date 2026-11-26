import { useState, type FormEvent } from 'react'
import { Eye, EyeOff, KeyRound, Loader2, Lock, ShieldAlert, Send } from 'lucide-react'
import type { LicenseStatus } from '@shared/types'
import { errorMessage } from '../components/Toast'

/** Shown instead of the app until the licence key is entered (and again every 24 hours). */
export function LoginScreen({ status, onSignedIn }: { status: LicenseStatus; onSignedIn: (s: LicenseStatus) => void }) {
  const [key, setKey] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const blocked = status.lockReason === 'deactivated' || status.lockReason === 'expired' || status.lockReason === 'other_pc'

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const s = await window.api.license.signIn(key)
      setKey('')
      onSignedIn(s)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const title =
    status.lockReason === 'session_ended'
      ? 'Sign in again'
      : status.lockReason === 'deactivated'
        ? 'Licence deactivated'
        : status.lockReason === 'expired'
          ? 'Licence expired'
          : status.lockReason === 'other_pc'
            ? 'Signed out on this PC'
            : 'Sign in to Mail Studio Pro'

  return (
    <div className="login-screen">
      <form className="login-card card" onSubmit={submit}>
        <div className={`login-icon ${blocked ? 'tone-danger' : 'tone-accent'}`}>{blocked ? <ShieldAlert size={26} /> : <Lock size={26} />}</div>
        <h1>{title}</h1>
        <p className="muted">{status.lockReason === 'sign_in' ? 'Enter your licence key. You stay signed in until you close the app (at most 24 hours).' : status.message}</p>
        {status.lockReason === 'session_ended' && status.sendingAllowed && (
          <p className="login-note">
            <Send size={14} /> Campaigns that were already sending carry on in the background.
          </p>
        )}
        <label className="field">
          <span>Licence key</span>
          <div className="input-with-btn">
            <input
              className="input login-key"
              type={show ? 'text' : 'password'}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="MSP-XXXXX-XXXXX-XXXXX-XXXXX"
              autoFocus
              autoComplete="off"
              spellCheck={false}
            />
            <button type="button" className="icon-btn" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide key' : 'Show key'}>
              {show ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </label>
        {error && <div className="notice tone-danger login-error">{error}</div>}
        <button className="btn btn-primary login-btn" disabled={busy || !key.trim()}>
          {busy ? <Loader2 size={16} className="spin" /> : <KeyRound size={16} />} {busy ? 'Checking…' : 'Sign in'}
        </button>
        <p className="muted small login-foot">
          This PC: {status.pcName || 'this computer'} · each key works on one PC.
          <br />
          Installation ID: <code>{status.installationId}</code>
        </p>
      </form>
    </div>
  )
}
