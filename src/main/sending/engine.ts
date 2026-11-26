import type { Transporter } from 'nodemailer'
import type { Strategy, StrategyConfig } from '@shared/campaigns'
import type { SubscriptionStatus } from '@shared/contacts'
import { getDb, transaction } from '../db/database'
import { createLogger } from '../logger'
import { recordEvent } from '../services/analytics'
import { getSetting } from '../services/settings'
import { addEvent, configForAccount, listAccounts, setStatus } from '../smtp/accounts'
import { createPooledTransport, sendWith, type SendResult } from '../smtp/transport'
import { syncSuppression } from '../contacts/repository'
import { buildMessage, type SendSettings } from '../campaigns/message'
import { copyRotationState, newRotationState, pickAccount, unavailableReason, type AccountState, type RotationState } from './allocator'

const log = createLogger('engine')

export interface EngineOptions {
  tickMs?: number
  now?: () => number
  /** Delay before retry n (1-based) for temporary recipient-level failures. */
  retryDelaysMs?: number[]
  /** Total attempts for temporary failures before giving up. */
  maxAttempts?: number
  /** How long an account rests after the provider throttles it. */
  cooldownMs?: number
  /** How long an account rests after it could not be reached. */
  unreachableCooldownMs?: number
  onChange?: () => void
}

export interface EngineStatus {
  paused: boolean
  inFlight: number
  sentLastHour: number
  running: { id: number; name: string; note: string | null }[]
  recoveredOnStart: number
}

interface CampaignRow {
  id: number
  name: string
  status: string
  subject: string
  preheader: string | null
  sender_name: string | null
  sender_email: string | null
  reply_to: string | null
  strategy: Strategy
  strategy_config: string
  rate_per_hour: number | null
  html_snapshot: string | null
  send_settings: string | null
  status_note: string | null
}

interface QueueItem {
  id: number
  campaign_id: number
  contact_id: number | null
  recipient_email: string
  attempts: number
}

const iso = (ms: number) => new Date(ms).toISOString()
/** SQLite CURRENT_TIMESTAMP-style UTC text ('YYYY-MM-DD HH:MM:SS') for history rows. */
const sqlTs = (ms: number) => iso(ms).slice(0, 19).replace('T', ' ')

export class SendingEngine {
  private timer: NodeJS.Timeout | null = null
  private ticking = false
  private stopped = true
  private readonly inFlight = new Map<number, Promise<void>>()
  private readonly busyAccounts = new Set<number>()
  private readonly transports = new Map<number, { t: Transporter; version: string }>()
  private readonly rotation = new Map<number, RotationState>()
  private readonly lastDispatch = new Map<number, number>()
  private recovered = 0
  private nextAt = 0
  /** Delay before the next regular tick; shortened when a campaign's rate allows sooner. */
  private wakeIn = 1000
  private readonly o: Required<Omit<EngineOptions, 'onChange'>> & Pick<EngineOptions, 'onChange'>

  constructor(opts: EngineOptions = {}) {
    this.o = {
      tickMs: opts.tickMs ?? 1000,
      now: opts.now ?? Date.now,
      retryDelaysMs: opts.retryDelaysMs ?? [5 * 60_000, 20 * 60_000],
      maxAttempts: opts.maxAttempts ?? 3,
      cooldownMs: opts.cooldownMs ?? 15 * 60_000,
      unreachableCooldownMs: opts.unreachableCooldownMs ?? 2 * 60_000,
      onChange: opts.onChange
    }
  }

  /**
   * Messages left 'processing' by a crash or power loss may or may not have
   * reached the server. They are marked for review instead of being resent.
   */
  recover(): number {
    const r = getDb()
      .prepare(
        `UPDATE send_queue SET status = 'failed', needs_review = 1, updated_at = CURRENT_TIMESTAMP,
           last_error = 'Mail Studio Pro stopped while this message was being sent, so it may already have been delivered. It was not resent automatically to avoid a duplicate. Retry it only if the recipient did not receive it.'
         WHERE status = 'processing'`
      )
      .run()
    this.recovered = Number(r.changes)
    if (this.recovered) log.warn(`Recovered ${this.recovered} message(s) interrupted mid-send; marked for review`)
    return this.recovered
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.recover()
    this.schedule(50)
    log.info('Sending engine started')
  }

  /** Runs the next tick after `ms` (an earlier request wins). */
  private schedule(ms: number): void {
    if (this.stopped) return
    const at = Date.now() + ms
    if (this.timer && this.nextAt <= at) return
    if (this.timer) clearTimeout(this.timer)
    this.nextAt = at
    this.timer = setTimeout(() => {
      this.timer = null
      this.tick()
        .catch((err) => log.error('Engine tick failed', err))
        .finally(() => this.schedule(this.wakeIn))
    }, ms)
  }

  /** Stops dispatching, waits for messages already being sent, closes connections. */
  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    await Promise.allSettled([...this.inFlight.values()])
    for (const { t } of this.transports.values()) t.close()
    this.transports.clear()
  }

  isBusy(): boolean {
    return this.inFlight.size > 0
  }

  /** Waits until nothing is in flight and no message is due (tests). */
  async drain(timeoutMs = 60_000): Promise<void> {
    const until = Date.now() + timeoutMs
    for (;;) {
      const dispatched = await this.tick()
      if (this.inFlight.size) await Promise.race([...this.inFlight.values()])
      else if (dispatched === 0) return
      if (Date.now() > until) throw new Error('drain timed out')
    }
  }

  private changed() {
    this.o.onChange?.()
  }

  // ---- Scheduling -----------------------------------------------------------

  /** One pass: start due campaigns, finish completed ones, dispatch what limits allow. Returns messages dispatched. */
  async tick(): Promise<number> {
    if (this.ticking) return 0
    this.ticking = true
    try {
      const now = this.o.now()
      this.wakeIn = this.o.tickMs
      const db = getDb()
      const started = db
        .prepare(
          `UPDATE campaigns SET status = 'running', started_at = COALESCE(started_at, ?), status_note = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE status = 'scheduled' AND scheduled_at <= ?`
        )
        .run(sqlTs(now), iso(now))
      if (Number(started.changes)) this.changed()
      this.finishCampaigns(now)

      if (getSetting('sendingPaused') || !sendingGate()) return 0
      let capacity = Math.min(Math.max(getSetting('maxConcurrentSends'), 1), 5) - this.inFlight.size
      if (capacity <= 0) return 0

      const campaigns = db.prepare(`SELECT * FROM campaigns WHERE status = 'running' ORDER BY started_at, id`).all() as unknown as CampaignRow[]
      if (!campaigns.length) return 0
      const accounts = this.accountStates()
      let dispatched = 0

      for (const c of campaigns) {
        while (capacity > 0) {
          if (!this.rateAllows(c, now)) break
          const item = db
            .prepare(
              `SELECT id, campaign_id, contact_id, recipient_email, attempts FROM send_queue
                WHERE campaign_id = ? AND status IN ('pending', 'retryable') AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
                ORDER BY id LIMIT 1`
            )
            .get(c.id, iso(now)) as QueueItem | undefined
          if (!item) break
          const cfg = parseConfig(c.strategy_config)
          // Pick on a copy and commit only if we really dispatch, so waiting for a busy
          // account never skips its turn.
          const rot = copyRotationState(this.rotation.get(c.id) ?? newRotationState())
          const pick = pickAccount(c.strategy, cfg.accountIds, accounts, rot, now)
          if (!pick.ok) {
            if (pick.kind === 'blocked') {
              this.note(c, 'None of the selected SMTP accounts can send (all paused or disabled). Fix them on the SMTP Accounts page, then resume.', 'paused')
            } else {
              this.note(c, waitingNote(pick.reasons))
            }
            break
          }
          const acc = accounts.get(pick.accountId)!
          if (acc.busy) break // its turn: wait for the account to finish its current message
          if (!this.claim(item, pick.accountId)) continue
          this.rotation.set(c.id, rot)
          if (c.status_note) this.note(c, null)
          acc.busy = true
          acc.lastHour++
          acc.today++
          this.lastDispatch.set(c.id, now)
          capacity--
          dispatched++
          const p = this.send(item, c, cfg, pick.accountId).finally(() => {
            this.inFlight.delete(item.id)
            this.busyAccounts.delete(pick.accountId)
            this.changed()
            this.schedule(10) // an account is free again: dispatch the next message promptly
          })
          this.inFlight.set(item.id, p)
          this.busyAccounts.add(pick.accountId)
        }
      }
      if (dispatched) this.changed()
      return dispatched
    } finally {
      this.ticking = false
    }
  }

  private accountStates(): Map<number, AccountState> {
    const cooldowns = new Map(
      (getDb().prepare('SELECT id, cooldown_until FROM smtp_accounts').all() as { id: number; cooldown_until: string | null }[]).map((r) => [
        r.id,
        r.cooldown_until ? Date.parse(r.cooldown_until) : null
      ])
    )
    return new Map(
      listAccounts().map((a) => [
        a.id,
        {
          id: a.id,
          status: a.status,
          hourlyLimit: a.hourlyLimit,
          dailyLimit: a.dailyLimit,
          weight: a.weight,
          lastHour: a.usage.lastHour,
          today: a.usage.today,
          cooldownUntil: cooldowns.get(a.id) ?? null,
          busy: this.busyAccounts.has(a.id)
        }
      ])
    )
  }

  /** Campaign rate: at most rate_per_hour messages per rolling hour, evenly spaced. */
  private rateAllows(c: CampaignRow, now: number): boolean {
    if (!c.rate_per_hour) return true
    const spacing = 3_600_000 / c.rate_per_hour
    let last = this.lastDispatch.get(c.id)
    if (last === undefined) {
      const r = getDb().prepare(`SELECT MAX(created_at) AS t FROM send_history WHERE campaign_id = ?`).get(c.id) as { t: string | null }
      last = r.t ? Date.parse(r.t.replace(' ', 'T') + 'Z') : 0
      this.lastDispatch.set(c.id, last)
    }
    if (now - last < spacing) {
      this.wakeIn = Math.max(10, Math.min(this.wakeIn, Math.ceil(last + spacing - now)))
      return false
    }
    const inHour = getDb()
      .prepare(`SELECT COUNT(*) AS n FROM send_history WHERE campaign_id = ? AND result != 'bounced' AND created_at >= ?`)
      .get(c.id, sqlTs(now - 3_600_000)) as { n: number }
    return Number(inHour.n) < c.rate_per_hour
  }

  /** Marks the item as being sent. The status guard makes a double dispatch impossible. */
  private claim(item: QueueItem, accountId: number): boolean {
    const r = getDb()
      .prepare(
        `UPDATE send_queue SET status = 'processing', attempts = attempts + 1, smtp_account_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND status IN ('pending', 'retryable')`
      )
      .run(accountId, item.id)
    return Number(r.changes) === 1
  }

  private note(c: CampaignRow, text: string | null, status?: 'paused') {
    if (c.status_note === text && !status) return
    c.status_note = text
    getDb()
      .prepare(`UPDATE campaigns SET status_note = ?, status = COALESCE(?, status), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(text, status ?? null, c.id)
    if (status) log.warn(`Campaign #${c.id} paused: ${text}`)
    this.changed()
  }

  private finishCampaigns(now: number) {
    const db = getDb()
    const done = db
      .prepare(
        `SELECT c.id,
           (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id AND q.status = 'accepted') AS accepted,
           (SELECT COUNT(*) FROM send_queue q WHERE q.campaign_id = c.id AND q.status IN ('failed','permanently_failed')) AS failed
         FROM campaigns c
        WHERE c.status = 'running'
          AND NOT EXISTS (SELECT 1 FROM send_queue q WHERE q.campaign_id = c.id AND q.status IN ('pending','retryable','processing'))`
      )
      .all() as { id: number; accepted: number; failed: number }[]
    for (const d of done) {
      const status = Number(d.accepted) === 0 && Number(d.failed) > 0 ? 'failed' : 'completed'
      db.prepare(`UPDATE campaigns SET status = ?, completed_at = ?, status_note = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(status, sqlTs(now), d.id)
      recordEvent(status === 'completed' ? 'campaign_completed' : 'campaign_failed', { accepted: Number(d.accepted), failed: Number(d.failed) })
      log.info(`Campaign #${d.id} ${status}: ${d.accepted} accepted, ${d.failed} failed`)
      this.rotation.delete(d.id)
      this.lastDispatch.delete(d.id)
      this.changed()
    }
  }

  // ---- Sending one message ----------------------------------------------------

  private transportFor(accountId: number): Transporter {
    const row = getDb().prepare('SELECT updated_at FROM smtp_accounts WHERE id = ?').get(accountId) as { updated_at: string }
    const cached = this.transports.get(accountId)
    if (cached && cached.version === row.updated_at) return cached.t
    cached?.t.close()
    const t = createPooledTransport(configForAccount(accountId))
    this.transports.set(accountId, { t, version: row.updated_at })
    return t
  }

  private dropTransport(accountId: number) {
    this.transports.get(accountId)?.t.close()
    this.transports.delete(accountId)
  }

  private async send(item: QueueItem, c: CampaignRow, cfg: StrategyConfig, accountId: number): Promise<void> {
    const db = getDb()
    // Re-check consent at send time: people can unsubscribe after the campaign was confirmed.
    const contact = db
      .prepare(
        `SELECT c.id, c.email, c.first_name, c.last_name, c.company, c.phone, c.country, c.custom_fields, c.subscription_status, s.id AS supp
           FROM contacts c LEFT JOIN suppression_list s ON s.email = c.email WHERE c.email = ?`
      )
      .get(item.recipient_email) as
      | { id: number; email: string; first_name: string | null; last_name: string | null; company: string | null; phone: string | null; country: string | null; custom_fields: string; subscription_status: SubscriptionStatus; supp: number | null }
      | undefined
    if (!contact || contact.subscription_status !== 'subscribed' || contact.supp) {
      const why = !contact ? 'the contact was deleted' : contact.supp ? 'the address is on the suppression list' : `the contact is now ${contact.subscription_status}`
      db.prepare(`UPDATE send_queue SET status = 'cancelled', attempts = attempts - 1, last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
        `Not sent: ${why} since the campaign was confirmed.`,
        item.id
      )
      return
    }

    const account = listAccounts().find((a) => a.id === accountId)!
    let result: SendResult
    try {
      const settings = JSON.parse(c.send_settings || '{}') as SendSettings
      const { mail } = buildMessage(
        {
          campaignId: c.id,
          subject: c.subject,
          preheader: c.preheader ?? '',
          html: c.html_snapshot ?? '',
          senderName: c.sender_name || account.senderName,
          fromEmail: cfg.senderMode === 'fixed' && c.sender_email ? c.sender_email : account.senderEmail,
          replyTo: c.reply_to || account.replyTo || ''
        },
        {
          id: contact.id,
          email: contact.email,
          firstName: contact.first_name,
          lastName: contact.last_name,
          company: contact.company,
          phone: contact.phone,
          country: contact.country,
          customFields: safeJson(contact.custom_fields)
        },
        settings
      )
      result = await sendWith(this.transportFor(accountId), mail)
    } catch (err) {
      // Building the message or opening the account failed before anything was sent.
      const message = err instanceof Error ? err.message : String(err)
      log.error(`Could not prepare message ${item.id}`, err)
      db.prepare(`UPDATE send_queue SET status = 'retryable', attempts = attempts - 1, next_attempt_at = ?, last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
        iso(this.o.now() + 60_000),
        message.slice(0, 500),
        item.id
      )
      setStatus(accountId, 'error', message.slice(0, 200))
      return
    }
    this.record(item, c, accountId, result)
  }

  private record(item: QueueItem, c: CampaignRow, accountId: number, r: SendResult) {
    crashBeforeRecordForTests(r.ok)
    const db = getDb()
    const now = this.o.now()
    const attempts = item.attempts + 1
    const history = db.prepare(
      `INSERT INTO send_history (queue_id, campaign_id, smtp_account_id, recipient_email, result, smtp_response, error_code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const setItem = (status: string, fields: { error?: string | null; next?: number | null; review?: boolean; refundAttempt?: boolean; messageId?: string | null }) =>
      db
        .prepare(
          `UPDATE send_queue SET status = ?, last_error = ?, next_attempt_at = ?, needs_review = ?, message_id = COALESCE(?, message_id),
             attempts = attempts - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
        )
        .run(status, fields.error ?? null, fields.next ? iso(fields.next) : null, fields.review ? 1 : 0, fields.messageId ?? null, fields.refundAttempt ? 1 : 0, item.id)

    const after: (() => void)[] = []
    transaction(() => {
      if (r.ok) {
        setItem('accepted', { messageId: r.messageId ?? null })
        history.run(item.id, c.id, accountId, item.recipient_email, 'accepted', (r.response ?? '').slice(0, 300), null, sqlTs(now))
        return
      }
      const e = r.error!
      const detail = `${e.message}${e.hint ? ` — ${e.hint}` : ''}`.slice(0, 600)
      const fail = (code: string) => history.run(item.id, c.id, accountId, item.recipient_email, 'failed', e.message.slice(0, 300), code, sqlTs(now))

      if (e.ambiguous) {
        // Duplicate protection: the server may have the message. A person decides.
        setItem('failed', { error: `Connection lost while sending, so the message may have been delivered. Not resent automatically to avoid a duplicate. (${e.message})`, review: true })
        fail('ambiguous')
        this.dropTransport(accountId)
        return
      }
      if (e.category === 'auth' || e.category === 'tls' || (e.category === 'rejected' && e.pauseAccount)) {
        // The account itself cannot send: pause it, and let another account take the message.
        fail(e.category)
        setItem('retryable', { error: detail, next: now, refundAttempt: true })
        db.prepare(`UPDATE smtp_accounts SET last_error = ?, last_error_at = CURRENT_TIMESTAMP WHERE id = ?`).run(detail, accountId)
        after.push(() => {
          setStatus(accountId, 'paused', `${e.category} error while sending`)
          addEvent(accountId, 'error', false, `Paused automatically: ${detail}`)
        })
        this.dropTransport(accountId)
        return
      }
      if (e.category === 'rate_limit' && e.pauseAccount) {
        fail('throttled')
        setItem('retryable', { error: detail, next: now, refundAttempt: true })
        after.push(() => this.coolDown(accountId, this.o.cooldownMs, `Provider is limiting this account: ${e.message}`))
        return
      }
      if (e.category === 'connection' || e.category === 'timeout') {
        // Failed before the message was handed over, so it is safe to retry elsewhere.
        fail(e.category)
        setItem('retryable', { error: detail, next: now, refundAttempt: true })
        after.push(() => this.coolDown(accountId, this.o.unreachableCooldownMs, `Could not reach the server: ${e.message}`))
        this.dropTransport(accountId)
        return
      }
      if (e.hardBounce) {
        fail('hard_bounce')
        history.run(item.id, c.id, accountId, item.recipient_email, 'bounced', e.message.slice(0, 300), 'hard_bounce', sqlTs(now))
        setItem('permanently_failed', { error: `Address does not exist (hard bounce): ${e.message}` })
        db.prepare(`UPDATE contacts SET subscription_status = 'bounced', updated_at = CURRENT_TIMESTAMP WHERE email = ?`).run(item.recipient_email)
        syncSuppression(item.recipient_email, 'bounced', `Hard bounce in campaign “${c.name}”`)
        return
      }
      if (e.category === 'rejected' || e.category === 'config') {
        fail(e.category)
        setItem('permanently_failed', { error: detail })
        return
      }
      // Temporary, recipient-level or unknown: retry with backoff, then give up.
      fail(e.category ?? 'unknown')
      if (attempts >= this.o.maxAttempts) {
        setItem('permanently_failed', { error: `Gave up after ${attempts} attempts: ${detail}` })
      } else {
        const delay = this.o.retryDelaysMs[Math.min(attempts - 1, this.o.retryDelaysMs.length - 1)]
        setItem('retryable', { error: detail, next: now + delay })
      }
    })
    for (const fn of after) fn()
    if (!r.ok) recordEvent('send_error', { category: r.error?.category ?? 'unknown' })
  }

  private coolDown(accountId: number, ms: number, reason: string) {
    const until = iso(this.o.now() + ms)
    getDb().prepare(`UPDATE smtp_accounts SET cooldown_until = ?, last_error = ?, last_error_at = CURRENT_TIMESTAMP WHERE id = ?`).run(until, reason.slice(0, 500), accountId)
    addEvent(accountId, 'error', false, `${reason}. Resting until ${new Date(until).toLocaleTimeString()}.`)
    log.warn(`Account #${accountId} cooling down until ${until}: ${reason}`)
  }

  // ---- Status ------------------------------------------------------------------

  status(): EngineStatus {
    const db = getDb()
    const sent = db
      .prepare(`SELECT COUNT(*) AS n FROM send_history WHERE result = 'accepted' AND created_at >= ?`)
      .get(sqlTs(this.o.now() - 3_600_000)) as { n: number }
    const running = db.prepare(`SELECT id, name, status_note AS note FROM campaigns WHERE status = 'running' ORDER BY started_at, id`).all() as {
      id: number
      name: string
      note: string | null
    }[]
    return { paused: getSetting('sendingPaused'), inFlight: this.inFlight.size, sentLastHour: Number(sent.n), running, recoveredOnStart: this.recovered }
  }

  /** Available, busy, at a limit or cooling down — for the queue page. */
  accountAvailability(): { id: number; name: string; state: string }[] {
    const now = this.o.now()
    return [...this.accountStates().values()].map((a) => {
      const name = listAccounts().find((x) => x.id === a.id)?.name ?? `#${a.id}`
      const r = unavailableReason(a, now)
      const label =
        r === null
          ? 'ready'
          : r === 'cooldown'
            ? `resting until ${new Date(a.cooldownUntil!).toLocaleTimeString()}`
            : r === 'hourly_limit'
              ? 'hourly limit reached'
              : r === 'daily_limit'
                ? 'daily limit reached'
                : r === 'busy'
                  ? 'sending'
                  : a.status
      return { id: a.id, name, state: label }
    })
  }
}

function parseConfig(s: string): StrategyConfig {
  try {
    const o = JSON.parse(s || '{}')
    return { accountIds: Array.isArray(o.accountIds) ? o.accountIds : [], senderMode: o.senderMode === 'fixed' ? 'fixed' : 'account' }
  } catch {
    return { accountIds: [], senderMode: 'account' }
  }
}

function safeJson(s: string): Record<string, string> {
  try {
    return JSON.parse(s || '{}')
  } catch {
    return {}
  }
}

function waitingNote(reasons: Record<number, string>): string {
  const v = Object.values(reasons)
  if (v.every((r) => r === 'busy')) return 'Sending…'
  if (v.includes('cooldown')) return 'Waiting: the provider asked an account to slow down. Sending resumes automatically.'
  if (v.includes('hourly_limit')) return 'Waiting: the selected accounts reached the hourly limits you set. Sending resumes automatically.'
  if (v.includes('daily_limit')) return 'Waiting: the selected accounts reached the daily limits you set. Sending resumes tomorrow.'
  return 'Waiting for an available account.'
}

let engine: SendingEngine | null = null

/** Licence check: false stops all dispatching (a deactivated or expired key). Default: allowed. */
let sendingGate: () => boolean = () => true
export function setSendingGate(fn: () => boolean): void {
  sendingGate = fn
}
export function isSendingAllowed(): boolean {
  return sendingGate()
}
export function getEngine(): SendingEngine | null {
  return engine
}
export function setEngine(e: SendingEngine | null): void {
  engine = e
}

let acceptedForCrash = 0
/**
 * Test-only (MSP_E2E_CRASH_BEFORE_RECORD=N): terminate the process right after
 * the N-th message was accepted by the server but before it is recorded, the
 * worst possible moment for duplicate protection.
 */
function crashBeforeRecordForTests(ok: boolean) {
  const n = Number(process.env['MSP_E2E_CRASH_BEFORE_RECORD'] ?? 0)
  if (n && ok && ++acceptedForCrash >= n) {
    log.warn(`MSP_E2E_CRASH_BEFORE_RECORD reached (${n}); terminating abruptly before recording`)
    process.kill(process.pid, 'SIGKILL') // immediate, like a power cut (process.exit lets code keep running in Electron)
  }
}
