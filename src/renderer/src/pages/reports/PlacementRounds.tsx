import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { CampaignPlacement } from '@shared/inbox'
import { Card } from '../../components/Card'
import { rateText, rateTone } from '../../components/InboxPlacement'
import { useChartColors } from '../../hooks/useChartColors'
import { chartStyle } from '../../lib/chartStyle'
import { formatInt } from '../../lib/format'

/** Inbox rate per test round and account: shows an account starting to land in spam mid-campaign. */
export function PlacementRounds({ p }: { p: CampaignPlacement }) {
  const c = useChartColors()
  const s = chartStyle(c)
  const accounts = [...new Map(p.rounds.flatMap((r) => r.accounts).map((a) => [a.accountId ?? -1, a.name])).entries()]
  const label = (round: number) => (round === 1 ? 'Start' : `Test ${round}`)
  const data = p.rounds.map((r) => {
    const row: Record<string, string | number | null> = { label: label(r.round) }
    for (const a of r.accounts) row[`a${a.accountId ?? -1}`] = a.counts.inboxRate == null ? null : Math.round(a.counts.inboxRate * 100)
    return row
  })
  const hasData = data.some((d) => Object.keys(d).some((k) => k.startsWith('a') && d[k] != null))
  const subtitle =
    p.retestEvery > 0
      ? `Tested at each account's first email, then after every ${formatInt(p.retestEvery)} emails it sends`
      : 'Repeat tests were off for this campaign (Settings → Sending defaults)'

  return (
    <Card title="Inbox rate over this campaign" subtitle={subtitle}>
      {p.rounds.length > 1 && hasData && (
        <div className="chart chart-short">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
              <CartesianGrid stroke={c.grid} vertical={false} />
              <XAxis dataKey="label" {...s.axis} />
              <YAxis domain={[0, 100]} unit="%" {...s.axis} />
              <Tooltip {...s.tooltip} formatter={(v) => (v == null ? '—' : `${v}%`)} />
              <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: c.axis }} />
              {accounts.map(([id, name], i) => (
                <Line key={id} isAnimationActive={false} type="linear" dataKey={`a${id}`} name={name} stroke={c.series[i % c.series.length]} strokeWidth={2} dot connectNulls />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Test</th>
              {accounts.map(([id, name]) => (
                <th key={id} className="num">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {p.rounds.map((r) => (
              <tr key={r.round}>
                <td>{label(r.round)}</td>
                {accounts.map(([id]) => {
                  const a = r.accounts.find((x) => (x.accountId ?? -1) === id)
                  if (!a) return <td key={id} className="num muted">—</td>
                  return (
                    <td key={id} className="num">
                      <strong className={`tone-text-${rateTone(a.counts)}`}>{a.counts.measured ? rateText(a.counts) : a.counts.pending ? 'Checking…' : '—'}</strong>
                      <div className="muted small">after {formatInt(a.afterSent)} emails</div>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
