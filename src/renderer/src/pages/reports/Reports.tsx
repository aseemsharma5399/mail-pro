import { useCallback, useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ArrowLeft, CheckCircle2, Clock, Download, FileBarChart, HelpCircle, Inbox, RefreshCw, Undo2, UserMinus, XCircle } from 'lucide-react'
import type { CampaignReport, ReportsOverview } from '@shared/reports'
import { STRATEGY_INFO } from '@shared/campaigns'
import { Card, ChartEmpty, StatCard, StatusBadge } from '../../components/Card'
import { errorMessage, useToast } from '../../components/Toast'
import { useChartColors } from '../../hooks/useChartColors'
import { chartStyle } from '../../lib/chartStyle'
import { formatDateTime, formatDuration, formatInt, percent } from '../../lib/format'
import { useQueueLive } from '../queue/SendingQueue'
import { InboxHero, rateText, rateTone } from '../../components/InboxPlacement'
import { AccountAlerts } from '../../components/AccountAlerts'
import { SeedMailboxesDrawer } from '../inbox/SeedMailboxes'
import { CampaignPlacementCard } from './CampaignPlacementCard'

const ACCEPTED_NOTE =
  'SMTP accepted means the receiving mail server took the message; it does not tell you inbox or spam. Inbox placement is measured separately on your test mailboxes. Opens and clicks are not tracked.'

function bucketLabel(t: number, unit: CampaignReport['timelineUnit']): string {
  const d = new Date(t)
  if (unit === 'day') return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  if (unit === 'hour') return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: unit === '10s' ? '2-digit' : undefined })
}

export function Reports() {
  const [seedsOpen, setSeedsOpen] = useState(false)
  const [data, setData] = useState<ReportsOverview | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    try {
      setData(await window.api.reports.overview())
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])
  useQueueLive(load, 3000)

  async function exportSummary() {
    setBusy(true)
    try {
      const r = await window.api.reports.exportSummary()
      if (r) toast('success', `Exported ${formatInt(r.rows)} campaigns`, r.path)
    } catch (err) {
      toast('danger', 'Export failed', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (openId != null) return <CampaignReportView id={openId} onBack={() => setOpenId(null)} />
  if (error && !data) return <Card title="Could not load reports"><p className="muted">{error}</p><button className="btn" onClick={load}>Retry</button></Card>
  if (!data) return <div className="loading">Loading reports…</div>

  const t = data.totals
  return (
    <div className="page reports">
      <div className="page-actions">
        <span className="muted small grow">All figures are counted from your local database</span>
        <div className="btn-row">
          <button className="btn btn-ghost" onClick={load}>
            <RefreshCw size={15} /> Refresh
          </button>
          <button className="btn" onClick={exportSummary} disabled={busy || data.campaigns.length === 0}>
            <Download size={15} /> Export summary CSV
          </button>
        </div>
      </div>

      <AccountAlerts onChanged={load} />
      <InboxHero counts={data.placement} seedMailboxes={data.seedMailboxes} scope="all campaigns" onManage={() => setSeedsOpen(true)} />

      <div className="notice tone-info report-note">
        <HelpCircle size={16} /> <span>{ACCEPTED_NOTE}</span>
      </div>

      <div className="stats-grid">
        <StatCard label="Campaigns sent" value={formatInt(t.campaigns)} icon={FileBarChart} tone="accent" />
        <StatCard label="Recipients" value={formatInt(t.recipients)} icon={Inbox} tone="neutral" />
        <StatCard label="SMTP accepted" value={formatInt(t.accepted)} hint={t.recipients ? `${percent(t.accepted, t.recipients)} of recipients` : undefined} icon={CheckCircle2} tone="success" />
        <StatCard label="Failed" value={formatInt(t.failed)} hint="Permanently failed, incl. hard bounces" icon={XCircle} tone="danger" />
        <StatCard label="Known bounces" value={formatInt(t.bounced)} hint="Rejected immediately as non-existent" icon={Undo2} tone="warning" />
        <StatCard label="Needs review" value={formatInt(t.needsReview)} hint="May have been delivered" icon={HelpCircle} tone="warning" />
        <StatCard label="Unsubscribed since" value={formatInt(t.unsubscribedSince)} hint="Recorded in the app after launch" icon={UserMinus} tone="neutral" />
      </div>

      <Card title="Campaign reports" subtitle="Launched campaigns, newest first. Select one for the full report.">
        {data.campaigns.length === 0 ? (
          <div className="table-empty">
            <FileBarChart size={20} />
            <span>No campaign has been launched yet. Reports appear here once one starts sending.</span>
          </div>
        ) : (
          <div className="table-scroll">
            <table className="table selectable report-table">
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th className="num">Inbox placement</th>
                  <th className="num">Recipients</th>
                  <th className="num">SMTP accepted</th>
                  <th className="num">Failed</th>
                  <th className="num">Bounces</th>
                  <th className="num">Review</th>
                  <th className="num">Unsubscribed</th>
                  <th>Sending time</th>
                  <th>Launched</th>
                </tr>
              </thead>
              <tbody>
                {data.campaigns.map((c) => (
                  <tr key={c.id} onClick={() => setOpenId(c.id)}>
                    <td>
                      <button className="link-plain">{c.name}</button>
                    </td>
                    <td>
                      <StatusBadge status={c.status} />
                    </td>
                    <td className="num">
                      {c.placement && c.placement.measured > 0 ? (
                        <>
                          <strong className={`tone-text-${rateTone(c.placement)}`}>{rateText(c.placement)}</strong>{' '}
                          <span className="muted small">
                            {c.placement.inbox}/{c.placement.measured}
                          </span>
                        </>
                      ) : c.placement && c.placement.pending > 0 ? (
                        <span className="muted small">Checking…</span>
                      ) : (
                        <span className="muted small">No test</span>
                      )}
                    </td>
                    <td className="num">{formatInt(c.recipients)}</td>
                    <td className="num">
                      {formatInt(c.accepted)} <span className="muted small">{percent(c.accepted, c.recipients)}</span>
                    </td>
                    <td className="num">{formatInt(c.failed)}</td>
                    <td className="num">{formatInt(c.bounced)}</td>
                    <td className="num">{c.needsReview ? <span className="warn-text">{formatInt(c.needsReview)}</span> : '0'}</td>
                    <td className="num">{formatInt(c.unsubscribedSince)}</td>
                    <td>{c.durationMs == null ? '—' : formatDuration(c.durationMs)}</td>
                    <td>{c.launchedAt ? formatDateTime(c.launchedAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {seedsOpen && <SeedMailboxesDrawer onClose={() => setSeedsOpen(false)} onChanged={load} />}
    </div>
  )
}

function CampaignReportView({ id, onBack }: { id: number; onBack: () => void }) {
  const [r, setR] = useState<CampaignReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const c = useChartColors()
  const s = chartStyle(c)

  const load = useCallback(async () => {
    try {
      setR(await window.api.reports.campaign(id))
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [id])
  useEffect(() => {
    load()
  }, [load])
  useQueueLive(load, 3000)

  async function exportCsv() {
    setBusy(true)
    try {
      const res = await window.api.reports.exportCampaign(id)
      if (res) toast('success', `Exported ${formatInt(res.rows)} recipients`, res.path)
    } catch (err) {
      toast('danger', 'Export failed', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (error && !r) return <Card title="Could not load the report"><p className="muted">{error}</p><button className="btn" onClick={onBack}>Back</button></Card>
  if (!r) return <div className="loading">Loading report…</div>

  const processed = r.accepted + r.failed + r.needsReview
  const timeline = r.timeline.map((p) => ({ ...p, label: bucketLabel(p.t, r.timelineUnit) }))
  const unitText = { '10s': 'per 10 seconds', minute: 'per minute', hour: 'per hour', day: 'per day' }[r.timelineUnit]
  const rate = r.durationMs && r.durationMs > 0 && r.accepted > 0 ? Math.round((r.accepted / r.durationMs) * 3600_000) : null

  return (
    <div className="page reports">
      <div className="page-actions report-head">
        <button className="btn btn-ghost" onClick={onBack}>
          <ArrowLeft size={15} /> All reports
        </button>
        <h2 className="grow">{r.name}</h2>
        <StatusBadge status={r.status} />
        <button className="btn" onClick={exportCsv} disabled={busy}>
          <Download size={15} /> Export recipients CSV
        </button>
      </div>

      <CampaignPlacementCard campaignId={r.id} />

      <div className="notice tone-info report-note">
        <HelpCircle size={16} /> <span>{ACCEPTED_NOTE}</span>
      </div>

      <div className="stats-grid">
        <StatCard label="Recipients" value={formatInt(r.recipients)} hint={r.excludedAtLaunch ? `${formatInt(r.excludedAtLaunch)} excluded at launch` : undefined} icon={Inbox} tone="neutral" />
        <StatCard label="Processed" value={formatInt(processed)} hint={r.remaining ? `${formatInt(r.remaining)} still queued` : r.cancelled ? `${formatInt(r.cancelled)} cancelled` : 'Nothing left in the queue'} icon={Clock} tone="info" />
        <StatCard label="SMTP accepted" value={formatInt(r.accepted)} hint={`${percent(r.accepted, r.recipients)} of recipients · not proof of inbox delivery`} icon={CheckCircle2} tone="success" />
        <StatCard label="Failed" value={formatInt(r.failed)} hint={`${percent(r.failed, r.recipients)} of recipients`} icon={XCircle} tone="danger" />
        <StatCard label="Known bounces" value={formatInt(r.bounced)} hint="Address does not exist (immediate)" icon={Undo2} tone="warning" />
        <StatCard label="Needs review" value={formatInt(r.needsReview)} hint="Connection lost after sending" icon={HelpCircle} tone="warning" />
        <StatCard label="Unsubscribed since" value={formatInt(r.unsubscribedSince)} hint="Recorded in the app after launch" icon={UserMinus} tone="neutral" />
        <StatCard label="Sending time" value={r.durationMs == null ? '—' : formatDuration(r.durationMs)} hint={rate ? `about ${formatInt(rate)} accepted per hour` : undefined} icon={Clock} tone="accent" />
      </div>

      <div className="grid-3-1">
        <Card title="Sending timeline" subtitle={`SMTP attempts ${unitText}, local time`}>
          <div className="chart">
            {timeline.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={timeline} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid stroke={c.grid} vertical={false} />
                  <XAxis dataKey="label" {...s.axis} interval="preserveStartEnd" minTickGap={16} />
                  <YAxis allowDecimals={false} {...s.axis} />
                  <Tooltip {...s.tooltip} cursor={{ fill: c.grid }} />
                  <Bar isAnimationActive={false} dataKey="accepted" name="SMTP accepted" stackId="a" fill={c.success} />
                  <Bar isAnimationActive={false} dataKey="failed" name="Failed attempts" stackId="a" fill={c.danger} radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <ChartEmpty message="No email has been sent for this campaign yet" />
            )}
          </div>
        </Card>
        <Card title="Details">
          <div className="kv">
            <span>Subject</span>
            <span>{r.subject || '—'}</span>
            <span>From</span>
            <span>
              {r.senderName} {r.senderEmail ? `<${r.senderEmail}>` : ''}
            </span>
            <span>Group</span>
            <span>{r.groupName ?? '—'}</span>
            <span>Template</span>
            <span>{r.templateName ?? '—'}</span>
            <span>Rotation</span>
            <span>{STRATEGY_INFO[r.strategy]?.label ?? r.strategy}</span>
            <span>Rate limit</span>
            <span>{r.ratePerHour ? `${formatInt(r.ratePerHour)} per hour` : 'None'}</span>
            <span>Launched</span>
            <span>{r.launchedAt ? formatDateTime(r.launchedAt) : '—'}</span>
            <span>First send</span>
            <span>{r.firstAttemptAt ? formatDateTime(r.firstAttemptAt) : '—'}</span>
            <span>Finished</span>
            <span>{r.completedAt ? formatDateTime(r.completedAt) : r.status === 'running' ? 'Still sending' : '—'}</span>
            <span>SMTP attempts</span>
            <span>{formatInt(r.totalAttempts)}</span>
          </div>
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Sending per account" subtitle="Which SMTP account handled each attempt">
          {r.accounts.length === 0 ? (
            <div className="table-empty">
              <span>No attempts yet.</span>
            </div>
          ) : (
            <>
              <div className="chart chart-short">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={r.accounts} layout="vertical" margin={{ top: 4, right: 12, left: 8, bottom: 0 }}>
                    <CartesianGrid stroke={c.grid} horizontal={false} />
                    <XAxis type="number" allowDecimals={false} {...s.axis} />
                    <YAxis type="category" dataKey="name" width={120} {...s.axis} />
                    <Tooltip {...s.tooltip} cursor={{ fill: c.grid }} />
                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: c.axis }} />
                    <Bar isAnimationActive={false} dataKey="accepted" name="SMTP accepted" stackId="a" fill={c.info} />
                    <Bar isAnimationActive={false} dataKey="failedAttempts" name="Failed attempts" stackId="a" fill={c.danger} radius={[0, 3, 3, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <table className="table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="num">Accepted</th>
                    <th className="num">Share</th>
                    <th className="num">Failed attempts</th>
                    <th className="num">Bounces</th>
                  </tr>
                </thead>
                <tbody>
                  {r.accounts.map((a) => (
                    <tr key={a.accountId ?? a.name}>
                      <td>
                        {a.name} {a.provider && <span className="muted small">· {a.provider}</span>}
                      </td>
                      <td className="num">{formatInt(a.accepted)}</td>
                      <td className="num">{percent(a.accepted, r.accepted)}</td>
                      <td className="num">{formatInt(a.failedAttempts)}</td>
                      <td className="num">{formatInt(a.bounced)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Card>

        <Card title="Failed attempts by reason" subtitle="Includes attempts that were later retried successfully">
          {r.errors.length === 0 ? (
            <div className="table-empty">
              <CheckCircle2 size={20} />
              <span>No failed attempts.</span>
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Reason</th>
                  <th className="num">Attempts</th>
                  <th>Latest server message</th>
                </tr>
              </thead>
              <tbody>
                {r.errors.map((e) => (
                  <tr key={e.code}>
                    <td>{e.label}</td>
                    <td className="num">{formatInt(e.count)}</td>
                    <td className="error-cell muted small" title={e.example ?? ''}>
                      {e.example ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  )
}
