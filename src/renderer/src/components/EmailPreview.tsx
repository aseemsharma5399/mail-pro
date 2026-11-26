import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Monitor, Smartphone, XCircle } from 'lucide-react'
import type { Contact } from '@shared/contacts'
import { checkTemplate, contactMergeValues, renderEmail, renderMergeTags, sampleMergeValues, type MergeValues } from '@shared/templates'
import { Modal } from './Overlay'

/** Sandboxed iframe: no scripts, no same-origin access, links can't navigate the app. */
export function EmailFrame({ html, width }: { html: string; width: number | '100%' }) {
  return (
    <div className="email-frame-wrap">
      <iframe
        className="email-frame"
        title="Email preview"
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={html}
        style={{ width: width === '100%' ? '100%' : `${width}px` }}
      />
    </div>
  )
}

export function EmailPreview({
  html,
  subject,
  preheader,
  title = 'Preview',
  onClose
}: {
  html: string
  subject: string
  preheader: string
  title?: string
  onClose: () => void
}) {
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [contacts, setContacts] = useState<Contact[]>([])
  const [who, setWho] = useState<string>('sample')
  const [fieldKeys, setFieldKeys] = useState<string[]>([])

  useEffect(() => {
    window.api.contacts.list({ pageSize: 50, sort: 'name' }).then((p) => setContacts(p.rows)).catch(() => undefined)
    window.api.fields.list().then((d) => setFieldKeys(d.map((x) => x.key))).catch(() => undefined)
  }, [])

  const values: MergeValues = useMemo(() => {
    const extra = { unsubscribe_url: '#unsubscribe-preview' }
    if (who === 'sample') return { ...sampleMergeValues(), ...extra }
    if (who === 'empty') return { ...extra, email: 'someone@example.com' }
    const c = contacts.find((x) => String(x.id) === who)
    return c ? contactMergeValues(c, { ...extra, sender_name: sampleMergeValues().sender_name }) : sampleMergeValues()
  }, [who, contacts])

  const rendered = useMemo(() => renderEmail(html, preheader, values), [html, preheader, values])
  const issues = useMemo(() => checkTemplate(html, subject, fieldKeys), [html, subject, fieldKeys])

  return (
    <Modal title={title} onClose={onClose} width={1100}>
      <div className="preview-bar">
        <div className="segmented">
          <button className={device === 'desktop' ? 'active' : ''} onClick={() => setDevice('desktop')}>
            <Monitor size={15} /> Desktop
          </button>
          <button className={device === 'mobile' ? 'active' : ''} onClick={() => setDevice('mobile')}>
            <Smartphone size={15} /> Mobile
          </button>
        </div>
        <label className="field inline">
          <span>Personalise as</span>
          <select className="input" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="sample">Sample data</option>
            <option value="empty">A contact with no details (shows fallbacks)</option>
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {[c.firstName, c.lastName].filter(Boolean).join(' ') || c.email} — {c.email}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="inbox-line">
        <strong>{renderMergeTags(subject || '(no subject)', values, 'text')}</strong>
        {preheader && <span className="muted"> — {renderMergeTags(preheader, values, 'text')}</span>}
      </div>
      <div className="preview-layout">
        <div className={`preview-stage ${device}`}>
          <EmailFrame html={rendered} width={device === 'mobile' ? 375 : '100%'} />
        </div>
        <aside className="preview-checks">
          <h3 className="section-title">Checks</h3>
          {issues.length === 0 ? (
            <p className="ok small">
              <CheckCircle2 size={14} /> No problems found.
            </p>
          ) : (
            <ul className="issue-list">
              {issues.map((i) => (
                <li key={i.message} className={i.level}>
                  {i.level === 'error' ? <XCircle size={14} /> : <AlertTriangle size={14} />}
                  <span>{i.message}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">
            Previews use this app’s browser engine. Email clients differ, so send a test email (campaign step 8) before sending to a list.
          </p>
        </aside>
      </div>
    </Modal>
  )
}
