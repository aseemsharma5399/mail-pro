import type { UsageAnalytics, UsageRange } from '@shared/reports'
import { getDatabaseSize, getDb } from '../db/database'
import { getSetting } from '../services/settings'
import { sendingErrors } from './service'
import { countEnabledSeeds, placementByAccount, placementCounts } from '../inbox/placement'

// Local application usage. Launches, page views, crashes and app errors come from
// analytics_events (only recorded while local analytics is on). Campaign, email,
// account, template and import figures come from the operational tables, so they
// are complete even when local analytics was switched off.

const RANGES: UsageRange[] = [7, 30, 90, 365]
const pad = (n: number) => String(n).padStart(2, '0')
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const sqlTs = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ')
const num = (v: unknown) => Number(v ?? 0)

export function usageAnalytics(rangeInput: number, now = new Date()): UsageAnalytics {
  const rangeDays = (RANGES.includes(rangeInput as UsageRange) ? rangeInput : 30) as UsageRange
  const db = getDb()
  // Range = the last N local calendar days including today.
  const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rangeDays - 1))
  const since = sqlTs(startDay)
  const one = <T>(sql: string, ...p: (string | number)[]) => db.prepare(sql).get(...p) as T
  const all = <T>(sql: string, ...p: (string | number)[]) => db.prepare(sql).all(...p) as T[]
  const eventCount = (event: string) => num(one<{ n: number }>(`SELECT COUNT(*) AS n FROM analytics_events WHERE event = ? AND created_at >= ?`, event, since).n)

  const startup = one<{ avg: number | null }>(
    `SELECT AVG(CAST(json_extract(data, '$.startupMs') AS REAL)) AS avg FROM analytics_events
      WHERE event = 'app_launch' AND created_at >= ? AND json_extract(data, '$.startupMs') IS NOT NULL`,
    since
  )
  const pageViews = all<{ page: string; views: number }>(
    `SELECT json_extract(data, '$.page') AS page, COUNT(*) AS views FROM analytics_events
      WHERE event = 'page_view' AND created_at >= ? GROUP BY page ORDER BY views DESC`,
    since
  ).map((r) => ({ page: String(r.page), views: num(r.views) }))

  // Daily series.
  const launchesByDay = new Map(
    all<{ d: string; n: number }>(`SELECT date(created_at, 'localtime') AS d, COUNT(*) AS n FROM analytics_events WHERE event = 'app_launch' AND created_at >= ? GROUP BY d`, since).map((r) => [r.d, num(r.n)])
  )
  const sendsByDay = new Map(
    all<{ d: string; a: number; f: number }>(
      `SELECT date(created_at, 'localtime') AS d, SUM(result = 'accepted') AS a, SUM(result = 'failed') AS f FROM send_history WHERE created_at >= ? GROUP BY d`,
      since
    ).map((r) => [r.d, r])
  )
  const daily: UsageAnalytics['daily'] = []
  for (let i = 0; i < rangeDays; i++) {
    const k = dayKey(new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + i))
    const s = sendsByDay.get(k)
    daily.push({ date: k, launches: launchesByDay.get(k) ?? 0, accepted: num(s?.a), failed: num(s?.f) })
  }

  // Monthly series (always the last 12 months).
  const monthStart = new Date(now.getFullYear(), now.getMonth() - 11, 1)
  const mSince = sqlTs(monthStart)
  const mSends = new Map(
    all<{ m: string; a: number; f: number }>(
      `SELECT strftime('%Y-%m', created_at, 'localtime') AS m, SUM(result = 'accepted') AS a, SUM(result = 'failed') AS f FROM send_history WHERE created_at >= ? GROUP BY m`,
      mSince
    ).map((r) => [r.m, r])
  )
  const mCampaigns = new Map(
    all<{ m: string; n: number }>(`SELECT strftime('%Y-%m', launched_at, 'localtime') AS m, COUNT(*) AS n FROM campaigns WHERE launched_at >= ? GROUP BY m`, mSince).map((r) => [r.m, num(r.n)])
  )
  const monthly: UsageAnalytics['monthly'] = []
  for (let i = 0; i < 12; i++) {
    const d = new Date(monthStart.getFullYear(), monthStart.getMonth() + i, 1)
    const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
    const s = mSends.get(k)
    monthly.push({ month: k, accepted: num(s?.a), failed: num(s?.f), campaigns: mCampaigns.get(k) ?? 0 })
  }

  const camp = one<Record<string, number>>(
    `SELECT
       (SELECT COUNT(*) FROM campaigns WHERE created_at >= :s) AS created,
       (SELECT COUNT(*) FROM campaigns WHERE launched_at >= :s) AS launched,
       (SELECT COUNT(*) FROM campaigns WHERE status = 'completed' AND completed_at >= :s) AS completed,
       (SELECT COUNT(*) FROM campaigns WHERE status = 'failed' AND completed_at >= :s) AS failed,
       (SELECT COUNT(*) FROM campaigns WHERE status = 'cancelled' AND completed_at >= :s) AS cancelled,
       (SELECT COALESCE(SUM(total_recipients), 0) FROM campaigns WHERE launched_at >= :s) AS recipients`.replace(/:s/g, '?'),
    since, since, since, since, since, since
  )
  const mail = one<Record<string, number>>(
    `SELECT SUM(result != 'bounced') AS attempts, SUM(result = 'accepted') AS accepted, SUM(result = 'failed') AS failed, SUM(result = 'bounced') AS bounced
       FROM send_history WHERE created_at >= ?`,
    since
  )
  const accounts = all<{ id: number | null; name: string | null; provider: string | null; accepted: number; failed: number; bounced: number }>(
    `SELECT h.smtp_account_id AS id, a.name, a.provider, SUM(h.result = 'accepted') AS accepted, SUM(h.result = 'failed') AS failed, SUM(h.result = 'bounced') AS bounced
       FROM send_history h LEFT JOIN smtp_accounts a ON a.id = h.smtp_account_id
      WHERE h.created_at >= ? GROUP BY h.smtp_account_id ORDER BY accepted DESC`,
    since
  ).map((a) => ({
    id: a.id,
    name: a.name ?? 'Deleted account',
    provider: a.provider,
    accepted: num(a.accepted),
    failedAttempts: num(a.failed),
    bounced: num(a.bounced)
  }))
  const templates = all<{ name: string | null; campaigns: number; recipients: number }>(
    `SELECT template_name AS name, COUNT(*) AS campaigns, COALESCE(SUM(total_recipients), 0) AS recipients
       FROM campaigns WHERE launched_at >= ? GROUP BY template_name ORDER BY campaigns DESC, recipients DESC LIMIT 15`,
    since
  ).map((t) => ({ name: t.name ?? '(no template name)', campaigns: num(t.campaigns), recipients: num(t.recipients) }))
  const saved = all<{ editor: string; n: number }>(
    `SELECT json_extract(data, '$.editor') AS editor, COUNT(*) AS n FROM analytics_events WHERE event = 'template_saved' AND created_at >= ? GROUP BY editor`,
    since
  )
  const appErrors = all<{ channel: string; count: number }>(
    `SELECT COALESCE(json_extract(data, '$.channel'), 'unknown') AS channel, COUNT(*) AS count FROM analytics_events
      WHERE event = 'error' AND created_at >= ? GROUP BY channel ORDER BY count DESC LIMIT 15`,
    since
  ).map((r) => ({ channel: String(r.channel), count: num(r.count) }))
  const imports = one<Record<string, number>>(
    `SELECT COUNT(*) AS files, COALESCE(SUM(total_rows), 0) AS rows, COALESCE(SUM(created), 0) AS created, COALESCE(SUM(updated), 0) AS updated
       FROM contact_imports WHERE created_at >= ?`,
    since
  )
  const first = one<{ t: string | null }>(`SELECT MIN(created_at) AS t FROM analytics_events`)

  return {
    rangeDays,
    localAnalyticsEnabled: getSetting('localAnalyticsEnabled'),
    trackingSince: first.t,
    app: {
      launches: eventCount('app_launch'),
      avgStartupMs: startup.avg == null ? null : Math.round(startup.avg),
      crashes: eventCount('renderer_crash'),
      appErrors: eventCount('error'),
      backups: eventCount('database_backup'),
      pageViews
    },
    daily,
    monthly,
    campaigns: {
      created: num(camp.created),
      launched: num(camp.launched),
      completed: num(camp.completed),
      failed: num(camp.failed),
      cancelled: num(camp.cancelled),
      recipients: num(camp.recipients)
    },
    emails: { attempts: num(mail.attempts), accepted: num(mail.accepted), failedAttempts: num(mail.failed), bounced: num(mail.bounced) },
    accounts,
    templates,
    templatesSaved: {
      designer: num(saved.find((s) => s.editor === 'designer')?.n),
      html: num(saved.find((s) => s.editor === 'html')?.n)
    },
    errors: { sending: sendingErrors('h.created_at >= ?', [since]), app: appErrors },
    imports: { files: num(imports.files), rows: num(imports.rows), created: num(imports.created), updated: num(imports.updated) },
    placement: { counts: placementCounts('p.sent_at >= ?', [since]), byAccount: placementByAccount(since), seedMailboxes: countEnabledSeeds() },
    databaseSizeBytes: getDatabaseSize(),
    generatedAt: now.toISOString()
  }
}

/** Deletes locally recorded usage events (launches, page views, app errors). Sending history is untouched. */
export function clearUsageEvents(): number {
  return Number(getDb().prepare('DELETE FROM analytics_events').run().changes)
}
