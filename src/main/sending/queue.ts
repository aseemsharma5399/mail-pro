import type { QueueListItem, QueueQuery, QueueCounts } from '@shared/queue'
import { getDb, transaction } from '../db/database'
import { UserError } from '../userError'

const STATUSES = ['pending', 'processing', 'accepted', 'failed', 'retryable', 'permanently_failed', 'cancelled'] as const

export function queueCounts(): QueueCounts {
  const rows = getDb().prepare('SELECT status, COUNT(*) AS n FROM send_queue GROUP BY status').all() as { status: string; n: number }[]
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0])) as QueueCounts
  for (const r of rows) (out as Record<string, number>)[r.status] = Number(r.n)
  out.needs_review = Number((getDb().prepare('SELECT COUNT(*) AS n FROM send_queue WHERE needs_review = 1').get() as { n: number }).n)
  out.all = STATUSES.reduce((s, k) => s + out[k], 0)
  return out
}

export function listQueue(q: QueueQuery): { rows: QueueListItem[]; total: number } {
  const where: string[] = []
  const params: Record<string, string | number> = {}
  if (q.status === 'needs_review') where.push('q.needs_review = 1')
  else if (q.status && q.status !== 'all') {
    where.push('q.status = :status')
    params.status = q.status
  }
  if (q.campaignId) {
    where.push('q.campaign_id = :cid')
    params.cid = q.campaignId
  }
  if (q.search?.trim()) {
    where.push(`q.recipient_email LIKE :s ESCAPE '\\'`)
    params.s = `%${q.search.trim().toLowerCase().replace(/[\\%_]/g, (m) => '\\' + m)}%`
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const pageSize = Math.min(Math.max(q.pageSize ?? 100, 1), 500)
  const page = Math.max(q.page ?? 1, 1)
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n FROM send_queue q ${w}`).get(params) as { n: number }).n)
  const rows = getDb()
    .prepare(
      `SELECT q.id, q.recipient_email AS email, q.status, q.attempts, q.last_error AS lastError, q.needs_review AS needsReview,
              q.updated_at AS updatedAt, q.next_attempt_at AS nextAttemptAt, c.id AS campaignId, c.name AS campaign, a.name AS account
         FROM send_queue q JOIN campaigns c ON c.id = q.campaign_id LEFT JOIN smtp_accounts a ON a.id = q.smtp_account_id
         ${w} ORDER BY q.updated_at DESC, q.id DESC LIMIT :limit OFFSET :offset`
    )
    .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as QueueListItem[]
  return { total, rows: rows.map((r) => ({ ...r, needsReview: Number(r.needsReview) === 1 })) }
}

/**
 * Puts failed messages back in the queue. For messages flagged as possibly
 * delivered, the person retrying has confirmed it is safe to send again.
 */
export function retryItems(ids: number[]): { retried: number; skipped: number } {
  let retried = 0
  let skipped = 0
  transaction(() => {
    const db = getDb()
    for (const id of ids) {
      const row = db
        .prepare(`SELECT q.status, c.status AS cstatus, q.campaign_id FROM send_queue q JOIN campaigns c ON c.id = q.campaign_id WHERE q.id = ?`)
        .get(id) as { status: string; cstatus: string; campaign_id: number } | undefined
      if (!row || !['failed', 'permanently_failed', 'retryable'].includes(row.status) || row.cstatus === 'cancelled') {
        skipped++
        continue
      }
      db.prepare(
        `UPDATE send_queue SET status = 'pending', needs_review = 0, next_attempt_at = NULL, last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).run(id)
      // A finished campaign comes back to life to send the retried messages.
      db.prepare(`UPDATE campaigns SET status = 'running', completed_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('completed', 'failed')`).run(row.campaign_id)
      retried++
    }
  })
  return { retried, skipped }
}

export function cancelItems(ids: number[]): { cancelled: number } {
  if (!ids.length) return { cancelled: 0 }
  let n = 0
  transaction(() => {
    const stmt = getDb().prepare(
      `UPDATE send_queue SET status = 'cancelled', last_error = 'Cancelled by you.', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('pending', 'retryable')`
    )
    for (const id of ids) n += Number(stmt.run(id).changes)
  })
  if (n === 0) throw new UserError('Only waiting messages (pending or retrying) can be cancelled.')
  return { cancelled: n }
}
