import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, Eye, Inbox, Rocket, Send, ShieldCheck, XCircle } from 'lucide-react'
import {
  STRATEGY_INFO,
  WIZARD_STEPS,
  type AudienceSummary,
  type Campaign,
  type CampaignPatch,
  type InboxSpamAction,
  type ReviewSummary,
  type Strategy
} from '@shared/campaigns'
import type { ContactGroup } from '@shared/contacts'
import type { SmtpAccount, SmtpTestResult } from '@shared/smtp'
import { renderMergeTags, sampleMergeValues, type TemplateSummary } from '@shared/templates'
import { EmailPreview } from '../../components/EmailPreview'
import { errorMessage, useToast } from '../../components/Toast'
import { formatInt, formatDateTime } from '../../lib/format'

const SUBJECT_TAGS = ['first_name', 'last_name', 'company', 'country']

function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

function hours(h: number | null): string {
  if (h === null) return 'depends on your providers (no limits set)'
  if (h < 1) return `about ${Math.max(1, Math.round(h * 60))} minutes`
  if (h < 48) return `about ${h.toFixed(h < 10 ? 1 : 0)} hours`
  return `about ${(h / 24).toFixed(1)} days`
}

export function Wizard({ id, onExit, onLaunched }: { id: number; onExit: () => void; onLaunched: (c: Campaign) => void }) {
  const [c, setC] = useState<Campaign | null>(null)
  const [step, setStep] = useState(1)
  const [groups, setGroups] = useState<ContactGroup[]>([])
  const [templates, setTemplates] = useState<TemplateSummary[]>([])
  const [accounts, setAccounts] = useState<SmtpAccount[]>([])
  const [audience, setAudience] = useState<AudienceSummary | null>(null)
  const [reviewData, setReview] = useState<ReviewSummary | null>(null)
  const [saving, setSaving] = useState(false)
  const toast = useToast()

  useEffect(() => {
    Promise.all([window.api.campaigns.get(id), window.api.groups.list(), window.api.templates.list(), window.api.smtp.list()])
      .then(([camp, g, t, a]) => {
        setC(camp)
        setStep(camp.wizardStep)
        setGroups(g)
        setTemplates(t)
        setAccounts(a)
      })
      .catch((e) => toast('danger', 'Could not open the campaign', errorMessage(e)))
  }, [id, toast])

  useEffect(() => {
    if (c?.groupId) window.api.campaigns.audience(c.groupId).then(setAudience)
    else setAudience(null)
  }, [c?.groupId])

  const refreshReview = useCallback(() => window.api.campaigns.review(id).then(setReview), [id])
  useEffect(() => {
    if (step >= 7) refreshReview()
  }, [step, refreshReview])

  const patch = (p: CampaignPatch) => setC((cur) => (cur ? ({ ...cur, ...p, config: { ...cur.config, ...(p.config ?? {}) } } as Campaign) : cur))

  async function save(nextStep: number): Promise<boolean> {
    if (!c) return false
    setSaving(true)
    try {
      const saved = await window.api.campaigns.update(id, {
        name: c.name,
        groupId: c.groupId,
        templateId: c.templateId,
        subject: c.subject,
        preheader: c.preheader,
        senderName: c.senderName,
        senderEmail: c.senderEmail,
        replyTo: c.replyTo,
        strategy: c.strategy,
        config: c.config,
        ratePerHour: c.ratePerHour,
        scheduledAt: c.scheduledAt,
        wizardStep: nextStep
      })
      setC(saved)
      setStep(nextStep)
      return true
    } catch (err) {
      toast('danger', 'Could not save', errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  if (!c) return <div className="loading">Opening campaign…</div>

  const stepBlocker = blockerFor(step, c, audience)

  return (
    <div className="wizard">
      <aside className="wizard-steps">
        <button className="btn btn-ghost btn-sm back" onClick={() => save(step).then(onExit)}>
          <ArrowLeft size={14} /> Save & exit
        </button>
        <ol>
          {WIZARD_STEPS.map((s) => (
            <li key={s.n} className={s.n === step ? 'current' : s.n < step ? 'done' : ''}>
              <button onClick={() => save(s.n)} disabled={saving}>
                <span>{s.n < step ? <CheckCircle2 size={14} /> : s.n}</span> {s.title}
              </button>
            </li>
          ))}
        </ol>
      </aside>

      <section className="card wizard-panel">
        <header className="wizard-head">
          <div className="muted small">
            Step {step} of 10 · {c.name}
          </div>
          <h2>{WIZARD_STEPS[step - 1].title}</h2>
        </header>

        <div className="wizard-body">
          {step === 1 && (
            <Field label="Campaign name" hint="Only you see this name.">
              <input className="input" autoFocus value={c.name} onChange={(e) => patch({ name: e.target.value })} placeholder="e.g. Spring newsletter 2026" />
            </Field>
          )}

          {step === 2 && (
            <>
              {groups.length === 0 ? (
                <div className="notice tone-warning">
                  <AlertTriangle size={14} /> Create a contact group first (Contact Groups page), or import contacts into a new group.
                </div>
              ) : (
                <div className="choice-list">
                  {groups.map((g) => (
                    <label key={g.id} className={`choice${c.groupId === g.id ? ' on' : ''}`}>
                      <input type="radio" name="group" checked={c.groupId === g.id} onChange={() => patch({ groupId: g.id })} />
                      <div>
                        <strong>{g.name}</strong>
                        <div className="muted small">
                          {formatInt(g.members)} members · {formatInt(g.sendable)} can be emailed
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
              {audience && (
                <div className="audience">
                  <Stat label="Will receive" value={audience.sendable} tone="success" />
                  <Stat label="Unsubscribed" value={audience.excluded.unsubscribed} />
                  <Stat label="Bounced / complained" value={audience.excluded.bounced + audience.excluded.complained} />
                  <Stat label="Pending confirmation" value={audience.excluded.pending} />
                  <Stat label="On suppression list" value={audience.excluded.suppressed} />
                  <p className="muted small wide">Only subscribed contacts who are not on the suppression list receive marketing email. Everyone else is excluded automatically.</p>
                </div>
              )}
            </>
          )}

          {step === 3 && (
            <div className="form-grid">
              <Field label="Sender name" hint="What recipients see in their inbox." wide>
                <input className="input" value={c.senderName} onChange={(e) => patch({ senderName: e.target.value })} placeholder="e.g. Acme Newsletter" />
              </Field>
              <div className="wide">
                <label className="radio-row">
                  <input type="radio" checked={c.config.senderMode === 'account'} onChange={() => patch({ config: { ...c.config, senderMode: 'account' } })} />
                  <span>
                    <strong>Send from each account’s own address</strong> <span className="muted small">Recommended. Each email’s From matches the account that sends it.</span>
                  </span>
                </label>
                <label className="radio-row">
                  <input type="radio" checked={c.config.senderMode === 'fixed'} onChange={() => patch({ config: { ...c.config, senderMode: 'fixed' } })} />
                  <span>
                    <strong>Use one From address for all accounts</strong> <span className="muted small">Only if every selected account is allowed to send as it.</span>
                  </span>
                </label>
              </div>
              {c.config.senderMode === 'fixed' && (
                <Field label="From address">
                  <input className="input" type="email" list="sender-emails" value={c.senderEmail} onChange={(e) => patch({ senderEmail: e.target.value })} />
                  <datalist id="sender-emails">
                    {accounts.map((a) => (
                      <option key={a.id} value={a.senderEmail} />
                    ))}
                  </datalist>
                </Field>
              )}
              <Field label="Reply-to (optional)" hint="Where replies go, if not the From address.">
                <input className="input" type="email" value={c.replyTo} onChange={(e) => patch({ replyTo: e.target.value })} />
              </Field>
            </div>
          )}

          {step === 4 && (
            <>
              <Field label="Subject line" hint={`${c.subject.length} characters. Under about 60 is easiest to read on phones.`}>
                <input className="input" autoFocus value={c.subject} onChange={(e) => patch({ subject: e.target.value })} placeholder="e.g. {{first_name|Hi}}, our spring update is here" />
              </Field>
              <div className="chip-row tag-row">
                <span className="muted small">Insert:</span>
                {SUBJECT_TAGS.map((t) => (
                  <button key={t} className="chip" type="button" onClick={() => patch({ subject: `${c.subject}{{${t}}}` })}>
                    {t.replace('_', ' ')}
                  </button>
                ))}
              </div>
              <Field label="Preview text (preheader)" hint="Shown after the subject in most inboxes.">
                <input className="input" value={c.preheader} onChange={(e) => patch({ preheader: e.target.value })} />
              </Field>
              <div className="inbox-line">
                <strong>{renderMergeTags(c.subject || '(no subject)', sampleMergeValues(), 'text')}</strong>
                {c.preheader && <span className="muted"> — {renderMergeTags(c.preheader, sampleMergeValues(), 'text')}</span>}
              </div>
              {subjectWarnings(c.subject).map((w) => (
                <p key={w} className="small warn-text">
                  <AlertTriangle size={13} /> {w}
                </p>
              ))}
            </>
          )}

          {step === 5 && <TemplateStep c={c} templates={templates} onPick={(tid) => patch({ templateId: tid })} />}

          {step === 6 && <AccountsStep c={c} accounts={accounts} onChange={patch} />}

          {step === 7 && (
            <>
              <label className="radio-row">
                <input type="radio" checked={c.scheduledAt === null} onChange={() => patch({ scheduledAt: null })} />
                <span>
                  <strong>Send as soon as possible</strong> <span className="muted small">after you confirm in step 10</span>
                </span>
              </label>
              <label className="radio-row">
                <input
                  type="radio"
                  checked={c.scheduledAt !== null}
                  onChange={() => patch({ scheduledAt: new Date(Date.now() + 3600_000).toISOString() })}
                />
                <span>
                  <strong>Schedule for later</strong>
                </span>
              </label>
              {c.scheduledAt !== null && (
                <Field label="Start sending at (your local time)">
                  <input
                    className="input"
                    type="datetime-local"
                    value={toLocalInput(c.scheduledAt)}
                    onChange={(e) => e.target.value && patch({ scheduledAt: new Date(e.target.value).toISOString() })}
                  />
                </Field>
              )}
              <Field label="Maximum sending rate (emails per hour, for this campaign)" hint="Each account’s own hourly and daily limits are also respected.">
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={c.ratePerHour ?? ''}
                  onChange={(e) => patch({ ratePerHour: e.target.value === '' ? null : Math.round(Number(e.target.value)) })}
                />
              </Field>
              {reviewData && (
                <div className="capacity">
                  <strong>Estimate:</strong> {formatInt(reviewData.audience?.sendable ?? 0)} emails at up to{' '}
                  {reviewData.capacity.effectivePerHour ? `${formatInt(reviewData.capacity.effectivePerHour)}/hour` : 'an unlimited rate'} takes{' '}
                  {hours(reviewData.capacity.estimatedHours)}.
                  {reviewData.capacity.remainingToday !== null && ` The selected accounts can send ${formatInt(reviewData.capacity.remainingToday)} more today.`}
                  {reviewData.capacity.spansMultipleDays && ' Sending will continue on following days within your limits.'}
                  <div className="muted small">Saved values are used. Press Next to update the estimate.</div>
                </div>
              )}
            </>
          )}

          {step === 8 && <TestStep c={c} accounts={accounts} onSent={() => window.api.campaigns.get(id).then(setC)} />}

          {step === 9 && reviewData && <ReviewStep r={reviewData} />}

          {step === 10 && reviewData && <ConfirmStep r={reviewData} onLaunched={onLaunched} />}
        </div>

        <footer className="wizard-foot">
          <button className="btn" onClick={() => save(step - 1)} disabled={step === 1 || saving}>
            Back
          </button>
          <span className="spacer" />
          {stepBlocker && <span className="small warn-text">{stepBlocker}</span>}
          {step < 10 && (
            <button className="btn btn-primary" onClick={() => save(step + 1)} disabled={saving || !!stepBlocker}>
              {saving ? 'Saving…' : step === 8 && !c.testSentAt ? 'Skip test' : 'Next'}
            </button>
          )}
        </footer>
      </section>
    </div>
  )
}

function blockerFor(step: number, c: Campaign, audience: AudienceSummary | null): string | null {
  switch (step) {
    case 1:
      return c.name.trim() ? null : 'Enter a name'
    case 2:
      if (!c.groupId) return 'Choose a group'
      return audience && audience.sendable === 0 ? 'Nobody in this group can be emailed' : null
    case 3:
      if (!c.senderName.trim()) return 'Enter a sender name'
      return c.config.senderMode === 'fixed' && !/^\S+@\S+\.\S+$/.test(c.senderEmail) ? 'Enter a valid From address' : null
    case 4:
      return c.subject.trim() ? null : 'Write a subject line'
    case 5:
      return c.templateId ? null : 'Choose a template'
    case 6:
      if (c.config.accountIds.length === 0) return 'Select at least one account'
      return c.strategy === 'single' && c.config.accountIds.length !== 1 ? 'Pick one account' : null
    case 7:
      return c.ratePerHour !== null && (c.ratePerHour < 1 || !Number.isFinite(c.ratePerHour)) ? 'Rate must be 1 or more' : null
    default:
      return null
  }
}

function subjectWarnings(s: string): string[] {
  const w: string[] = []
  const letters = s.replace(/\{\{[^}]*\}\}/g, '').replace(/[^a-zA-Z]/g, '')
  if (letters.length > 8 && letters === letters.toUpperCase()) w.push('All-capital subjects often look like spam.')
  if ((s.match(/!/g) ?? []).length >= 3) w.push('Several exclamation marks can trigger spam filters.')
  if (/\b(free|winner|act now|100%|guarantee)\b/i.test(s)) w.push('Some words in this subject are common in spam; consider rewording.')
  if (s.length > 90) w.push('Long subjects get cut off in most inboxes.')
  return w
}

function TemplateStep({ c, templates, onPick }: { c: Campaign; templates: TemplateSummary[]; onPick: (id: number) => void }) {
  const [preview, setPreview] = useState<{ html: string; preheader: string } | null>(null)
  const toast = useToast()
  if (templates.length === 0) {
    return (
      <div className="notice tone-warning">
        <AlertTriangle size={14} /> Create a template first (Template Designer or Templates Library).
      </div>
    )
  }
  return (
    <>
      <div className="template-pick">
        {templates.map((t) => (
          <button key={t.id} className={`pick-card${c.templateId === t.id ? ' on' : ''}`} onClick={() => onPick(t.id)}>
            <div className="pick-thumb">{t.thumbnail ? <img src={t.thumbnail} alt="" /> : null}</div>
            <strong>{t.name}</strong>
            <span className="muted small">{t.editorType === 'designer' ? 'Designer' : 'HTML'}</span>
          </button>
        ))}
      </div>
      {c.templateId && (
        <button
          className="btn btn-sm"
          onClick={() =>
            window.api.templates.get(c.templateId!).then(
              (t) => setPreview({ html: t.html, preheader: c.preheader || t.preheader || '' }),
              (e) => toast('danger', 'Preview failed', errorMessage(e))
            )
          }
        >
          <Eye size={14} /> Preview selected template
        </button>
      )}
      {preview && <EmailPreview html={preview.html} subject={c.subject} preheader={preview.preheader} onClose={() => setPreview(null)} />}
    </>
  )
}

function AccountsStep({ c, accounts, onChange }: { c: Campaign; accounts: SmtpAccount[]; onChange: (p: CampaignPatch) => void }) {
  const ids = c.config.accountIds
  const setIds = (next: number[]) => onChange({ config: { ...c.config, accountIds: next } })
  const ordered = c.strategy === 'manual' ? [...ids.map((i) => accounts.find((a) => a.id === i)!).filter(Boolean), ...accounts.filter((a) => !ids.includes(a.id))] : accounts
  const move = (id: number, d: -1 | 1) => {
    const i = ids.indexOf(id)
    const j = i + d
    if (i < 0 || j < 0 || j >= ids.length) return
    const n = [...ids]
    ;[n[i], n[j]] = [n[j], n[i]]
    setIds(n)
  }
  if (accounts.length === 0) {
    return (
      <div className="notice tone-warning">
        <AlertTriangle size={14} /> Add an SMTP account first (SMTP Accounts page).
      </div>
    )
  }
  return (
    <>
      <div className="strategy-grid">
        {(Object.keys(STRATEGY_INFO) as Strategy[]).map((s) => (
          <label key={s} className={`choice${c.strategy === s ? ' on' : ''}`}>
            <input
              type="radio"
              name="strategy"
              checked={c.strategy === s}
              onChange={() => onChange({ strategy: s, config: { ...c.config, accountIds: s === 'single' ? ids.slice(0, 1) : ids } })}
            />
            <div>
              <strong>{STRATEGY_INFO[s].label}</strong>
              <div className="muted small">{STRATEGY_INFO[s].description}</div>
            </div>
          </label>
        ))}
      </div>
      <h3 className="section-title">{c.strategy === 'single' ? 'Account' : 'Accounts to use'}</h3>
      <div className="account-pick">
        {ordered.map((a) => {
          const on = ids.includes(a.id)
          const disabled = a.status === 'disabled'
          return (
            <label key={a.id} className={`account-option${on ? ' on' : ''}${disabled ? ' off' : ''}`}>
              <input
                type={c.strategy === 'single' ? 'radio' : 'checkbox'}
                name="acct"
                checked={on}
                disabled={disabled}
                onChange={() => setIds(c.strategy === 'single' ? [a.id] : on ? ids.filter((x) => x !== a.id) : [...ids, a.id])}
              />
              <div className="grow">
                <strong>{a.name}</strong> <span className="muted small">{a.senderEmail}</span>
                <div className="muted small">
                  {a.status !== 'active' ? `${a.status} · ` : ''}today {formatInt(a.usage.today)}/{a.dailyLimit ?? '∞'} · hourly limit {a.hourlyLimit ?? 'none'}
                  {c.strategy === 'weighted' && ` · weight ${a.weight}`}
                </div>
              </div>
              {c.strategy === 'manual' && on && (
                <span className="btn-row tight" onClick={(e) => e.preventDefault()}>
                  <span className="badge tone-accent">#{ids.indexOf(a.id) + 1}</span>
                  <button className="icon-btn" onClick={() => move(a.id, -1)} aria-label="Move up">
                    <ArrowUp size={13} />
                  </button>
                  <button className="icon-btn" onClick={() => move(a.id, 1)} aria-label="Move down">
                    <ArrowDown size={13} />
                  </button>
                </span>
              )}
            </label>
          )
        })}
      </div>
      <p className="muted small">Accounts never send more than the hourly and daily limits you set for them. Rotation is not a way to get around a provider’s limits or terms.</p>
    </>
  )
}

function TestStep({ c, accounts, onSent }: { c: Campaign; accounts: SmtpAccount[]; onSent: () => void }) {
  const selected = accounts.filter((a) => c.config.accountIds.includes(a.id))
  const [to, setTo] = useState(c.testRecipient ?? selected[0]?.senderEmail ?? '')
  const [acct, setAcct] = useState<number>(selected[0]?.id ?? 0)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<SmtpTestResult | null>(null)
  const [err, setErr] = useState<string | null>(null)
  async function send() {
    setBusy(true)
    setRes(null)
    setErr(null)
    try {
      const r = await window.api.campaigns.sendTest(c.id, to, acct)
      setRes(r)
      if (r.ok) onSent()
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <p className="muted">
        Send this exact email to yourself first. If the address belongs to a contact, their details fill the personalisation; otherwise sample data is used. The subject starts with
        [TEST].
      </p>
      <div className="form-grid">
        <Field label="Send test to">
          <input className="input" type="email" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Using account">
          <select className="input" value={acct} onChange={(e) => setAcct(Number(e.target.value))}>
            {selected.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.senderEmail})
              </option>
            ))}
          </select>
        </Field>
      </div>
      <button className="btn btn-primary" onClick={send} disabled={busy || !to || !acct}>
        <Send size={15} /> {busy ? 'Sending…' : 'Send test email'}
      </button>
      {err && <div className="notice tone-danger" style={{ marginTop: 12 }}>{err}</div>}
      {res && (
        <div className={`test-result ${res.ok ? 'ok' : 'fail'}`}>
          {res.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
          <div>
            <div className="toggle-title">{res.ok ? 'Accepted by the SMTP server. Check the inbox.' : 'The test failed'}</div>
            <div className="small">{res.message}</div>
            {res.hint && <div className="small hint">{res.hint}</div>}
          </div>
        </div>
      )}
      {c.testSentAt && !res && (
        <p className="ok small">
          <CheckCircle2 size={14} /> Last test sent to {c.testRecipient} on {formatDateTime(c.testSentAt)}.
        </p>
      )}
    </>
  )
}

function SummaryList({ r }: { r: ReviewSummary }) {
  const c = r.campaign
  const rows: [string, ReactNode][] = [
    ['Total recipients', <strong key="t">{formatInt(r.audience?.sendable ?? 0)}</strong>],
    [
      'Excluded recipients',
      r.audience
        ? `${formatInt(r.audience.members - r.audience.sendable)} (unsubscribed ${r.audience.excluded.unsubscribed}, bounced/complained ${r.audience.excluded.bounced + r.audience.excluded.complained}, pending ${r.audience.excluded.pending}, suppressed ${r.audience.excluded.suppressed})`
        : '—'
    ],
    ['Group', c.groupName ?? '—'],
    ['Template', c.templateName ?? '—'],
    ['Subject', c.subject],
    ['Sender', `${c.senderName} · ${c.config.senderMode === 'account' ? 'each account’s own address' : c.senderEmail}${c.replyTo ? ` · replies to ${c.replyTo}` : ''}`],
    ['SMTP accounts', r.accounts.map((a) => `${a.name} (${a.senderEmail})`).join(', ') || '—'],
    ['Rotation method', STRATEGY_INFO[c.strategy].label],
    ['Sending schedule', c.scheduledAt ? formatDateTime(c.scheduledAt) : 'As soon as possible after confirming'],
    ['Configured rate', c.ratePerHour ? `Up to ${formatInt(c.ratePerHour)} emails per hour` : 'No campaign rate (account limits still apply)'],
    ['Estimated duration', hours(r.capacity.estimatedHours)],
    ['Test email', c.testSentAt ? `Sent to ${c.testRecipient}` : 'Not sent']
  ]
  return (
    <dl className="summary">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Issues({ r }: { r: ReviewSummary }) {
  return (
    <>
      {r.problems.length > 0 && (
        <ul className="issue-list">
          {r.problems.map((p) => (
            <li key={p} className="error">
              <XCircle size={14} /> <span>{p}</span>
            </li>
          ))}
        </ul>
      )}
      {r.warnings.length > 0 && (
        <ul className="issue-list">
          {r.warnings.map((w) => (
            <li key={w} className="warning">
              <AlertTriangle size={14} /> <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
      {r.problems.length === 0 && r.warnings.length === 0 && (
        <p className="ok small">
          <CheckCircle2 size={14} /> Everything looks good.
        </p>
      )}
    </>
  )
}

function ReviewStep({ r }: { r: ReviewSummary }) {
  return (
    <div className="review-grid">
      <SummaryList r={r} />
      <div>
        <h3 className="section-title">Checks</h3>
        <Issues r={r} />
      </div>
    </div>
  )
}

/** Inbox placement test switch: also send to the user's test mailboxes and check inbox vs spam. */
function InboxTestOption({ campaign, recipients }: { campaign: Campaign; recipients: number }) {
  const [on, setOn] = useState(campaign.inboxTest)
  const [seeds, setSeeds] = useState<number | null>(null)
  const [every, setEvery] = useState(0)
  const [action, setAction] = useState<InboxSpamAction>(campaign.inboxSpamAction)
  const toast = useToast()
  useEffect(() => {
    window.api.seeds.list().then((l) => setSeeds(l.filter((s) => s.enabled).length))
    window.api.settings.getAll().then((s) => setEvery(s.inboxRetestEvery >= 100 ? s.inboxRetestEvery : 0))
  }, [])
  if (seeds === null) return null
  const accounts = campaign.config.accountIds.length
  // One round per account at its first email, plus one per `every` emails it sends.
  const rounds = accounts + (every ? Math.floor(recipients / every) : 0)
  const estimate = seeds * rounds
  async function toggle(v: boolean) {
    setOn(v)
    try {
      await window.api.campaigns.update(campaign.id, { inboxTest: v })
    } catch (e) {
      setOn(!v)
      toast('danger', 'Could not change the inbox test', errorMessage(e))
    }
  }
  async function chooseAction(v: InboxSpamAction) {
    const prev = action
    setAction(v)
    try {
      await window.api.campaigns.update(campaign.id, { inboxSpamAction: v })
    } catch (e) {
      setAction(prev)
      toast('danger', 'Could not save the choice', errorMessage(e))
    }
  }
  return (
    <div className="inbox-test-group">
    <label className="permission-box inbox-test-box">
      <input type="checkbox" checked={on && seeds > 0} disabled={seeds === 0} onChange={(e) => toggle(e.target.checked)} />
      <span>
        <Inbox size={15} />{' '}
        {seeds === 0 ? (
          <>Inbox placement test is off: no test mailboxes are set up. Add them under Reports → Test mailboxes to measure inbox vs spam.</>
        ) : (
          <>
            Measure inbox placement: send this email to your {seeds} test mailbox{seeds === 1 ? '' : 'es'} from each account that sends it
            {every ? `, at its first email and again after every ${formatInt(every)} emails` : ''}, and check whether it lands in the inbox or in spam. About{' '}
            {formatInt(estimate)} test emails{recipients ? ` (${((estimate / recipients) * 100).toFixed(estimate / recipients < 0.01 ? 2 : 1)}% of ${formatInt(recipients)})` : ''},
            counted toward the accounts&apos; limits.
          </>
        )}
      </span>
    </label>
    {(
      <label className="field spam-action">
        <span>If an account keeps landing in spam or failing</span>
        <select className="input" value={action} onChange={(e) => chooseAction(e.target.value as InboxSpamAction)}>
          <option value="alert">Alert me, and I decide whether to pause it</option>
          <option value="remove_account">Alert me and stop using it in this campaign automatically</option>
        </select>
        <em className="field-hint">
          An alert appears on the Dashboard, Sending Queue and Reports when an account lands in spam in 2 inbox tests in a row, or 100 sending attempts
          in a row fail.{' '}
          {action === 'remove_account'
            ? accounts > 1
              ? 'The account is then taken out of this campaign (it stays active for other campaigns); if it is the last one left, the campaign pauses.'
              : 'This campaign uses one account, so the campaign pauses instead.'
            : 'You can stop using it in this campaign, disable it everywhere, or keep sending.'}
          {!every && on && seeds > 0 && ' Repeat inbox tests are off (Settings), so the spam check needs a second test that will not happen; only the failure check applies.'}
        </em>
      </label>
    )}
    </div>
  )
}

function ConfirmStep({ r, onLaunched }: { r: ReviewSummary; onLaunched: (c: Campaign) => void }) {
  const [ok, setOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const c = r.campaign
  const blocked = r.problems.length > 0
  const label = useMemo(() => (c.scheduledAt ? `Schedule for ${formatDateTime(c.scheduledAt)}` : 'Confirm and start sending'), [c.scheduledAt])
  async function go() {
    setBusy(true)
    try {
      const launched = await window.api.campaigns.launch(c.id)
      toast('success', 'Campaign confirmed', `${formatInt(launched.totalRecipients)} recipients queued`)
      onLaunched(launched)
    } catch (e) {
      toast('danger', 'Could not start the campaign', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SummaryList r={r} />
      <Issues r={r} />
      <InboxTestOption campaign={c} recipients={r.audience?.sendable ?? 0} />
      <label className="permission-box">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} disabled={blocked} />
        <span>
          <ShieldCheck size={15} /> I have checked the test email, and everyone in this group has given permission (or another valid legal basis) to receive it.
        </span>
      </label>
      <div className="btn-row">
        <button className="btn btn-primary" onClick={go} disabled={!ok || blocked || busy}>
          <Rocket size={15} /> {busy ? 'Starting…' : label}
        </button>
      </div>
    </>
  )
}

function Field({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`field${wide ? ' wide' : ''}`}>
      <span>{label}</span>
      {children}
      {hint && <em className="field-hint">{hint}</em>}
    </label>
  )
}

function Stat({ label, value, tone = 'neutral' }: { label: string; value: number; tone?: string }) {
  return (
    <div className={`mini-stat tone-${tone}`}>
      <div className="mini-value">{formatInt(value)}</div>
      <div className="mini-label">{label}</div>
    </div>
  )
}
