import type {
  AccountUsage,
  DailyPoint,
  DashboardSummary,
  MonthlyPoint,
  QueueStatus,
  RecentCampaign
} from '@shared/types'
import { getDb } from '../db/database'
import { countEnabledSeeds, placementCounts } from '../inbox/placement'

// Every number here is read from the local database. Nothing is simulated.
// send_history 'bounced' rows are later events on an already-sent message, so
// they are reported separately and never counted as an extra send or failure.

const QUEUE_STATUSES: QueueStatus[] = [
  'pending',
  'processing',
  'accepted',
  'failed',
  'retryable',
  'permanently_failed',
  'cancelled'
]

function count(sql: string, ...params: (string | number)[]): number {
  const row = getDb().prepare(sql).get(...params) as { n: number } | undefined
  return Number(row?.n ?? 0)
}

function localDateKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function dailyActivity(days: number): DailyPoint[] {
  const rows = getDb()
    .prepare(
      `SELECT date(created_at, 'localtime') AS d,
              SUM(result = 'accepted') AS accepted,
              SUM(result = 'failed') AS failed
         FROM send_history
        WHERE created_at >= datetime('now', ?)
        GROUP BY d`
    )
    .all(`-${days} days`) as { d: string; accepted: number; failed: number }[]
  const byDate = new Map(rows.map((r) => [r.d, r]))
  const out: DailyPoint[] = []
  const today = new Date()
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    const key = localDateKey(day)
    const r = byDate.get(key)
    out.push({ date: key, accepted: Number(r?.accepted ?? 0), failed: Number(r?.failed ?? 0) })
  }
  return out
}

function monthlyActivity(months: number): MonthlyPoint[] {
  const rows = getDb()
    .prepare(
      `SELECT strftime('%Y-%m', created_at, 'localtime') AS m,
              SUM(result = 'accepted') AS accepted,
              SUM(result = 'failed') AS failed
         FROM send_history
        WHERE created_at >= datetime('now', 'start of month', ?)
        GROUP BY m`
    )
    .all(`-${months - 1} months`) as { m: string; accepted: number; failed: number }[]
  const byMonth = new Map(rows.map((r) => [r.m, r]))
  const out: MonthlyPoint[] = []
  const now = new Date()
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const r = byMonth.get(key)
    out.push({ month: key, accepted: Number(r?.accepted ?? 0), failed: Number(r?.failed ?? 0) })
  }
  return out
}

function accountUsage(): AccountUsage[] {
  const rows = getDb()
    .prepare(
      `SELECT a.id, a.name, a.provider, a.status, a.daily_limit AS dailyLimit,
              COALESCE(SUM(h.result = 'accepted'), 0) AS accepted,
              COALESCE(SUM(h.result = 'failed'), 0) AS failed,
              COALESCE(SUM(h.result != 'bounced' AND h.created_at >= datetime('now', 'localtime', 'start of day', 'utc')), 0) AS sentToday
         FROM smtp_accounts a
         LEFT JOIN send_history h ON h.smtp_account_id = a.id
        GROUP BY a.id
        ORDER BY accepted DESC, a.name`
    )
    .all() as unknown as AccountUsage[]
  return rows.map((r) => ({
    ...r,
    accepted: Number(r.accepted),
    failed: Number(r.failed),
    sentToday: Number(r.sentToday),
    dailyLimit: r.dailyLimit == null ? null : Number(r.dailyLimit)
  }))
}

function recentCampaigns(limit: number): RecentCampaign[] {
  const rows = getDb()
    .prepare(
      `SELECT c.id, c.name, c.status, c.total_recipients AS totalRecipients, c.created_at AS createdAt,
              (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id AND q.status = 'accepted') AS accepted,
              (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id
                  AND q.status IN ('failed','permanently_failed')) AS failed
         FROM campaigns c
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT ?`
    )
    .all(limit) as unknown as RecentCampaign[]
  return rows.map((r) => ({
    ...r,
    totalRecipients: Number(r.totalRecipients),
    accepted: Number(r.accepted),
    failed: Number(r.failed)
  }))
}

export function getDashboardSummary(): DashboardSummary {
  const queueRows = getDb()
    .prepare('SELECT status, COUNT(*) AS n FROM send_queue GROUP BY status')
    .all() as { status: QueueStatus; n: number }[]
  const queue = Object.fromEntries(QUEUE_STATUSES.map((s) => [s, 0])) as Record<QueueStatus, number>
  for (const r of queueRows) queue[r.status] = Number(r.n)

  const accepted = queue.accepted
  const failed = queue.failed + queue.permanently_failed

  return {
    totals: {
      contacts: count('SELECT COUNT(*) AS n FROM contacts'),
      groups: count('SELECT COUNT(*) AS n FROM contact_groups'),
      smtpAccounts: count('SELECT COUNT(*) AS n FROM smtp_accounts'),
      activeSmtpAccounts: count("SELECT COUNT(*) AS n FROM smtp_accounts WHERE status = 'active'"),
      activeCampaigns: count(
        "SELECT COUNT(*) AS n FROM campaigns WHERE status IN ('running','scheduled','paused')"
      ),
      processed: accepted + failed,
      accepted,
      failed,
      bounced: count("SELECT COUNT(*) AS n FROM send_history WHERE result = 'bounced'")
    },
    queue,
    daily: dailyActivity(14),
    monthly: monthlyActivity(12),
    accounts: accountUsage(),
    recentCampaigns: recentCampaigns(6),
    placement: placementCounts("p.sent_at >= datetime('now', '-30 days')"),
    seedMailboxes: countEnabledSeeds(),
    generatedAt: new Date().toISOString()
  }
}
