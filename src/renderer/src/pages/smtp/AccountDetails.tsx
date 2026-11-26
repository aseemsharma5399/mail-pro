import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Pencil, XCircle } from 'lucide-react'
import { AUTH_LABELS, ENCRYPTION_LABELS, PROVIDER_PRESETS, type SmtpAccount, type SmtpAccountDetails } from '@shared/smtp'
import { StatusBadge } from '../../components/Card'
import { Drawer } from '../../components/Overlay'
import { errorMessage } from '../../components/Toast'
import { formatDateTime, formatInt, relativeTime } from '../../lib/format'
import { ProviderMark } from './ProviderMark'

const KIND_LABEL = {
  connection_test: 'Connection test',
  test_email: 'Test email',
  error: 'Error',
  status_change: 'Status change'
} as const

export function AccountDetails({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (a: SmtpAccount) => void }) {
  const [d, setD] = useState<SmtpAccountDetails | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.api.smtp.details(id).then(setD, (e) => setError(errorMessage(e)))
  }, [id])

  const a = d?.account
  const limit = (used: number, max: number | null) => `${formatInt(used)} / ${max === null ? 'no limit' : formatInt(max)}`

  return (
    <Drawer
      onClose={onClose}
      title={
        a ? (
          <div className="drawer-heading">
            <ProviderMark provider={a.provider} size={36} />
            <div>
              <h2>
                {a.name} <StatusBadge status={a.status} />
              </h2>
              <div className="muted small">
                {PROVIDER_PRESETS[a.provider].label} · {a.senderEmail}
              </div>
            </div>
          </div>
        ) : (
          <h2>Account</h2>
        )
      }
      actions={
        a && (
          <button className="btn btn-sm" onClick={() => onEdit(a)}>
            <Pencil size={14} /> Edit
          </button>
        )
      }
    >
      {error && <div className="notice tone-danger">{error}</div>}
      {!d && !error && <div className="loading">Loading…</div>}
      {d && a && (
        <>
          <div className="mini-stats">
            <Mini label="SMTP accepted" value={formatInt(d.stats.accepted)} tone="success" />
            <Mini label="Failed" value={formatInt(d.stats.failed)} tone="danger" />
            <Mini label="Known bounces" value={formatInt(d.stats.bounced)} tone="warning" />
            <Mini label="Test emails" value={formatInt(d.stats.testEmails)} tone="info" />
          </div>
          <p className="muted small">Campaign figures appear here once campaigns send through this account (phases 5–6).</p>

          <h3 className="section-title">Usage against your limits</h3>
          <div className="kv">
            <span>Last hour</span>
            <span>{limit(d.stats.lastHour, a.hourlyLimit)}</span>
            <span>Today</span>
            <span>{limit(d.stats.today, a.dailyLimit)}</span>
            <span>Rotation weight</span>
            <span>{a.weight}</span>
          </div>

          <h3 className="section-title">Connection</h3>
          <div className="kv">
            <span>Server</span>
            <span>
              {a.host}:{a.port} · {ENCRYPTION_LABELS[a.encryption]}
            </span>
            <span>Sign-in</span>
            <span>
              {AUTH_LABELS[a.authMethod]} as {a.username}
            </span>
            <span>Last test</span>
            <span>
              {a.lastTestOk === null ? 'Not tested' : `${a.lastTestOk ? 'Passed' : 'Failed'} ${relativeTime(a.lastTestedAt)}`}
            </span>
            {a.replyTo && (
              <>
                <span>Reply-to</span>
                <span>{a.replyTo}</span>
              </>
            )}
          </div>

          <h3 className="section-title">Recent errors</h3>
          {d.recentErrors.length === 0 ? (
            <div className="table-empty">
              <CheckCircle2 size={18} /> No errors recorded.
            </div>
          ) : (
            <ul className="event-list">
              {d.recentErrors.map((e) => (
                <li key={e.id} className="fail">
                  <AlertTriangle size={14} />
                  <div>
                    <div className="small">
                      <strong>{KIND_LABEL[e.kind]}</strong> · {formatDateTime(e.createdAt)}
                    </div>
                    <div className="small muted selectable">{e.message}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h3 className="section-title">Sending history</h3>
          {d.history.length === 0 ? (
            <div className="table-empty">No messages sent from this account yet.</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Type</th>
                  <th>Recipient</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {d.history.map((h) => (
                  <tr key={`${h.source}-${h.id}`} title={h.detail ?? ''}>
                    <td>{formatDateTime(h.createdAt)}</td>
                    <td>{h.source === 'test_email' ? 'Test email' : 'Campaign'}</td>
                    <td className="selectable">{h.recipient}</td>
                    <td>
                      <span className={`badge tone-${h.result === 'accepted' ? 'success' : h.result === 'bounced' ? 'warning' : 'danger'}`}>
                        {h.result === 'accepted' ? 'SMTP accepted' : h.result}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h3 className="section-title">Activity</h3>
          {d.events.length === 0 ? (
            <div className="table-empty">No activity yet.</div>
          ) : (
            <ul className="event-list">
              {d.events.map((e) => (
                <li key={e.id} className={e.success ? 'ok' : 'fail'}>
                  {e.success ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                  <div>
                    <div className="small">
                      <strong>{KIND_LABEL[e.kind]}</strong> · {formatDateTime(e.createdAt)}
                    </div>
                    <div className="small muted selectable">{e.message}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Drawer>
  )
}

function Mini({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <div className={`mini-stat tone-${tone}`}>
      <div className="mini-value">{value}</div>
      <div className="mini-label">{label}</div>
    </div>
  )
}
