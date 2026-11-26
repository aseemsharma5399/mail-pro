import { useState } from 'react'
import { CheckCircle2, Send, XCircle } from 'lucide-react'
import { isValidEmail, type SmtpAccount, type SmtpTestResult } from '@shared/smtp'
import { Modal } from '../../components/Overlay'
import { errorMessage } from '../../components/Toast'

export function SendTestDialog({ account, onClose }: { account: SmtpAccount; onClose: () => void }) {
  const [to, setTo] = useState(account.senderEmail)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<SmtpTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const valid = isValidEmail(to)

  async function send() {
    if (!valid) {
      setError('Enter a valid email address')
      return
    }
    setSending(true)
    setResult(null)
    setError(null)
    try {
      setResult(await window.api.smtp.sendTest(account.id, to))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSending(false)
    }
  }

  return (
    <Modal
      title="Send test email"
      subtitle={`From ${account.senderName} <${account.senderEmail}> via ${account.name}`}
      onClose={onClose}
      width={500}
      dismissible={!sending}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={sending}>
            {result ? 'Done' : 'Cancel'}
          </button>
          <button className="btn btn-primary" onClick={send} disabled={sending}>
            <Send size={15} /> {sending ? 'Sending…' : result ? 'Send again' : 'Send test email'}
          </button>
        </>
      }
    >
      <label className="field">
        <span>Recipient</span>
        <input
          className="input"
          type="email"
          value={to}
          onChange={(e) => {
            setTo(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => e.key === 'Enter' && send()}
        />
        {error ? <em className="field-error">{error}</em> : <em className="field-hint">Send only to an address you own. Test emails count toward this account’s limits.</em>}
      </label>
      {result && (
        <div className={`test-result ${result.ok ? 'ok' : 'fail'}`}>
          {result.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
          <div>
            <div className="toggle-title">{result.ok ? 'Accepted by the SMTP server' : 'Sending failed'}</div>
            <div className="small">{result.message}</div>
            {result.hint && <div className="small hint">{result.hint}</div>}
          </div>
        </div>
      )}
    </Modal>
  )
}
