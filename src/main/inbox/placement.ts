import { randomUUID } from 'node:crypto'
import type { StrategyConfig } from '@shared/campaigns'
import { FAILURE_STREAK, SPAM_ROUND_THRESHOLD, SPAM_STREAK, type CampaignPlacement, type PlacementAction, type PlacementCheck, type PlacementCounts, type PlacementStatus, type SeedProvider } from '@shared/inbox'
import { getDb } from '../db/database'
import { createLogger } from '../logger'
import { getSetting } from '../services/settings'
import { addEvent, configForAccount, listAccounts, setStatus } from '../smtp/accounts'
import { sendMessage } from '../smtp/transport'
import { buildMessage, type SendSettings } from '../campaigns/message'
import { getEngine, isSendingAllowed } from '../sending/engine'
import { locateMessages, imapErrorMessage } from './imap'
import { notifyQueueChanged } from '../sending/notify'
import { imapConfigForSeed, recordSeedCheck } from './seeds'

// Inbox placement testing.
//
// At launch, one check row is created per enabled seed mailbox and per account selected
// for the campaign. A test copy is sent from an account only after that account has sent
// its first real email of the campaign, so the result reflects what recipients actually got
// and an account that never sends (e.g. a backup in manual rotation) costs nothing.
// Test copies count toward the account's limits like test emails, and wait while the
// account is at a limit, resting or paused. They are never moved to another account.
//
// After sending, the seed mailbox is checked over IMAP until the message is found
// (inbox, spam or another folder) or an hour has passed ("not delivered").

const log = createLogger('placement')
const iso = (ms: number) => new Date(ms).toISOString()
const sqlTs = (ms: number) => iso(ms).slice(0, 19).replace('T', ' ')

export interface PlacementOptions {
  /** Delay after sending before each check (ms). The last one decides "not delivered". */
  checkDelaysMs?: number[]
  tickMs?: number
  now?: () => number
}
const DEFAULT_DELAYS = [90_000, 3 * 60_000, 5 * 60_000, 10 * 60_000, 20 * 60_000, 20 * 60_000] // ~60 minutes in total

/** Called inside the launch transaction. */
export function queuePlacementChecks(campaignId: number, accountIds: number[]): number {
  const db = getDb()
  const seeds = db.prepare(`SELECT id, email, provider FROM seed_mailboxes WHERE enabled = 1 ORDER BY id`).all() as { id: number; email: string; provider: string }[]
  const ins = db.prepare(`INSERT INTO placement_checks (campaign_id, seed_id, seed_email, seed_provider, smtp_account_id) VALUES (?, ?, ?, ?, ?)`)
  let n = 0
  for (const accountId of accountIds) for (const s of seeds) {
    ins.run(campaignId, s.id, s.email, s.provider, accountId)
    n++
  }
  return n
}

export function countEnabledSeeds(): number {
  return Number((getDb().prepare('SELECT COUNT(*) AS n FROM seed_mailboxes WHERE enabled = 1').get() as { n: number }).n)
}

// ---- Results ---------------------------------------------------------------------------

export function countsFrom(rows: { status: PlacementStatus; n: number }[]): PlacementCounts {
  const by = (s: PlacementStatus) => Number(rows.find((r) => r.status === s)?.n ?? 0)
  const inbox = by('inbox')
  const spam = by('spam')
  const other = by('other')
  const notFound = by('not_found')
  const measured = inbox + spam + other + notFound
  return {
    inbox,
    spam,
    other,
    notFound,
    pending: by('queued') + by('sent'),
    errors: by('send_failed') + by('check_failed'),
    measured,
    inboxRate: measured ? inbox / measured : null
  }
}

/** Placement counts for checks matching a SQL condition on placement_checks (alias p). */
export function placementCounts(where = '1 = 1', params: (string | number)[] = []): PlacementCounts {
  const rows = getDb().prepare(`SELECT p.status, COUNT(*) AS n FROM placement_checks p WHERE ${where} GROUP BY p.status`).all(...params) as { status: PlacementStatus; n: number }[]
  return countsFrom(rows)
}

/** Per-campaign counts for many campaigns at once (Reports list). */
export function placementByCampaign(): Map<number, PlacementCounts> {
  const rows = getDb().prepare(`SELECT campaign_id AS c, status, COUNT(*) AS n FROM placement_checks GROUP BY campaign_id, status`).all() as { c: number; status: PlacementStatus; n: number }[]
  const out = new Map<number, PlacementCounts>()
  const ids = [...new Set(rows.map((r) => r.c))]
  for (const id of ids) out.set(id, countsFrom(rows.filter((r) => r.c === id)))
  return out
}

/** Inbox rate per SMTP account (Usage Analytics), for checks sent since `since`. */
export function placementByAccount(since: string): { accountId: number | null; name: string; counts: PlacementCounts }[] {
  const rows = getDb()
    .prepare(
      `SELECT p.smtp_account_id AS a, COALESCE(acc.name, 'Deleted account') AS name, p.status, COUNT(*) AS n
         FROM placement_checks p LEFT JOIN smtp_accounts acc ON acc.id = p.smtp_account_id
        WHERE p.sent_at >= ? GROUP BY p.smtp_account_id, p.status`
    )
    .all(since) as { a: number | null; name: string; status: PlacementStatus; n: number }[]
  const keys = [...new Set(rows.map((r) => r.a))]
  return keys
    .map((a) => ({ accountId: a, name: rows.find((r) => r.a === a)!.name, counts: countsFrom(rows.filter((r) => r.a === a)) }))
    .sort((x, y) => (y.counts.inboxRate ?? -1) - (x.counts.inboxRate ?? -1))
}

export function campaignPlacement(campaignId: number): CampaignPlacement {
  const db = getDb()
  const camp = db.prepare('SELECT inbox_test, inbox_retest_every, inbox_spam_action, inbox_actions FROM campaigns WHERE id = ?').get(campaignId) as
    | { inbox_test: number; inbox_retest_every: number; inbox_spam_action: string; inbox_actions: string | null }
    | undefined
  const enabled = !!camp?.inbox_test
  const checks = (
    db
      .prepare(
        `SELECT p.id, p.campaign_id AS campaignId, p.seed_id AS seedId, COALESCE(s.name, p.seed_email) AS seedName, p.seed_email AS seedEmail,
                p.seed_provider AS seedProvider, p.smtp_account_id AS accountId, COALESCE(a.name, 'Deleted account') AS accountName,
                p.status, p.folder, p.sent_at AS sentAt, p.checked_at AS checkedAt, p.detail, p.round, p.after_sent AS afterSent
           FROM placement_checks p
           LEFT JOIN seed_mailboxes s ON s.id = p.seed_id
           LEFT JOIN smtp_accounts a ON a.id = p.smtp_account_id
          WHERE p.campaign_id = ? ORDER BY p.round, a.name, s.name, p.id`
      )
      .all(campaignId) as unknown as PlacementCheck[]
  ).map((c) => ({ ...c, seedProvider: (c.seedProvider as SeedProvider) ?? null }))
  const group = <K>(key: (c: PlacementCheck) => K) => {
    const m = new Map<K, PlacementCheck[]>()
    for (const c of checks) m.set(key(c), [...(m.get(key(c)) ?? []), c])
    return m
  }
  const tally = (list: PlacementCheck[]) =>
    countsFrom(Object.entries(list.reduce<Record<string, number>>((a, c) => ((a[c.status] = (a[c.status] ?? 0) + 1), a), {})).map(([status, n]) => ({ status: status as PlacementStatus, n })))
  return {
    campaignId,
    enabled,
    counts: tally(checks),
    byAccount: [...group((c) => c.accountId).entries()].map(([accountId, list]) => ({ accountId, name: list[0].accountName, counts: tally(list) })),
    byProvider: [...group((c) => c.seedProvider ?? 'custom').entries()].map(([provider, list]) => ({ provider, counts: tally(list) })),
    rounds: [...group((c) => c.round).entries()]
      .sort(([a], [b]) => a - b)
      .map(([round, list]) => ({
        round,
        counts: tally(list),
        accounts: [...group((c) => c.accountId).entries()]
          .map(([accountId, all]) => all.filter((c) => c.round === round))
          .filter((l) => l.length > 0)
          .map((l) => ({ accountId: l[0].accountId, name: l[0].accountName, afterSent: Math.min(...l.map((c) => c.afterSent)), counts: tally(l) }))
      })),
    retestEvery: Number(camp?.inbox_retest_every ?? 0),
    spamAction: camp?.inbox_spam_action === 'remove_account' ? 'remove_account' : 'alert',
    actions: parseActions(camp?.inbox_actions ?? null),
    openAlerts: openAlerts(campaignId),
    checks
  }
}

function parseActions(s: string | null): PlacementAction[] {
  try {
    const v = JSON.parse(s ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/**
 * How many finished test rounds in a row (newest first) an account landed in spam in this
 * campaign. A round still being checked, or with nothing measured, is skipped.
 */
export function spamStreak(campaignId: number, accountId: number): { streak: number; firstRound: number; rounds: string[] } {
  const rows = getDb()
    .prepare(`SELECT round, status, COUNT(*) AS n FROM placement_checks WHERE campaign_id = ? AND smtp_account_id = ? GROUP BY round, status ORDER BY round DESC`)
    .all(campaignId, accountId) as { round: number; status: PlacementStatus; n: number }[]
  let streak = 0
  let firstRound = 0
  const parts: string[] = []
  for (const round of [...new Set(rows.map((r) => r.round))]) {
    const c = countsFrom(rows.filter((r) => r.round === round))
    if (c.pending > 0 || c.measured === 0) {
      if (streak === 0) continue
      break
    }
    if (c.inboxRate! >= SPAM_ROUND_THRESHOLD) break
    streak++
    firstRound = round
    parts.unshift(`${c.inbox} of ${c.measured}`)
  }
  return { streak, firstRound, rounds: parts }
}

/** Failed sending attempts in a row (newest first) for an account in a campaign, up to `limit`. */
export function failureStreak(campaignId: number, accountId: number, limit = FAILURE_STREAK): { streak: number; firstId: number; latest: string | null } {
  const rows = getDb()
    .prepare(`SELECT id, result, smtp_response FROM send_history WHERE campaign_id = ? AND smtp_account_id = ? AND result != 'bounced' ORDER BY id DESC LIMIT ?`)
    .all(campaignId, accountId, limit) as { id: number; result: string; smtp_response: string | null }[]
  let streak = 0
  let firstId = 0
  for (const r of rows) {
    if (r.result !== 'failed') break
    streak++
    firstId = r.id
  }
  return { streak, firstId, latest: rows[0]?.result === 'failed' ? rows[0].smtp_response : null }
}

interface CampaignRule {
  id: number
  name: string
  status: string
  strategy_config: string
  inbox_spam_action: string
  inbox_actions: string | null
}

const RULE_COLS = 'id, name, status, strategy_config, inbox_spam_action, inbox_actions'
const ACTIVE = ['running', 'scheduled', 'paused']
/** Inbox results arrive up to an hour after sending, so finished campaigns are still checked for a while. */
const RECENT_FINISHED = `(status = 'completed' AND completed_at >= datetime('now', '-2 hours'))`
const SHOW_FINISHED = `(status = 'completed' AND completed_at >= datetime('now', '-7 days'))`

function readCampaign(campaignId: number): CampaignRule | undefined {
  return getDb().prepare(`SELECT ${RULE_COLS} FROM campaigns WHERE id = ?`).get(campaignId) as CampaignRule | undefined
}

function configOf(c: CampaignRule): StrategyConfig | null {
  try {
    const cfg = JSON.parse(c.strategy_config || '{}') as StrategyConfig
    return Array.isArray(cfg.accountIds) ? cfg : null
  } catch {
    return null
  }
}

function accountName(id: number): string {
  return listAccounts().find((a) => a.id === id)?.name ?? `Account #${id}`
}

function record(c: CampaignRule, action: PlacementAction): void {
  const all = [...parseActions(c.inbox_actions), action]
  c.inbox_actions = JSON.stringify(all)
  getDb().prepare(`UPDATE campaigns SET inbox_actions = ? WHERE id = ?`).run(c.inbox_actions, c.id)
}

/**
 * Takes an account out of a campaign's rotation; other campaigns are not affected. If it is the
 * last account, the campaign is paused with a note instead: it never sends with no account.
 */
function removeFromCampaign(c: CampaignRule, accountId: number, base: Omit<PlacementAction, 'kind' | 'at'>, byUser: boolean, now: number): PlacementAction | null {
  const cfg = configOf(c)
  if (!cfg || !cfg.accountIds.includes(accountId)) return null
  const remaining = cfg.accountIds.filter((id) => id !== accountId)
  const action: PlacementAction = { ...base, kind: remaining.length === 0 ? 'paused_campaign' : byUser ? 'removed_by_user' : 'removed', at: new Date(now).toISOString() }
  const why = byUser ? 'you stopped using it in this campaign' : base.summary.charAt(0).toLowerCase() + base.summary.slice(1)
  if (remaining.length === 0) {
    getDb().prepare(`UPDATE campaigns SET status = 'paused', status_note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
      `Paused: ${base.accountName} is the only account left in this campaign, and ${why}. Fix the account, then resume or cancel.`,
      c.id
    )
  } else {
    getDb().prepare(`UPDATE campaigns SET strategy_config = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(JSON.stringify({ ...cfg, accountIds: remaining }), c.id)
  }
  record(c, action)
  addEvent(accountId, 'error', false, `Removed from campaign “${c.name}”: ${why}.`)
  log.warn(`Campaign #${c.id}: ${base.accountName} ${remaining.length ? 'removed from rotation' : 'was the last account; campaign paused'} (${why})`)
  return action
}

/**
 * The campaign's alert rule. An alert is raised (once per streak) when an account lands in spam
 * in SPAM_STREAK inbox tests in a row, or FAILURE_STREAK sending attempts in a row fail. With
 * 'remove_account' the account is also taken out of this campaign straight away.
 * Returns the actions taken.
 */
export function evaluateAccount(campaignId: number, accountId: number, now = Date.now()): PlacementAction[] {
  const c = readCampaign(campaignId)
  if (!c || (!ACTIVE.includes(c.status) && c.status !== 'completed')) return []
  const isActive = ACTIVE.includes(c.status)
  const cfg = configOf(c)
  if (!cfg || !cfg.accountIds.includes(accountId)) return []
  const seen = new Set(parseActions(c.inbox_actions).map((a) => `${a.accountId}:${a.key}`))
  const triggers: Omit<PlacementAction, 'kind' | 'at'>[] = []
  const spam = spamStreak(campaignId, accountId)
  if (spam.streak >= SPAM_STREAK) {
    triggers.push({
      reason: 'spam',
      campaignId,
      campaignName: c.name,
      accountId,
      accountName: accountName(accountId),
      key: `spam:${spam.firstRound}`,
      summary: `Landed in spam in ${spam.streak} inbox tests in a row (${spam.rounds.join(', then ')} test copies in the inbox)`
    })
  }
  const fail = failureStreak(campaignId, accountId)
  if (fail.streak >= FAILURE_STREAK) {
    triggers.push({
      reason: 'failures',
      campaignId,
      campaignName: c.name,
      accountId,
      accountName: accountName(accountId),
      key: `fail:${fail.firstId}`,
      summary: `${FAILURE_STREAK} sending attempts in a row failed${fail.latest ? ` (latest: ${fail.latest.slice(0, 140)})` : ''}`
    })
  }
  const out: PlacementAction[] = []
  for (const t of triggers) {
    if (seen.has(`${accountId}:${t.key}`)) continue // this streak was already reported
    if (c.inbox_spam_action === 'remove_account' && isActive) {
      const r = removeFromCampaign(c, accountId, t, false, now)
      if (r) out.push(r)
      break // the account is gone from this campaign
    }
    const action: PlacementAction = { ...t, kind: 'alert', at: new Date(now).toISOString() }
    record(c, action)
    addEvent(accountId, 'error', false, `Alert in campaign “${c.name}”: ${t.summary}.`)
    log.warn(`Campaign #${c.id}: ${t.accountName}: ${t.summary}`)
    out.push(action)
  }
  return out
}

/** Runs the alert rule for every account of every active campaign. */
export function evaluateAll(now = Date.now()): number {
  const rows = getDb().prepare(`SELECT ${RULE_COLS} FROM campaigns WHERE status IN ('running','scheduled','paused') OR ${RECENT_FINISHED}`).all() as unknown as CampaignRule[]
  let n = 0
  for (const c of rows) for (const id of configOf(c)?.accountIds ?? []) n += evaluateAccount(c.id, id, now).length
  return n
}

/** The user's decision on an alert. */
export function resolveAlert(campaignId: number, accountId: number, decision: 'stop' | 'disable' | 'keep', now = Date.now()): void {
  const c = readCampaign(campaignId)
  if (!c) return
  const alert = [...parseActions(c.inbox_actions)].reverse().find((a) => a.accountId === accountId && a.kind === 'alert')
  const base: Omit<PlacementAction, 'kind' | 'at'> = alert
    ? { reason: alert.reason, campaignId, campaignName: c.name, accountId, accountName: alert.accountName, key: alert.key, summary: alert.summary }
    : { reason: 'spam', campaignId, campaignName: c.name, accountId, accountName: accountName(accountId), key: 'manual', summary: 'Stopped by you' }
  if (decision === 'stop' && ACTIVE.includes(c.status)) {
    removeFromCampaign(c, accountId, base, true, now)
  } else if (decision === 'disable') {
    setStatus(accountId, 'disabled', `Disabled after an alert in campaign “${c.name}”`)
    record(c, { ...base, kind: 'disabled_by_user', at: new Date(now).toISOString() })
  } else {
    record(c, { ...base, kind: 'kept', at: new Date(now).toISOString() })
  }
}

/** Alerts still waiting for a decision: the account is active and still in the (active) campaign. */
export function openAlerts(campaignId?: number): PlacementAction[] {
  const rows = getDb()
    .prepare(`SELECT ${RULE_COLS} FROM campaigns WHERE inbox_actions IS NOT NULL AND (status IN ('running','scheduled','paused') OR ${SHOW_FINISHED})${campaignId ? ' AND id = ?' : ''}`)
    .all(...(campaignId ? [campaignId] : [])) as unknown as CampaignRule[]
  const active = new Set(listAccounts().filter((a) => a.status === 'active').map((a) => a.id))
  const out: PlacementAction[] = []
  for (const c of rows) {
    const cfg = configOf(c)
    const latest = new Map<number, PlacementAction>()
    for (const a of parseActions(c.inbox_actions)) latest.set(a.accountId, a)
    for (const a of latest.values()) {
      if (a.kind === 'alert' && cfg?.accountIds.includes(a.accountId) && active.has(a.accountId)) out.push({ ...a, campaignActive: ACTIVE.includes(c.status) })
    }
  }
  return out
}

// ---- Runner ----------------------------------------------------------------------------

interface QueuedRow {
  id: number
  campaign_id: number
  seed_id: number | null
  seed_email: string
  smtp_account_id: number | null
}

export class PlacementTester {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private stopped = false
  private readonly delays: number[]
  private readonly tickMs: number
  private readonly now: () => number

  constructor(o: PlacementOptions = {}) {
    this.delays = o.checkDelaysMs ?? DEFAULT_DELAYS
    this.tickMs = o.tickMs ?? 15_000
    this.now = o.now ?? Date.now
  }

  start(): void {
    this.stopped = false
    const loop = () => {
      if (this.stopped) return
      this.tick()
        .catch((err) => log.error('Placement tick failed', err))
        .finally(() => {
          if (!this.stopped) this.timer = setTimeout(loop, this.tickMs)
        })
    }
    this.timer = setTimeout(loop, 3000)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** One pass: give up on cancelled campaigns, send what is due, check what is due. */
  async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const before = this.fingerprint()
      this.closeAbandoned()
      this.queueRepeats()
      await this.sendDue()
      await this.checkDue()
      const acted = evaluateAll(this.now()) // alerts: spam twice in a row, or 100 failures in a row
      if (acted > 0 || this.fingerprint() !== before) notifyQueueChanged() // open pages refresh their inbox figures
    } finally {
      this.running = false
    }
  }

  /** Cheap summary of all check states; changes whenever a result arrives. */
  private fingerprint(): string {
    const r = getDb().prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(status IN ('queued','sent')), 0) AS p, COALESCE(MAX(checked_at), '') AS c, COALESCE(MAX(sent_at), '') AS s FROM placement_checks`).get() as { n: number; p: number; c: string; s: string }
    return `${r.n}:${r.p}:${r.c}:${r.s}`
  }

  /** Re-checks a campaign's pending copies now (the "Check now" button). */
  async checkNow(campaignId: number): Promise<void> {
    getDb().prepare(`UPDATE placement_checks SET next_check_at = ? WHERE campaign_id = ? AND status = 'sent'`).run(iso(this.now()), campaignId)
    await this.tick()
  }

  /** Accounts that never sent a real email in a finished campaign were not tested: drop their rows. */
  private closeAbandoned() {
    getDb()
      .prepare(
        `DELETE FROM placement_checks
          WHERE status = 'queued' AND campaign_id IN (SELECT id FROM campaigns WHERE status IN ('cancelled','failed','completed'))
            AND NOT EXISTS (SELECT 1 FROM send_history h WHERE h.campaign_id = placement_checks.campaign_id
                             AND h.smtp_account_id = placement_checks.smtp_account_id AND h.result = 'accepted')`
      )
      .run()
  }

  /**
   * Repeat tests: while a campaign runs, each account gets a new round of test copies after
   * every N real emails (N fixed at launch). A round waits until the previous one was sent,
   * so a slow or paused account never builds up a backlog of test emails.
   */
  queueRepeats(): number {
    const db = getDb()
    const rows = db
      .prepare(
        `SELECT p.campaign_id AS campaignId, p.smtp_account_id AS accountId, c.inbox_retest_every AS every, MAX(p.round) AS lastRound,
                SUM(p.status = 'queued') AS queued,
                (SELECT COUNT(*) FROM send_history h WHERE h.campaign_id = p.campaign_id AND h.smtp_account_id = p.smtp_account_id AND h.result = 'accepted') AS sent
           FROM placement_checks p JOIN campaigns c ON c.id = p.campaign_id
          WHERE c.status = 'running' AND c.inbox_test = 1 AND c.inbox_retest_every > 0 AND p.smtp_account_id IS NOT NULL
          GROUP BY p.campaign_id, p.smtp_account_id`
      )
      .all() as { campaignId: number; accountId: number; every: number; lastRound: number; queued: number; sent: number }[]
    const seeds = db.prepare(`SELECT id, email, provider FROM seed_mailboxes WHERE enabled = 1 ORDER BY id`).all() as { id: number; email: string; provider: string }[]
    if (!seeds.length) return 0
    const ins = db.prepare(`INSERT INTO placement_checks (campaign_id, seed_id, seed_email, seed_provider, smtp_account_id, round, after_sent) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    let queued = 0
    for (const r of rows) {
      if (Number(r.queued) > 0) continue // previous round not sent yet
      const next = Number(r.lastRound) + 1
      if (Number(r.sent) < (next - 1) * Number(r.every)) continue
      for (const s of seeds) ins.run(r.campaignId, s.id, s.email, s.provider, r.accountId, next, Number(r.sent))
      queued += seeds.length
      log.info(`Inbox test round ${next} queued for campaign #${r.campaignId}, account #${r.accountId} after ${r.sent} emails`)
    }
    return queued
  }

  private accountReady(accountId: number): boolean {
    const acc = listAccounts().find((a) => a.id === accountId)
    if (!acc || acc.status !== 'active') return false
    const engine = getEngine()
    if (!engine) return true
    const state = engine.accountAvailability().find((a) => a.id === accountId)?.state
    return state === undefined || state === 'ready' || state === 'sending'
  }

  private async sendDue() {
    if (getSetting('sendingPaused') || !isSendingAllowed()) return
    const db = getDb()
    // Only accounts that already delivered a real email of this campaign.
    const due = db
      .prepare(
        `SELECT p.id, p.campaign_id, p.seed_id, p.seed_email, p.smtp_account_id
           FROM placement_checks p JOIN campaigns c ON c.id = p.campaign_id
          WHERE p.status = 'queued' AND c.status IN ('running','completed','cancelled','failed') AND p.smtp_account_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM send_history h WHERE h.campaign_id = p.campaign_id AND h.smtp_account_id = p.smtp_account_id AND h.result = 'accepted')
          ORDER BY p.id LIMIT 20`
      )
      .all() as unknown as QueuedRow[]
    for (const row of due) {
      if (this.stopped) return
      if (!this.accountReady(row.smtp_account_id!)) continue
      await this.sendOne(row)
    }
  }

  private async sendOne(row: QueuedRow) {
    const db = getDb()
    const c = db
      .prepare(`SELECT id, subject, preheader, html_snapshot, sender_name, sender_email, reply_to, strategy_config, send_settings FROM campaigns WHERE id = ?`)
      .get(row.campaign_id) as { id: number; subject: string; preheader: string | null; html_snapshot: string | null; sender_name: string | null; sender_email: string | null; reply_to: string | null; strategy_config: string; send_settings: string | null }
    const accountId = row.smtp_account_id!
    const account = listAccounts().find((a) => a.id === accountId)
    if (!account) return
    let cfg: StrategyConfig = { accountIds: [], senderMode: 'account' }
    try {
      cfg = JSON.parse(c.strategy_config || '{}')
    } catch {
      // keep default
    }
    const fromEmail = cfg.senderMode === 'fixed' && c.sender_email ? c.sender_email : account.senderEmail
    const domain = fromEmail.split('@')[1] || 'mailstudio.local'
    const messageId = `<${randomUUID()}.inbox-test@${domain}>`
    try {
      const settings = JSON.parse(c.send_settings || '{}') as SendSettings
      const seedName = row.seed_email.split('@')[0]
      // The test copy is exactly what a recipient gets, personalised for the seed address.
      const { mail } = buildMessage(
        { campaignId: c.id, subject: c.subject, preheader: c.preheader ?? '', html: c.html_snapshot ?? '', senderName: c.sender_name || account.senderName, fromEmail, replyTo: c.reply_to || account.replyTo || '' },
        { id: null, email: row.seed_email, firstName: seedName, lastName: '', company: '', phone: '', country: '', customFields: {} },
        settings
      )
      const r = await sendMessage(configForAccount(accountId), { ...mail, messageId })
      addEvent(accountId, 'test_email', r.ok, r.ok ? `Inbox placement test copy sent to ${row.seed_email}` : `Inbox placement test copy failed: ${r.message}`, row.seed_email)
      if (r.ok) {
        db.prepare(
          `UPDATE placement_checks SET status = 'sent', message_id = ?, sent_at = ?, next_check_at = ?, detail = NULL,
             after_sent = CASE WHEN round = 1 THEN (SELECT COUNT(*) FROM send_history h WHERE h.campaign_id = ? AND h.smtp_account_id = ? AND h.result = 'accepted') ELSE after_sent END
           WHERE id = ?`
        ).run(
          messageId,
          sqlTs(this.now()),
          iso(this.now() + this.delays[0]),
          row.campaign_id,
          accountId,
          row.id
        )
      } else if (r.error?.retryable || r.error?.category === 'rate_limit') {
        db.prepare(`UPDATE placement_checks SET detail = ? WHERE id = ?`).run(`Will retry: ${r.message}`.slice(0, 300), row.id) // stays queued
      } else {
        db.prepare(`UPDATE placement_checks SET status = 'send_failed', detail = ? WHERE id = ?`).run(r.message.slice(0, 300), row.id)
      }
    } catch (err) {
      db.prepare(`UPDATE placement_checks SET status = 'send_failed', detail = ? WHERE id = ?`).run((err instanceof Error ? err.message : String(err)).slice(0, 300), row.id)
    }
  }

  private async checkDue() {
    const db = getDb()
    const due = db
      .prepare(`SELECT id, seed_id, message_id, sent_at, checks, campaign_id, smtp_account_id, round FROM placement_checks WHERE status = 'sent' AND next_check_at <= ? ORDER BY seed_id, id LIMIT 200`)
      .all(iso(this.now())) as { id: number; seed_id: number | null; message_id: string; sent_at: string; checks: number; campaign_id: number; smtp_account_id: number | null; round: number }[]
    const bySeed = new Map<number | null, typeof due>()
    for (const d of due) bySeed.set(d.seed_id, [...(bySeed.get(d.seed_id) ?? []), d])
    for (const [seedId, rows] of bySeed) {
      if (this.stopped) return
      if (seedId == null) {
        for (const r of rows) db.prepare(`UPDATE placement_checks SET status = 'check_failed', detail = 'The test mailbox was removed.' WHERE id = ?`).run(r.id)
        continue
      }
      let found: Map<string, { folder: string; kind: 'inbox' | 'spam' | 'other' }> | null = null
      let error: string | null = null
      try {
        found = await locateMessages(imapConfigForSeed(seedId), rows.map((r) => r.message_id))
        recordSeedCheck(seedId, true, null)
      } catch (err) {
        error = imapErrorMessage(err)
        recordSeedCheck(seedId, false, error)
        log.warn(`Inbox test mailbox #${seedId} could not be checked: ${error}`)
      }
      const now = this.now()
      for (const r of rows) {
        const hit = found?.get(r.message_id)
        const checks = r.checks + 1
        if (hit) {
          db.prepare(`UPDATE placement_checks SET status = ?, folder = ?, checked_at = ?, checks = ?, next_check_at = NULL, detail = NULL WHERE id = ?`).run(hit.kind, hit.folder, sqlTs(now), checks, r.id)
          continue
        }
        const last = checks >= this.delays.length
        if (last) {
          db.prepare(`UPDATE placement_checks SET status = ?, checked_at = ?, checks = ?, next_check_at = NULL, detail = ? WHERE id = ?`).run(
            error ? 'check_failed' : 'not_found',
            sqlTs(now),
            checks,
            error ?? 'Not in any folder of the test mailbox an hour after sending: the provider blocked or dropped it.',
            r.id
          )
        } else {
          db.prepare(`UPDATE placement_checks SET checked_at = ?, checks = ?, next_check_at = ?, detail = ? WHERE id = ?`).run(sqlTs(now), checks, iso(now + this.delays[checks]), error, r.id)
        }
      }
    }
  }
}

let tester: PlacementTester | null = null
export function getPlacementTester(): PlacementTester | null {
  return tester
}
export function setPlacementTester(t: PlacementTester | null): void {
  tester = t
}
