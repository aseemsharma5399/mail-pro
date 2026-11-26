import { useCallback, useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, Bug, Database, FileUp, Gauge, Megaphone, MousePointerClick, Power, RefreshCw, Send, Trash2 } from 'lucide-react'
import type { UsageAnalytics as Usage, UsageRange } from '@shared/reports'
import { Card, ChartEmpty, StatCard } from '../../components/Card'
import { ConfirmDialog } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { useChartColors } from '../../hooks/useChartColors'
import { chartStyle } from '../../lib/chartStyle'
import { formatBytes, formatDate, formatInt, percent, shortDay, shortMonth } from '../../lib/format'
import { NAV_ITEMS } from '../../lib/nav'
import { InboxHero, PlacementBar, rateText, rateTone } from '../../components/InboxPlacement'
import { SeedMailboxesDrawer } from '../inbox/SeedMailboxes'

const RANGES: { id: UsageRange; label: string }[] = [
  { id: 7, label: '7 days' },
  { id: 30, label: '30 days' },
  { id: 90, label: '90 days' },
  { id: 365, label: '12 months' }
]
const RANGE_KEY = 'msp.usageRange'
const pageLabel = (id: string) => NAV_ITEMS.find((n) => n.id === id)?.label ?? id

function initialRange(): UsageRange {
  try {
    const v = Number(localStorage.getItem(RANGE_KEY))
    if (RANGES.some((r) => r.id === v)) return v as UsageRange
  } catch {
    // ignore
  }
  return 30
}

export function UsageAnalytics({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [range, setRange] = useState<UsageRange>(initialRange)
  const [data, setData] = useState<Usage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [busy, setBusy] = useState(false)
  const [seedsOpen, setSeedsOpen] = useState(false)
  const toast = useToast()
  const c = useChartColors()
  const s = chartStyle(c)

  const load = useCallback(async () => {
    try {
      setData(await window.api.usage.get(range))
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [range])
  useEffect(() => {
    load()
    try {
      localStorage.setItem(RANGE_KEY, String(range))
    } catch {
      // ignore
    }
  }, [load, range])

  async function clear() {
    setBusy(true)
    try {
      const r = await window.api.usage.clear()
      toast('success', `Deleted ${formatInt(r.deleted)} usage events`, 'Sending history and campaign reports were not touched.')
      setConfirmClear(false)
      load()
    } catch (err) {
      toast('danger', 'Could not clear usage data', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (error && !data) return <Card title="Could not load usage analytics"><p className="muted">{error}</p><button className="btn" onClick={load}>Retry</button></Card>
  if (!data) return <div className="loading">Loading usage analytics…</div>

  const daily = data.rangeDays === 365 ? null : data.daily
  const hasDaily = data.daily.some((d) => d.accepted + d.failed + d.launches > 0)
  const hasMonthly = data.monthly.some((m) => m.accepted + m.failed + m.campaigns > 0)
  const e = data.emails
  const totalPageViews = data.app.pageViews.reduce((a, p) => a + p.views, 0)

  return (
    <div className="page usage">
      <div className="page-actions">
        <div className="segmented">
          {RANGES.map((r) => (
            <button key={r.id} className={range === r.id ? 'active' : ''} onClick={() => setRange(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
        <span className="grow" />
        <span className="muted small">
          Stored only on this PC{data.trackingSince ? ` · usage events recorded since ${formatDate(data.trackingSince)}` : ''}
        </span>
        <button className="btn btn-ghost" onClick={load}>
          <RefreshCw size={15} /> Refresh
        </button>
        <button className="btn btn-ghost" onClick={() => setConfirmClear(true)}>
          <Trash2 size={15} /> Clear usage data
        </button>
      </div>

      {!data.localAnalyticsEnabled && (
        <div className="notice tone-warning report-note">
          <AlertTriangle size={16} />
          <span>
            Local usage analytics is off, so launches, page views and app errors are not being recorded. Campaign, email,
            account and import figures still come from your sending history.{' '}
            <button className="link-plain link-accent" onClick={onOpenSettings}>
              Turn it on in Settings
            </button>
          </span>
        </div>
      )}

      <InboxHero
        counts={data.placement.counts}
        seedMailboxes={data.placement.seedMailboxes}
        scope={RANGES.find((r) => r.id === range)?.label ?? ''}
        onManage={() => setSeedsOpen(true)}
      />
      {data.placement.byAccount.length > 0 && (
        <Card title="Inbox placement by sending account" subtitle="Test copies in this period. Lower the weight of, or stop using, accounts that land in spam.">
          <table className="table">
            <thead>
              <tr>
                <th>Account</th>
                <th className="num">Inbox rate</th>
                <th className="num">Inbox</th>
                <th className="num">Spam</th>
                <th className="num">Other folder</th>
                <th className="num">Not delivered</th>
                <th style={{ width: '28%' }} />
              </tr>
            </thead>
            <tbody>
              {data.placement.byAccount.map((a) => (
                <tr key={a.accountId ?? a.name}>
                  <td>{a.name}</td>
                  <td className="num">
                    <strong className={`tone-text-${rateTone(a.counts)}`}>{rateText(a.counts)}</strong>
                  </td>
                  <td className="num">{formatInt(a.counts.inbox)}</td>
                  <td className="num">{formatInt(a.counts.spam)}</td>
                  <td className="num">{formatInt(a.counts.other)}</td>
                  <td className="num">{formatInt(a.counts.notFound)}</td>
                  <td>
                    <PlacementBar c={a.counts} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {seedsOpen && <SeedMailboxesDrawer onClose={() => setSeedsOpen(false)} onChanged={load} />}

      <div className="stats-grid">
        <StatCard label="App launches" value={formatInt(data.app.launches)} hint={data.app.avgStartupMs != null ? `Average start-up ${formatInt(data.app.avgStartupMs)} ms` : undefined} icon={Power} tone="accent" />
        <StatCard label="Campaigns launched" value={formatInt(data.campaigns.launched)} hint={`${formatInt(data.campaigns.created)} created · ${formatInt(data.campaigns.completed)} completed`} icon={Megaphone} tone="info" />
        <StatCard label="Emails processed" value={formatInt(e.accepted + e.failedAttempts)} hint={`${formatInt(e.accepted)} SMTP accepted · ${percent(e.accepted, e.accepted + e.failedAttempts)}`} icon={Send} tone="success" />
        <StatCard label="Failed attempts" value={formatInt(e.failedAttempts)} hint={`${formatInt(e.bounced)} known bounces`} icon={AlertTriangle} tone="danger" />
        <StatCard label="Contact imports" value={formatInt(data.imports.files)} hint={`${formatInt(data.imports.created)} new · ${formatInt(data.imports.updated)} updated`} icon={FileUp} tone="neutral" />
        <StatCard label="App errors" value={formatInt(data.app.appErrors)} hint={`${formatInt(data.app.crashes)} window crashes`} icon={Bug} tone={data.app.appErrors + data.app.crashes > 0 ? 'warning' : 'neutral'} />
        <StatCard label="Page views" value={formatInt(totalPageViews)} icon={MousePointerClick} tone="neutral" />
        <StatCard label="Database size" value={formatBytes(data.databaseSizeBytes)} hint={`${formatInt(data.app.backups)} backups in this period`} icon={Database} tone="neutral" />
      </div>

      <div className="grid-2">
        {daily ? (
          <Card title="Daily usage" subtitle="SMTP attempts and app launches per day">
            <div className="chart">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={daily} margin={{ top: 8, right: 0, left: -18, bottom: 0 }}>
                  <CartesianGrid stroke={c.grid} vertical={false} />
                  <XAxis dataKey="date" tickFormatter={shortDay} {...s.axis} interval="preserveStartEnd" minTickGap={18} />
                  <YAxis yAxisId="mail" allowDecimals={false} {...s.axis} />
                  <YAxis yAxisId="launch" orientation="right" allowDecimals={false} {...s.axis} width={28} />
                  {hasDaily && <Tooltip {...s.tooltip} labelFormatter={(v) => shortDay(String(v))} cursor={{ fill: c.grid }} />}
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: c.axis }} />
                  <Bar isAnimationActive={false} yAxisId="mail" dataKey="accepted" name="SMTP accepted" stackId="m" fill={c.success} />
                  <Bar isAnimationActive={false} yAxisId="mail" dataKey="failed" name="Failed attempts" stackId="m" fill={c.danger} radius={[3, 3, 0, 0]} />
                  <Line isAnimationActive={false} yAxisId="launch" type="monotone" dataKey="launches" name="App launches (right axis)" stroke={c.accent} strokeWidth={2} dot={false} />
                </ComposedChart>
              </ResponsiveContainer>
              {!hasDaily && <ChartEmpty message="No activity in this period" />}
            </div>
          </Card>
        ) : null}
        <Card title="Monthly usage" subtitle="Last 12 months · SMTP attempts and campaigns launched">
          <div className="chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.monthly} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid stroke={c.grid} vertical={false} />
                <XAxis dataKey="month" tickFormatter={shortMonth} {...s.axis} />
                <YAxis allowDecimals={false} {...s.axis} />
                {hasMonthly && <Tooltip {...s.tooltip} labelFormatter={(v) => shortMonth(String(v))} cursor={{ fill: c.grid }} />}
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: c.axis }} />
                <Bar isAnimationActive={false} dataKey="accepted" name="SMTP accepted" stackId="a" fill={c.accent} />
                <Bar isAnimationActive={false} dataKey="failed" name="Failed attempts" stackId="a" fill={c.danger} radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            {!hasMonthly && <ChartEmpty message="No sending in the last 12 months" />}
          </div>
        </Card>
        {!daily && (
          <Card title="Campaigns per month" subtitle="Launched campaigns">
            <div className="chart">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.monthly} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid stroke={c.grid} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={shortMonth} {...s.axis} />
                  <YAxis allowDecimals={false} {...s.axis} />
                  {hasMonthly && <Tooltip {...s.tooltip} labelFormatter={(v) => shortMonth(String(v))} cursor={{ fill: c.grid }} />}
                  <Bar isAnimationActive={false} dataKey="campaigns" name="Campaigns launched" fill={c.info} radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
              {!hasMonthly && <ChartEmpty message="No campaigns in the last 12 months" />}
            </div>
          </Card>
        )}
      </div>

      <div className="grid-2">
        <Card title="SMTP account performance" subtitle="Attempts in this period">
          {data.accounts.length === 0 ? (
            <div className="table-empty"><span>No sending in this period.</span></div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">Accepted</th>
                  <th className="num">Failed attempts</th>
                  <th className="num">Success rate</th>
                  <th className="num">Bounces</th>
                </tr>
              </thead>
              <tbody>
                {data.accounts.map((a) => (
                  <tr key={a.id ?? a.name}>
                    <td>
                      {a.name} {a.provider && <span className="muted small">· {a.provider}</span>}
                    </td>
                    <td className="num">{formatInt(a.accepted)}</td>
                    <td className="num">{formatInt(a.failedAttempts)}</td>
                    <td className="num">{percent(a.accepted, a.accepted + a.failedAttempts)}</td>
                    <td className="num">{formatInt(a.bounced)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Template usage" subtitle={`Templates used by launched campaigns · ${formatInt(data.templatesSaved.designer)} designer and ${formatInt(data.templatesSaved.html)} HTML saves`}>
          {data.templates.length === 0 ? (
            <div className="table-empty"><span>No campaigns launched in this period.</span></div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Template</th>
                  <th className="num">Campaigns</th>
                  <th className="num">Recipients</th>
                </tr>
              </thead>
              <tbody>
                {data.templates.map((t) => (
                  <tr key={t.name}>
                    <td>{t.name}</td>
                    <td className="num">{formatInt(t.campaigns)}</td>
                    <td className="num">{formatInt(t.recipients)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Sending errors" subtitle="Failed SMTP attempts by reason">
          {data.errors.sending.length === 0 ? (
            <div className="table-empty"><span>No failed attempts in this period.</span></div>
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
                {data.errors.sending.map((x) => (
                  <tr key={x.code}>
                    <td>{x.label}</td>
                    <td className="num">{formatInt(x.count)}</td>
                    <td className="error-cell muted small" title={x.example ?? ''}>{x.example ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Feature use" subtitle="Page views and app errors in this period">
          {data.app.pageViews.length === 0 && data.errors.app.length === 0 ? (
            <div className="table-empty">
              <Gauge size={20} />
              <span>{data.localAnalyticsEnabled ? 'Nothing recorded in this period.' : 'Local usage analytics is off.'}</span>
            </div>
          ) : (
            <ul className="queue-list usage-list">
              {data.app.pageViews.map((p) => (
                <li key={p.page}>
                  <span className="queue-label">{pageLabel(p.page)}</span>
                  <span className="queue-bar">
                    <span className="fill-processing" style={{ width: `${(p.views / Math.max(1, data.app.pageViews[0].views)) * 100}%` }} />
                  </span>
                  <span className="queue-count">{formatInt(p.views)}</span>
                </li>
              ))}
              {data.errors.app.map((x) => (
                <li key={`err-${x.channel}`}>
                  <span className="queue-label warn-text">Error · {x.channel}</span>
                  <span className="queue-bar">
                    <span className="fill-failed" style={{ width: '100%' }} />
                  </span>
                  <span className="queue-count">{formatInt(x.count)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {confirmClear && (
        <ConfirmDialog
          title="Clear usage data?"
          message="This permanently deletes the locally recorded launches, page views and app error counts. Sending history, campaign reports and contacts are not affected. This cannot be undone."
          confirmLabel="Delete usage data"
          danger
          busy={busy}
          onConfirm={clear}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </div>
  )
}
