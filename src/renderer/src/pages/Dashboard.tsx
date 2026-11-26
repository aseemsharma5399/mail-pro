import { useCallback, useEffect, useState } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import {
  AlertOctagon,
  CheckCircle2,
  Inbox,
  Megaphone,
  RefreshCw,
  Server,
  Undo2,
  Users,
  UsersRound,
  XCircle,
  ArrowRight
} from 'lucide-react'
import type { DashboardSummary, QueueStatus } from '@shared/types'
import { Card, ChartEmpty, StatCard, StatusBadge } from '../components/Card'
import { useChartColors } from '../hooks/useChartColors'
import { formatDate, formatInt, percent, shortDay, shortMonth } from '../lib/format'
import type { PageId } from '../lib/nav'
import { useQueueLive } from './queue/SendingQueue'
import { InboxHero } from '../components/InboxPlacement'
import { AccountAlerts } from '../components/AccountAlerts'
import { SeedMailboxesDrawer } from './inbox/SeedMailboxes'

const QUEUE_LABELS: Record<QueueStatus, string> = {
  pending: 'Pending',
  processing: 'Processing',
  accepted: 'SMTP accepted',
  failed: 'Failed',
  retryable: 'Retryable',
  permanently_failed: 'Permanently failed',
  cancelled: 'Cancelled'
}

export function Dashboard({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  const [data, setData] = useState<DashboardSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const c = useChartColors()
  const [seedsOpen, setSeedsOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await window.api.dashboard.getSummary())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const timer = setInterval(load, 15000)
    return () => clearInterval(timer)
  }, [load])
  useQueueLive(load, 2000)

  if (error && !data) {
    return (
      <Card title="Could not load dashboard">
        <p className="muted">{error}</p>
        <button className="btn" onClick={load}>
          Retry
        </button>
      </Card>
    )
  }
  if (!data) return <div className="loading">Loading dashboard…</div>

  const t = data.totals
  const hasActivity = data.daily.some((d) => d.accepted + d.failed > 0)
  const hasMonthly = data.monthly.some((d) => d.accepted + d.failed > 0)
  const queueTotal = Object.values(data.queue).reduce((a, b) => a + b, 0)
  const isFresh = t.contacts === 0 && t.smtpAccounts === 0 && data.recentCampaigns.length === 0

  const tooltipStyle = {
    contentStyle: {
      background: c.tooltipBg,
      border: `1px solid ${c.tooltipBorder}`,
      borderRadius: 10,
      color: c.text,
      fontSize: 12
    },
    labelStyle: { color: c.text, fontWeight: 600 },
    itemStyle: { color: c.text }
  }
  const axisProps = {
    stroke: c.axis,
    fontSize: 11,
    tickLine: false,
    axisLine: false
  } as const

  const outcome = [
    { name: 'SMTP accepted', value: t.accepted, color: c.success },
    { name: 'Failed', value: t.failed, color: c.danger },
    { name: 'Known bounces', value: t.bounced, color: c.warning }
  ].filter((d) => d.value > 0)

  const campaignBars = data.recentCampaigns
    .filter((r) => r.accepted + r.failed > 0)
    .map((r) => ({ name: r.name.length > 14 ? r.name.slice(0, 13) + '…' : r.name, accepted: r.accepted, failed: r.failed }))

  return (
    <div className="page dashboard">
      <div className="page-actions">
        <span className="muted small">
          Updated {new Date(data.generatedAt).toLocaleTimeString()} · all figures come from your local database
        </span>
        <button className="btn btn-ghost" onClick={load} disabled={loading}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} /> Refresh
        </button>
      </div>

      {isFresh && (
        <div className="card welcome">
          <div>
            <h2>Welcome to Mail Studio Pro</h2>
            <p className="muted">
              Your workspace is empty. Connect a sending account and import contacts to get started. Statistics
              appear here as soon as real activity happens; nothing is simulated.
            </p>
          </div>
          <div className="welcome-steps">
            <button className="step" onClick={() => onNavigate('smtp')}>
              <Server size={16} /> <span>Connect an SMTP account</span> <ArrowRight size={14} />
            </button>
            <button className="step" onClick={() => onNavigate('contacts')}>
              <Users size={16} /> <span>Import contacts</span> <ArrowRight size={14} />
            </button>
            <button className="step" onClick={() => onNavigate('designer')}>
              <Megaphone size={16} /> <span>Design a template</span> <ArrowRight size={14} />
            </button>
          </div>
        </div>
      )}

      <AccountAlerts onChanged={load} />
      {!isFresh && <InboxHero counts={data.placement} seedMailboxes={data.seedMailboxes} scope="last 30 days" onManage={() => setSeedsOpen(true)} />}
      {seedsOpen && <SeedMailboxesDrawer onClose={() => setSeedsOpen(false)} onChanged={load} />}

      <div className="stats-grid">
        <StatCard label="Total contacts" value={formatInt(t.contacts)} icon={Users} tone="accent" />
        <StatCard label="Contact groups" value={formatInt(t.groups)} icon={UsersRound} tone="info" />
        <StatCard
          label="SMTP accounts"
          value={formatInt(t.smtpAccounts)}
          hint={`${formatInt(t.activeSmtpAccounts)} active`}
          icon={Server}
          tone="info"
        />
        <StatCard label="Active campaigns" value={formatInt(t.activeCampaigns)} hint="Running, scheduled or paused" icon={Megaphone} tone="accent" />
        <StatCard label="Emails processed" value={formatInt(t.processed)} icon={Inbox} tone="neutral" />
        <StatCard
          label="SMTP accepted"
          value={formatInt(t.accepted)}
          hint={
            t.processed > 0
              ? `${percent(t.accepted, t.processed)} of processed · not proof of inbox delivery`
              : 'Accepted by the SMTP server · not proof of inbox delivery'
          }
          icon={CheckCircle2}
          tone="success"
        />
        <StatCard label="Failed" value={formatInt(t.failed)} hint={t.processed > 0 ? `${percent(t.failed, t.processed)} of processed` : undefined} icon={XCircle} tone="danger" />
        <StatCard label="Known bounces" value={formatInt(t.bounced)} icon={Undo2} tone="warning" />
      </div>

      <div className="grid-3-1">
        <Card title="Daily sending activity" subtitle="Last 14 days · SMTP attempts by outcome">
          <div className="chart">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.daily} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="gAccepted" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={c.success} stopOpacity={0.35} />
                    <stop offset="100%" stopColor={c.success} stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="gFailed" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={c.danger} stopOpacity={0.3} />
                    <stop offset="100%" stopColor={c.danger} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={c.grid} vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDay} {...axisProps} interval="preserveStartEnd" />
                <YAxis allowDecimals={false} {...axisProps} />
                {hasActivity && <Tooltip {...tooltipStyle} labelFormatter={(v) => shortDay(String(v))} />}
                <Area isAnimationActive={false} type="monotone" dataKey="accepted" name="SMTP accepted" stroke={c.success} fill="url(#gAccepted)" strokeWidth={2} activeDot={hasActivity ? undefined : false} />
                <Area isAnimationActive={false} type="monotone" dataKey="failed" name="Failed" stroke={c.danger} fill="url(#gFailed)" strokeWidth={2} activeDot={hasActivity ? undefined : false} />
              </AreaChart>
            </ResponsiveContainer>
            {!hasActivity && <ChartEmpty message="No sending activity in the last 14 days" />}
          </div>
        </Card>

        <Card title="Success vs failure" subtitle="All time">
          <div className="chart">
            {outcome.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie isAnimationActive={false} data={outcome} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="82%" paddingAngle={2} stroke="none">
                    {outcome.map((d) => (
                      <Cell key={d.name} fill={d.color} />
                    ))}
                  </Pie>
                  <Tooltip {...tooltipStyle} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: c.axis }} />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <ChartEmpty message="No emails processed yet" />
            )}
          </div>
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Monthly sending activity" subtitle="Last 12 months">
          <div className="chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.monthly} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid stroke={c.grid} vertical={false} />
                <XAxis dataKey="month" tickFormatter={shortMonth} {...axisProps} />
                <YAxis allowDecimals={false} {...axisProps} />
                {hasMonthly && (
                  <Tooltip {...tooltipStyle} labelFormatter={(v) => shortMonth(String(v))} cursor={{ fill: c.grid }} />
                )}
                <Bar isAnimationActive={false} dataKey="accepted" name="SMTP accepted" stackId="a" fill={c.accent} radius={[0, 0, 0, 0]} />
                <Bar isAnimationActive={false} dataKey="failed" name="Failed" stackId="a" fill={c.danger} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            {!hasMonthly && <ChartEmpty message="No monthly activity yet" />}
          </div>
        </Card>

        <Card title="SMTP account usage" subtitle="Accepted and failed per account, all time">
          <div className="chart">
            {data.accounts.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.accounts} layout="vertical" margin={{ top: 4, right: 12, left: 8, bottom: 0 }}>
                  <CartesianGrid stroke={c.grid} horizontal={false} />
                  <XAxis type="number" allowDecimals={false} {...axisProps} />
                  <YAxis type="category" dataKey="name" width={110} {...axisProps} />
                  <Tooltip {...tooltipStyle} cursor={{ fill: c.grid }} />
                  <Bar isAnimationActive={false} dataKey="accepted" name="SMTP accepted" stackId="a" fill={c.info} />
                  <Bar isAnimationActive={false} dataKey="failed" name="Failed" stackId="a" fill={c.danger} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <ChartEmpty message="No SMTP accounts connected yet" />
            )}
          </div>
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Campaign performance" subtitle="Recent campaigns with activity">
          <div className="chart">
            {campaignBars.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={campaignBars} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid stroke={c.grid} vertical={false} />
                  <XAxis dataKey="name" {...axisProps} />
                  <YAxis allowDecimals={false} {...axisProps} />
                  <Tooltip {...tooltipStyle} cursor={{ fill: c.grid }} />
                  <Bar isAnimationActive={false} dataKey="accepted" name="SMTP accepted" fill={c.success} radius={[4, 4, 0, 0]} />
                  <Bar isAnimationActive={false} dataKey="failed" name="Failed" fill={c.danger} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <ChartEmpty message="No campaign has sent any email yet" />
            )}
          </div>
        </Card>

        <Card title="Current sending queue" subtitle={`${formatInt(queueTotal)} items in total`}>
          <ul className="queue-list">
            {(Object.keys(QUEUE_LABELS) as QueueStatus[]).map((s) => (
              <li key={s}>
                <span className={`dot dot-${s}`} />
                <span className="queue-label">{QUEUE_LABELS[s]}</span>
                <span className="queue-bar">
                  <span style={{ width: queueTotal ? `${(data.queue[s] / queueTotal) * 100}%` : 0 }} className={`fill-${s}`} />
                </span>
                <span className="queue-count">{formatInt(data.queue[s])}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Recent campaigns">
          {data.recentCampaigns.length === 0 ? (
            <div className="table-empty">
              <Megaphone size={20} />
              <span>No campaigns yet. Create one on the Campaigns page.</span>
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th className="num">Recipients</th>
                  <th className="num">Accepted</th>
                  <th className="num">Failed</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {data.recentCampaigns.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="num">{formatInt(r.totalRecipients)}</td>
                    <td className="num">{formatInt(r.accepted)}</td>
                    <td className="num">{formatInt(r.failed)}</td>
                    <td>{formatDate(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Account-wise usage" subtitle="Today's attempts against the limit you configured">
          {data.accounts.length === 0 ? (
            <div className="table-empty">
              <AlertOctagon size={20} />
              <span>No SMTP accounts yet. Add one under SMTP Accounts.</span>
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Status</th>
                  <th className="num">Today</th>
                  <th className="num">Daily limit</th>
                  <th className="num">Accepted</th>
                  <th className="num">Failed</th>
                </tr>
              </thead>
              <tbody>
                {data.accounts.map((a) => (
                  <tr key={a.id}>
                    <td>
                      {a.name} <span className="muted small">· {a.provider}</span>
                    </td>
                    <td>
                      <StatusBadge status={a.status} />
                    </td>
                    <td className="num">{formatInt(a.sentToday)}</td>
                    <td className="num">{a.dailyLimit == null ? 'Not set' : formatInt(a.dailyLimit)}</td>
                    <td className="num">{formatInt(a.accepted)}</td>
                    <td className="num">{formatInt(a.failed)}</td>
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
