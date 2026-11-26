import { useEffect, useState } from 'react'
import { ArchiveRestore, Database, Eye, FolderOpen, KeyRound, Monitor, Moon, RotateCcw, ScrollText, Send, ShieldCheck, Sun } from 'lucide-react'
import type { AppInfo, AppSettings, BackupInspection, LicenseStatus, ThemeSetting } from '@shared/types'
import type { TemplateSummary } from '@shared/templates'
import { Card } from '../components/Card'
import { Modal } from '../components/Overlay'
import type { TelemetryStatus } from '@shared/reports'
import { useTheme } from '../hooks/useTheme'
import { formatBytes, formatDateTime } from '../lib/format'

const THEMES: { id: ThemeSetting; label: string; icon: typeof Sun }[] = [
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'system', label: 'System', icon: Monitor }
]

export function SettingsPage() {
  const { setting, setTheme } = useTheme()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [license, setLicense] = useState<LicenseStatus | null>(null)
  const [templates, setTemplates] = useState<TemplateSummary[]>([])
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [telemetry, setTelemetry] = useState<TelemetryStatus | null>(null)
  const [payload, setPayload] = useState<string | null>(null)
  const [restore, setRestore] = useState<BackupInspection | null>(null)
  const [restoring, setRestoring] = useState(false)
  async function chooseRestore() {
    setNotice(null)
    try {
      const info = await window.api.db.chooseRestore()
      if (info) setRestore(info)
    } catch (err) {
      setNotice({ tone: 'danger', text: (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
    }
  }
  async function confirmRestore() {
    if (!restore) return
    setRestoring(true)
    try {
      await window.api.db.restore(restore.path)
      // The app restarts by itself in a moment.
    } catch (err) {
      setRestoring(false)
      setRestore(null)
      setNotice({ tone: 'danger', text: (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
    }
  }
  const refreshTelemetry = () => window.api.telemetry.status().then(setTelemetry).catch(() => undefined)
  async function previewTelemetry() {
    try {
      setPayload(JSON.stringify(await window.api.telemetry.preview(), null, 2))
    } catch (err) {
      setNotice({ tone: 'danger', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const refreshInfo = () => window.api.app.getInfo().then(setInfo)

  useEffect(() => {
    window.api.settings.getAll().then(setSettings)
    window.api.license.getStatus().then(setLicense)
    window.api.templates.list().then(setTemplates)
    refreshInfo()
    refreshTelemetry()
  }, [])

  async function update<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    try {
      setSettings(await window.api.settings.set(key, value))
    } catch (err) {
      setNotice({ tone: 'danger', text: err instanceof Error ? err.message : String(err) })
    }
  }

  async function backup() {
    setBusy(true)
    setNotice(null)
    try {
      const r = await window.api.db.backup()
      if (!r.canceled) setNotice({ tone: 'success', text: `Backup saved to ${r.path} (${formatBytes(r.sizeBytes ?? 0)}${r.images ? `, including ${r.images} template images` : ''})` })
    } catch (err) {
      setNotice({ tone: 'danger', text: `Backup failed: ${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setBusy(false)
      refreshInfo()
    }
  }

  async function openFolder(which: 'data' | 'logs') {
    try {
      await window.api.app.openFolder(which)
    } catch (err) {
      setNotice({ tone: 'danger', text: err instanceof Error ? err.message : String(err) })
    }
  }

  if (!settings) return <div className="loading">Loading settings…</div>

  return (
    <div className="page settings">
      {notice && <div className={`notice tone-${notice.tone}`}>{notice.text}</div>}

      <div className="grid-2">
        <Card title="Appearance" subtitle="Choose how Mail Studio Pro looks">
          <div className="segmented">
            {THEMES.map((t) => {
              const Icon = t.icon
              return (
                <button key={t.id} className={setting === t.id ? 'active' : ''} onClick={() => setTheme(t.id)}>
                  <Icon size={15} /> {t.label}
                </button>
              )
            })}
          </div>
        </Card>

        <Card title="Privacy & analytics" subtitle="What the app records">
          <label className="toggle-row">
            <div>
              <div className="toggle-title">Local usage analytics</div>
              <div className="muted small">Stored only in your local database and shown in Usage Analytics.</div>
            </div>
            <input
              type="checkbox"
              className="switch"
              checked={settings.localAnalyticsEnabled}
              onChange={(e) => update('localAnalyticsEnabled', e.target.checked)}
            />
          </label>
          <label className="toggle-row">
            <div>
              <div className="toggle-title">Anonymous cloud telemetry</div>
              <div className="muted small">
                Off by default. At most once a day it would send the app and Windows version, feature-use counts, volume
                ranges and error categories, under a random id. Never passwords, email addresses, contacts, subjects,
                email content or names.
              </div>
            </div>
            <input
              type="checkbox"
              className="switch"
              checked={settings.cloudTelemetryEnabled}
              onChange={async (e) => {
                await update('cloudTelemetryEnabled', e.target.checked)
                refreshTelemetry()
              }}
            />
          </label>
          {telemetry && (
            <div className="telemetry-status muted">
              {telemetry.configured
                ? telemetry.enabled
                  ? `Sending to ${telemetry.endpointHost}. ${telemetry.lastSentAt ? `Last report ${new Date(telemetry.lastSentAt).toLocaleString()}.` : 'No report sent yet.'}${telemetry.lastError ? ` Last attempt failed: ${telemetry.lastError}` : ''}`
                  : `Off. Reports would go to ${telemetry.endpointHost}.`
                : 'No telemetry server is set up in this version, so nothing is sent even when this is on.'}
            </div>
          )}
          <div className="btn-row">
            <button className="btn btn-sm" onClick={previewTelemetry}>
              <Eye size={14} /> See what would be sent
            </button>
            <button
              className="btn btn-sm btn-ghost"
              onClick={async () => {
                setTelemetry(await window.api.telemetry.resetId())
                setNotice({ tone: 'success', text: 'A new anonymous id was created.' })
              }}
            >
              <RotateCcw size={14} /> New anonymous id
            </button>
            {telemetry?.configured && telemetry.enabled && (
              <button
                className="btn btn-sm btn-ghost"
                onClick={async () => setTelemetry(await window.api.telemetry.sendNow())}
              >
                <Send size={14} /> Send now
              </button>
            )}
          </div>
        </Card>
        {restore && (
          <Modal
            title="Restore this backup?"
            onClose={() => !restoring && setRestore(null)}
            width={520}
            footer={
              <>
                <button className="btn" onClick={() => setRestore(null)} disabled={restoring}>
                  Cancel
                </button>
                <button className="btn btn-danger" onClick={confirmRestore} disabled={restoring}>
                  {restoring ? 'Restarting…' : 'Restore and restart'}
                </button>
              </>
            }
          >
            <div className="kv restore-summary">
              <span>File</span>
              <span>{restore.fileName} ({formatBytes(restore.sizeBytes)})</span>
              <span>Last activity</span>
              <span>{restore.lastActivity ? formatDateTime(restore.lastActivity) : '—'}</span>
              <span>Contents</span>
              <span>
                {restore.contacts.toLocaleString()} contacts, {restore.groups} groups, {restore.templates} templates, {restore.campaigns} campaigns,{' '}
                {restore.smtpAccounts} SMTP accounts{restore.images ? `, ${restore.images} images` : ''}
              </span>
            </div>
            <ul className="restore-warnings">
              <li>Everything currently in the app is replaced by this backup. Your current data is first saved as a safety copy in the data folder.</li>
              <li>The app restarts to finish. Emails being sent right now are allowed to finish first.</li>
              {restore.activeCampaigns > 0 && (
                <li>
                  {restore.activeCampaigns} campaign(s) were running or scheduled in this backup. They are restored as paused, because people
                  emailed after the backup was made could get the email again.
                </li>
              )}
              {restore.needsUpgrade && <li>This backup is from an older version and is upgraded automatically.</li>}
              <li>If the backup came from another PC or Windows user, re-enter the SMTP passwords afterwards.</li>
            </ul>
          </Modal>
        )}
        {payload && (
          <Modal title="Anonymous telemetry report" onClose={() => setPayload(null)} width={620}>
            <p className="muted small">
              This is the complete report, built from your data right now. It contains no addresses, names, subjects or
              content. {telemetry?.configured ? '' : 'No server is set up, so it is not sent anywhere.'}
            </p>
            <pre className="payload-preview">{payload}</pre>
          </Modal>
        )}
      </div>

      <div className="grid-2">
        <Card title="Sending defaults" subtitle="Used to pre-fill new campaigns">
          <div className="form-grid">
            <label>
              <span>Default sender name</span>
              <input
                className="input"
                defaultValue={settings.defaultSenderName}
                placeholder="e.g. Acme Newsletter"
                onBlur={(e) => update('defaultSenderName', e.target.value.trim())}
              />
            </label>
            <label>
              <span>Default sender email</span>
              <input
                className="input"
                type="email"
                defaultValue={settings.defaultSenderEmail}
                placeholder="news@example.com"
                onBlur={(e) => update('defaultSenderEmail', e.target.value.trim())}
              />
            </label>
            <label>
              <span>Default rotation strategy</span>
              <select
                className="input"
                value={settings.defaultStrategy}
                onChange={(e) => update('defaultStrategy', e.target.value as AppSettings['defaultStrategy'])}
              >
                <option value="round_robin">Round robin</option>
                <option value="weighted">Weighted allocation</option>
                <option value="manual">Manual account selection</option>
                <option value="single">Single account</option>
              </select>
            </label>
            <label>
              <span>Messages sent at the same time (1–5)</span>
              <select className="input" value={settings.maxConcurrentSends} onChange={(e) => update('maxConcurrentSends', Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 2 ? '(recommended)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Default sending rate (emails / hour)</span>
              <input
                className="input"
                type="number"
                min={1}
                max={10000}
                defaultValue={settings.defaultRatePerHour}
                onBlur={(e) => {
                  const n = Math.round(Number(e.target.value))
                  if (Number.isFinite(n) && n >= 1) update('defaultRatePerHour', n)
                }}
              />
            </label>
            <label>
              <span>Repeat the inbox test every … emails per account</span>
              <input
                className="input"
                type="number"
                min={0}
                max={100000}
                step={100}
                defaultValue={settings.inboxRetestEvery}
                onBlur={(e) => {
                  const n = Math.round(Number(e.target.value))
                  if (Number.isFinite(n)) update('inboxRetestEvery', n)
                }}
              />
              <em className="field-hint">
                0 = test only at each account&apos;s first email. Cost ≈ test mailboxes × (accounts + emails ÷ this number): with 3 test mailboxes, 2
                accounts and 10,000 emails at 2,000, about 21 test emails (0.2%). Applies to campaigns confirmed after the change.
              </em>
            </label>
          </div>
          <label className="field">
            <span>Default template for new campaigns</span>
            <select className="input" value={settings.defaultTemplateId} onChange={(e) => update('defaultTemplateId', Number(e.target.value))}>
              <option value={0}>None</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </Card>

        <Card title="Data" subtitle="Everything is stored locally on this PC">
          <div className="kv">
            <span>Database</span>
            <code title={info?.databasePath}>{info?.databasePath}</code>
            <span>Size</span>
            <span>{info ? formatBytes(info.databaseSizeBytes) : '—'}</span>
            <span>Schema version</span>
            <span>v{info?.schemaVersion}</span>
          </div>
          <div className="btn-row">
            <button className="btn btn-primary" onClick={backup} disabled={busy}>
              <Database size={15} /> {busy ? 'Backing up…' : 'Back up database'}
            </button>
            <button className="btn" onClick={chooseRestore} disabled={busy || restoring}>
              <ArchiveRestore size={15} /> Restore from backup…
            </button>
            <button className="btn btn-ghost" onClick={() => openFolder('data')}>
              <FolderOpen size={15} /> Open data folder
            </button>
          </div>
          <p className="muted small">
            A backup is a single file with all contacts, groups, templates (including images), campaigns, reports and
            settings. Saved SMTP passwords can only be read on this PC by this Windows user.
          </p>
        </Card>
      </div>

      <Card title="Unsubscribe & compliance" subtitle="Used in every campaign email">
        <div className="form-grid">
          <label className="field">
            <span>How people unsubscribe</span>
            <select className="input" value={settings.unsubscribeMethod} onChange={(e) => update('unsubscribeMethod', e.target.value as AppSettings['unsubscribeMethod'])}>
              <option value="mailto">They email an unsubscribe request to me</option>
              <option value="url">They use an unsubscribe page on my website</option>
            </select>
          </label>
          {settings.unsubscribeMethod === 'mailto' ? (
            <label className="field">
              <span>Send unsubscribe requests to</span>
              <input className="input" type="email" defaultValue={settings.unsubscribeEmail} placeholder="Leave blank to use the sending account's address" onBlur={(e) => update('unsubscribeEmail', e.target.value.trim())} />
            </label>
          ) : (
            <label className="field">
              <span>Unsubscribe page URL</span>
              <input className="input" defaultValue={settings.unsubscribeUrl} placeholder="https://example.com/unsubscribe?email={{email}}" onBlur={(e) => update('unsubscribeUrl', e.target.value.trim())} />
            </label>
          )}
          <label className="field wide">
            <span>Company postal address ({'{{company_address}}'})</span>
            <input className="input" defaultValue={settings.companyAddress} placeholder="Required in marketing email by some laws, e.g. the US CAN-SPAM Act" onBlur={(e) => update('companyAddress', e.target.value.trim())} />
          </label>
        </div>
        <p className="muted small">
          {settings.unsubscribeMethod === 'mailto'
            ? 'Every email gets an unsubscribe link and a List-Unsubscribe header that open an email to this address. Add those people to the suppression list promptly (most laws require within 10 days or less).'
            : 'Use {{email}}, {{contact_id}} or {{campaign_id}} in the URL. An https page also enables Gmail/Yahoo one-click unsubscribe; your page must accept a POST request. Add people who unsubscribe to the suppression list.'}
        </p>
      </Card>

      <div className="grid-2">
        <Card title="Diagnostics" subtitle="Useful when reporting a problem">
          <div className="kv">
            <span>Version</span>
            <span>{info?.version}</span>
            <span>Electron</span>
            <span>{info?.electron}</span>
            <span>Chromium</span>
            <span>{info?.chrome}</span>
            <span>Node.js</span>
            <span>{info?.node}</span>
            <span>Windows</span>
            <span>
              {info?.osRelease} ({info?.arch})
            </span>
            <span>Logs</span>
            <code title={info?.logDirectory}>{info?.logDirectory}</code>
          </div>
          <div className="btn-row">
            <button className="btn" onClick={() => openFolder('logs')}>
              <ScrollText size={15} /> Open logs folder
            </button>
          </div>
        </Card>

        <Card title="Licence" subtitle={license?.enforced ? 'Signed in with your licence key' : 'Licence sign-in is off in this development build'}>
          {license && (
            <>
              <div className="license-state">
                <ShieldCheck size={18} />
                <div>
                  <div className="toggle-title">
                    {!license.enforced ? 'Development mode' : license.locked ? 'Locked' : license.label ?? 'Licensed'}
                  </div>
                  <div className="muted small">
                    {!license.enforced
                      ? license.message
                      : license.locked
                        ? license.message
                        : `${license.offline ? 'Signed in offline' : 'Signed in'} until ${license.sessionExpiresAt ? formatDateTime(license.sessionExpiresAt) : '—'}, or until you close the app. You will be asked for your key again after that.`}
                  </div>
                </div>
              </div>
              <div className="kv">
                {license.enforced && (
                  <>
                    <span>Licence</span>
                    <span>{license.label ?? '—'} · one PC</span>
                    <span>End date</span>
                    <span>{license.endDate ?? 'None'}</span>
                    <span>This PC</span>
                    <span>{license.pcName || '—'}</span>
                  </>
                )}
                <span>Installation ID</span>
                <code>{license.installationId}</code>
              </div>
              {license.enforced && !license.locked && (
                <div className="btn-row">
                  <button className="btn" onClick={() => window.api.license.signOut().then(setLicense)}>
                    <KeyRound size={15} /> Lock now
                  </button>
                </div>
              )}
              <p className="muted small">
                Your contacts, SMTP accounts and campaigns are never tied to the licence: they stay on this PC and can always be exported.
              </p>
            </>
          )}
        </Card>
      </div>
    </div>
  )
}
