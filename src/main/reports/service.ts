import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import Papa from 'papaparse'
import type { Strategy } from '@shared/campaigns'
import type { CampaignStatus } from '@shared/types'
import {
  errorLabel,
  type CampaignAccountStat,
  type CampaignReport,
  type CampaignReportRow,
  type ReportErrorStat,
  type ReportsOverview,
  type TimelinePoint
} from '@shared/reports'
import { getDb } from '../db/database'
import { UserError } from '../userError'
import { countEnabledSeeds, placementByCampaign, placementCounts } from '../inbox/placement'

// Campaign reports. Everything is counted from send_queue (one row per recipient,
// its final state) and send_history (one row per SMTP attempt). Nothing is estimated.

/** SQLite timestamps ('YYYY-MM-DD HH:MM:SS', UTC) to epoch ms. */
export function dbTime(v: string | null): number | null {
  if (!v) return null
  const t = Date.parse(v.includes('T') ? v : v.replace(' ', 'T') + 'Z')
  return Number.isNaN(t) ? null : t
}

const ROW_SQL = `
  SELECT c.id, c.name, c.status, c.strategy, c.template_name AS templateName,
         c.launched_at AS launchedAt, c.started_at AS startedAt, c.completed_at AS completedAt,
         (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id) AS recipients,
         (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id AND q.status = 'accepted') AS accepted,
         (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id
             AND (q.status = 'permanently_failed' OR (q.status = 'failed' AND q.needs_review = 0))) AS failed,
         (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id AND q.status = 'failed' AND q.needs_review = 1) AS needsReview,
         (SELECT COUNT(DISTINCT h.recipient_email) FROM send_history h WHERE h.campaign_id = c.id AND h.result = 'bounced') AS bounced,
         (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id AND q.status = 'cancelled') AS cancelled,
         (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id AND q.status IN ('pending','retryable','processing')) AS remaining,
         (SELECT COUNT(DISTINCT q.recipient_email) FROM send_queue q
             JOIN suppression_list s ON s.email = q.recipient_email AND s.reason = 'unsubscribed'
            WHERE q.campaign_id = c.id AND s.created_at >= c.launched_at) AS unsubscribedSince,
         (SELECT MIN(created_at) FROM send_history h WHERE h.campaign_id = c.id) AS firstAttemptAt,
         (SELECT MAX(created_at) FROM send_history h WHERE h.campaign_id = c.id) AS lastAttemptAt
    FROM campaigns c`

interface RawRow {
  id: number
  name: string
  status: CampaignStatus
  strategy: Strategy
  templateName: string | null
  launchedAt: string | null
  startedAt: string | null
  completedAt: string | null
  recipients: number
  accepted: number
  failed: number
  needsReview: number
  bounced: number
  cancelled: number
  remaining: number
  unsubscribedSince: number
  firstAttemptAt: string | null
  lastAttemptAt: string | null
}

function toRow(r: RawRow): CampaignReportRow {
  const start = dbTime(r.firstAttemptAt) ?? dbTime(r.startedAt)
  const end = r.status === 'completed' || r.status === 'failed' || r.status === 'cancelled' ? dbTime(r.completedAt) ?? dbTime(r.lastAttemptAt) : dbTime(r.lastAttemptAt)
  const n = (v: unknown) => Number(v ?? 0)
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    strategy: r.strategy,
    templateName: r.templateName,
    launchedAt: r.launchedAt,
    startedAt: r.startedAt,
    completedAt: r.completedAt,
    recipients: n(r.recipients),
    accepted: n(r.accepted),
    failed: n(r.failed),
    needsReview: n(r.needsReview),
    bounced: n(r.bounced),
    cancelled: n(r.cancelled),
    remaining: n(r.remaining),
    unsubscribedSince: n(r.unsubscribedSince),
    durationMs: start != null && end != null && end >= start ? end - start : null,
    placement: null
  }
}

/** All launched campaigns (drafts have nothing to report), newest first. */
export function reportsOverview(): ReportsOverview {
  const placements = placementByCampaign()
  const rows = (getDb().prepare(`${ROW_SQL} WHERE c.launched_at IS NOT NULL ORDER BY c.launched_at DESC, c.id DESC`).all() as unknown as RawRow[]).map((r) => ({
    ...toRow(r),
    placement: placements.get(r.id) ?? null
  }))
  const sum = (k: keyof CampaignReportRow) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0)
  return {
    campaigns: rows,
    totals: {
      campaigns: rows.length,
      recipients: sum('recipients'),
      accepted: sum('accepted'),
      failed: sum('failed'),
      needsReview: sum('needsReview'),
      bounced: sum('bounced'),
      unsubscribedSince: sum('unsubscribedSince')
    },
    placement: placementCounts(),
    seedMailboxes: countEnabledSeeds()
  }
}

const TIMELINE_STEPS: { unit: CampaignReport['timelineUnit']; maxSpan: number; step: number }[] = [
  { unit: '10s', maxSpan: 15 * 60_000, step: 10_000 },
  { unit: 'minute', maxSpan: 4 * 3600_000, step: 60_000 },
  { unit: 'hour', maxSpan: 5 * 86400_000, step: 3600_000 }
]

/** Attempts over time, in a bucket size that suits the campaign's length. Empty buckets are kept so gaps show. */
function timeline(campaignId: number, first: number | null, last: number | null): { unit: CampaignReport['timelineUnit']; points: TimelinePoint[] } {
  if (first == null || last == null) return { unit: 'minute', points: [] }
  const span = last - first
  const pick = TIMELINE_STEPS.find((x) => span <= x.maxSpan)
  const db = getDb()
  const points: TimelinePoint[] = []
  if (pick) {
    const stepS = pick.step / 1000
    const rows = db
      .prepare(
        `SELECT (CAST(strftime('%s', created_at) AS INTEGER) / ${stepS}) * ${stepS} AS b,
                SUM(result = 'accepted') AS accepted, SUM(result = 'failed') AS failed
           FROM send_history WHERE campaign_id = ? GROUP BY b`
      )
      .all(campaignId) as { b: number; accepted: number; failed: number }[]
    const by = new Map(rows.map((r) => [Number(r.b) * 1000, r]))
    for (let t = Math.floor(first / pick.step) * pick.step; t <= last && points.length < 2000; t += pick.step) {
      const r = by.get(t)
      points.push({ t, accepted: Number(r?.accepted ?? 0), failed: Number(r?.failed ?? 0) })
    }
    return { unit: pick.unit, points }
  }
  // Long campaigns: one bar per local calendar day.
  const rows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS d, SUM(result = 'accepted') AS accepted, SUM(result = 'failed') AS failed
         FROM send_history WHERE campaign_id = ? GROUP BY d`
    )
    .all(campaignId) as { d: string; accepted: number; failed: number }[]
  const by = new Map(rows.map((r) => [r.d, r]))
  const pad = (x: number) => String(x).padStart(2, '0')
  const day = new Date(first)
  day.setHours(0, 0, 0, 0)
  for (; day.getTime() <= last && points.length < 2000; day.setDate(day.getDate() + 1)) {
    const r = by.get(`${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`)
    points.push({ t: day.getTime(), accepted: Number(r?.accepted ?? 0), failed: Number(r?.failed ?? 0) })
  }
  return { unit: 'day', points }
}

export function campaignReport(id: number): CampaignReport {
  const db = getDb()
  const raw = db.prepare(`${ROW_SQL} WHERE c.id = ?`).get(id) as unknown as RawRow | undefined
  if (!raw) throw new UserError('Campaign not found')
  const extra = db
    .prepare(
      `SELECT c.subject, c.sender_name AS senderName, c.sender_email AS senderEmail, g.name AS groupName,
              c.rate_per_hour AS ratePerHour, c.excluded_recipients AS excluded,
              (SELECT COUNT(*) FROM send_history h WHERE h.campaign_id = c.id AND h.result != 'bounced') AS attempts
         FROM campaigns c LEFT JOIN contact_groups g ON g.id = c.group_id WHERE c.id = ?`
    )
    .get(id) as { subject: string; senderName: string | null; senderEmail: string | null; groupName: string | null; ratePerHour: number | null; excluded: number; attempts: number }
  const accounts = (
    db
      .prepare(
        `SELECT h.smtp_account_id AS accountId, a.name, a.provider,
                SUM(h.result = 'accepted') AS accepted, SUM(h.result = 'failed') AS failedAttempts, SUM(h.result = 'bounced') AS bounced
           FROM send_history h LEFT JOIN smtp_accounts a ON a.id = h.smtp_account_id
          WHERE h.campaign_id = ? GROUP BY h.smtp_account_id ORDER BY accepted DESC`
      )
      .all(id) as unknown as CampaignAccountStat[]
  ).map((a) => ({
    accountId: a.accountId,
    name: a.name ?? (a.accountId ? `Account #${a.accountId} (deleted)` : 'Deleted account'),
    provider: a.provider ?? null,
    accepted: Number(a.accepted),
    failedAttempts: Number(a.failedAttempts),
    bounced: Number(a.bounced)
  }))
  const errors = sendingErrors(`h.campaign_id = ?`, [id])
  const first = dbTime(raw.firstAttemptAt)
  const last = dbTime(raw.lastAttemptAt)
  const tl = timeline(id, first, last)
  return {
    ...toRow(raw),
    subject: extra.subject,
    senderName: extra.senderName ?? '',
    senderEmail: extra.senderEmail ?? '',
    groupName: extra.groupName,
    ratePerHour: extra.ratePerHour,
    excludedAtLaunch: Number(extra.excluded ?? 0),
    firstAttemptAt: raw.firstAttemptAt,
    lastAttemptAt: raw.lastAttemptAt,
    totalAttempts: Number(extra.attempts ?? 0),
    accounts,
    errors,
    timeline: tl.points,
    timelineUnit: tl.unit
  }
}

/** Failed SMTP attempts grouped by reason. `where` filters send_history (alias h). */
export function sendingErrors(where: string, params: (string | number)[]): ReportErrorStat[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT COALESCE(h.error_code, 'unknown') AS code, COUNT(*) AS count, MAX(h.id) AS lastId
         FROM send_history h WHERE h.result = 'failed' AND ${where}
        GROUP BY code ORDER BY count DESC`
    )
    .all(...params) as { code: string; count: number; lastId: number }[]
  const example = db.prepare('SELECT smtp_response AS r FROM send_history WHERE id = ?')
  return rows.map((r) => ({
    code: r.code,
    label: errorLabel(r.code),
    count: Number(r.count),
    example: (example.get(r.lastId) as { r: string | null } | undefined)?.r ?? null
  }))
}

const STATUS_TEXT: Record<string, string> = {
  pending: 'Pending',
  processing: 'Sending',
  accepted: 'SMTP accepted',
  failed: 'Failed',
  retryable: 'Waiting to retry',
  permanently_failed: 'Permanently failed',
  cancelled: 'Cancelled'
}

async function writeCsv(path: string, header: string[], pages: () => Generator<unknown[][]>): Promise<number> {
  const out = createWriteStream(path, { encoding: 'utf8' })
  const write = async (s: string) => {
    if (!out.write(s)) await once(out, 'drain')
  }
  let n = 0
  try {
    await write('﻿' + Papa.unparse([header]) + '\r\n')
    for (const rows of pages()) {
      if (rows.length === 0) continue
      await write(Papa.unparse(rows as unknown[][], { header: false }) + '\r\n')
      n += rows.length
    }
  } finally {
    out.end()
    await once(out, 'finish')
  }
  return n
}

/** One row per recipient with its final state. Written in pages so large campaigns stay light. */
export async function exportCampaignCsv(id: number, path: string): Promise<number> {
  const db = getDb()
  if (!db.prepare('SELECT 1 FROM campaigns WHERE id = ?').get(id)) throw new UserError('Campaign not found')
  const stmt = db.prepare(
    `SELECT q.id, q.recipient_email, ct.first_name, ct.last_name, q.status, q.needs_review, a.name AS account, q.attempts,
            q.last_error, q.message_id, q.updated_at,
            EXISTS (SELECT 1 FROM send_history h WHERE h.queue_id = q.id AND h.result = 'bounced') AS bounced
       FROM send_queue q
       LEFT JOIN contacts ct ON ct.id = q.contact_id
       LEFT JOIN smtp_accounts a ON a.id = q.smtp_account_id
      WHERE q.campaign_id = ? AND q.id > ? ORDER BY q.id LIMIT 1000`
  )
  return writeCsv(
    path,
    ['Email', 'First name', 'Last name', 'Result', 'Needs review', 'Hard bounce', 'SMTP account', 'Attempts', 'Last error', 'Message-ID', 'Last updated (UTC)'],
    function* () {
      let after = 0
      for (;;) {
        const rows = stmt.all(id, after) as Record<string, string | number | null>[]
        if (rows.length === 0) return
        after = Number(rows[rows.length - 1].id)
        yield rows.map((r) => [
          r.recipient_email,
          r.first_name ?? '',
          r.last_name ?? '',
          r.status === 'failed' && r.needs_review ? 'May have been delivered (needs review)' : STATUS_TEXT[String(r.status)] ?? r.status,
          r.needs_review ? 'Yes' : 'No',
          r.bounced ? 'Yes' : 'No',
          r.account ?? '',
          r.attempts,
          r.last_error ?? '',
          r.message_id ?? '',
          r.updated_at
        ])
      }
    }
  )
}

/** One row per launched campaign. */
export async function exportSummaryCsv(path: string): Promise<number> {
  const { campaigns } = reportsOverview()
  return writeCsv(
    path,
    ['Campaign', 'Status', 'Rotation', 'Template', 'Launched (UTC)', 'Completed (UTC)', 'Recipients', 'SMTP accepted', 'Failed', 'Needs review', 'Hard bounces', 'Cancelled', 'Remaining', 'Unsubscribed since launch', 'Sending time (seconds)'],
    function* () {
      yield campaigns.map((c) => [
        c.name,
        c.status,
        c.strategy,
        c.templateName ?? '',
        c.launchedAt ?? '',
        c.completedAt ?? '',
        c.recipients,
        c.accepted,
        c.failed,
        c.needsReview,
        c.bounced,
        c.cancelled,
        c.remaining,
        c.unsubscribedSince,
        c.durationMs == null ? '' : Math.round(c.durationMs / 1000)
      ])
    }
  )
}
