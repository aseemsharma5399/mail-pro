import type {
  SmtpAccount,
  SmtpAccountEvent,
  SmtpAccountInput,
  SmtpAccountStatus,
  SmtpHistoryRow
} from '@shared/smtp'
import { PROVIDER_PRESETS, validateAccountInput } from '@shared/smtp'
import { getDb, transaction } from '../db/database'
import { decryptSecret, encryptSecret } from './secrets'
import { UserError } from '../userError'
import type { SmtpSecret, TransportConfig } from './transport'

// Persistence for SMTP accounts. Secrets are encrypted before they reach SQLite
// and are never returned to the renderer.

interface Row {
  id: number
  name: string
  provider: SmtpAccount['provider']
  sender_name: string
  sender_email: string
  reply_to: string | null
  host: string
  port: number
  encryption: SmtpAccount['encryption']
  username: string
  auth_method: SmtpAccount['authMethod']
  secret_encrypted: string | null
  oauth_client_id: string | null
  oauth_token_url: string | null
  allow_self_signed: number
  hourly_limit: number | null
  daily_limit: number | null
  weight: number
  status: SmtpAccountStatus
  last_error: string | null
  last_error_at: string | null
  last_tested_at: string | null
  last_test_ok: number | null
  created_at: string
  updated_at: string
}

export class ValidationError extends Error {
  constructor(public fields: Record<string, string>) {
    super(Object.values(fields)[0] ?? 'Invalid input')
    this.name = 'ValidationError'
  }
}

/** Attempts counted against an account's limits: campaign sends (not bounce reports) and successful test emails. */
export function getUsage(accountId: number): { lastHour: number; today: number } {
  const row = getDb()
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM send_history WHERE smtp_account_id = :id AND result != 'bounced'
             AND created_at >= datetime('now', '-1 hour'))
         + (SELECT COUNT(*) FROM smtp_account_events WHERE account_id = :id AND kind = 'test_email' AND success = 1
             AND created_at >= datetime('now', '-1 hour')) AS lastHour,
         (SELECT COUNT(*) FROM send_history WHERE smtp_account_id = :id AND result != 'bounced'
             AND created_at >= datetime('now', 'localtime', 'start of day', 'utc'))
         + (SELECT COUNT(*) FROM smtp_account_events WHERE account_id = :id AND kind = 'test_email' AND success = 1
             AND created_at >= datetime('now', 'localtime', 'start of day', 'utc')) AS today`
    )
    .get({ id: accountId }) as { lastHour: number; today: number }
  return { lastHour: Number(row.lastHour), today: Number(row.today) }
}

function toAccount(r: Row): SmtpAccount {
  return {
    id: r.id,
    name: r.name,
    provider: r.provider,
    senderName: r.sender_name,
    senderEmail: r.sender_email,
    replyTo: r.reply_to,
    host: r.host,
    port: r.port,
    encryption: r.encryption,
    username: r.username,
    authMethod: r.auth_method,
    hasSecret: !!r.secret_encrypted,
    oauthClientId: r.oauth_client_id,
    oauthTokenUrl: r.oauth_token_url,
    allowSelfSigned: r.allow_self_signed === 1,
    hourlyLimit: r.hourly_limit,
    dailyLimit: r.daily_limit,
    weight: r.weight,
    status: r.status,
    lastError: r.last_error,
    lastErrorAt: r.last_error_at,
    lastTestedAt: r.last_tested_at,
    lastTestOk: r.last_test_ok === null ? null : r.last_test_ok === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    usage: getUsage(r.id)
  }
}

function getRow(id: number): Row {
  const row = getDb().prepare('SELECT * FROM smtp_accounts WHERE id = ?').get(id) as Row | undefined
  if (!row) throw new UserError('SMTP account not found. It may have been deleted.')
  return row
}

export function listAccounts(): SmtpAccount[] {
  const rows = getDb().prepare('SELECT * FROM smtp_accounts ORDER BY created_at, id').all() as unknown as Row[]
  return rows.map(toAccount)
}

export function getAccount(id: number): SmtpAccount {
  return toAccount(getRow(id))
}

/** Normalises form input: trims text, applies provider-fixed values. */
function normalise(input: SmtpAccountInput): SmtpAccountInput {
  const preset = PROVIDER_PRESETS[input.provider]
  return {
    ...input,
    name: input.name.trim(),
    senderName: input.senderName.trim(),
    senderEmail: input.senderEmail.trim().toLowerCase(),
    replyTo: input.replyTo.trim().toLowerCase(),
    host: input.host.trim().toLowerCase(),
    username: input.username.trim(),
    oauthClientId: input.oauthClientId.trim(),
    oauthClientSecret: input.oauthClientSecret.trim(),
    oauthRefreshToken: input.oauthRefreshToken.trim(),
    oauthTokenUrl: input.oauthTokenUrl.trim() || preset.oauthTokenUrl || '',
    allowSelfSigned: input.provider === 'custom' ? input.allowSelfSigned : false
  }
}

/** Builds the secret to store: new values override, blanks keep what was stored. */
function mergeSecret(input: SmtpAccountInput, existing: SmtpSecret): SmtpSecret {
  if (input.authMethod === 'oauth2') {
    return {
      oauthClientSecret: input.oauthClientSecret || existing.oauthClientSecret,
      oauthRefreshToken: input.oauthRefreshToken || existing.oauthRefreshToken
    }
  }
  return { password: input.password || existing.password }
}

function secretComplete(input: SmtpAccountInput, s: SmtpSecret): boolean {
  return input.authMethod === 'oauth2' ? !!(s.oauthClientSecret && s.oauthRefreshToken) : !!s.password
}

/**
 * Resolves form input (+ optional existing id) into a transport config.
 * Used by "Test connection" before saving, so it validates the same way as save.
 */
export function configFromInput(raw: SmtpAccountInput, existingId?: number): TransportConfig {
  const input = normalise(raw)
  let existing: SmtpSecret = {}
  if (existingId) {
    const row = getRow(existingId)
    // Switching between password and OAuth2 must not reuse the other kind of secret.
    if (row.auth_method === input.authMethod || (row.auth_method !== 'oauth2' && input.authMethod !== 'oauth2')) {
      existing = decryptSecret(row.secret_encrypted)
    }
  }
  const secret = mergeSecret(input, existing)
  const errors = validateAccountInput(input, { isUpdate: !!existingId, hasStoredSecret: secretComplete(input, secret) })
  if (Object.keys(errors).length) throw new ValidationError(errors as Record<string, string>)
  return {
    host: input.host,
    port: input.port,
    encryption: input.encryption,
    username: input.username,
    authMethod: input.authMethod,
    oauthClientId: input.oauthClientId || null,
    oauthTokenUrl: input.oauthTokenUrl || null,
    allowSelfSigned: input.allowSelfSigned,
    secret
  }
}

export function configForAccount(id: number): TransportConfig {
  const r = getRow(id)
  return {
    host: r.host,
    port: r.port,
    encryption: r.encryption,
    username: r.username,
    authMethod: r.auth_method,
    oauthClientId: r.oauth_client_id,
    oauthTokenUrl: r.oauth_token_url,
    allowSelfSigned: r.allow_self_signed === 1,
    secret: decryptSecret(r.secret_encrypted)
  }
}

export function createAccount(raw: SmtpAccountInput): SmtpAccount {
  const input = normalise(raw)
  const cfg = configFromInput(input)
  const id = transaction(() => {
    const r = getDb()
      .prepare(
        `INSERT INTO smtp_accounts
          (name, provider, sender_name, sender_email, reply_to, host, port, encryption, username, auth_method,
           secret_encrypted, oauth_client_id, oauth_token_url, allow_self_signed, hourly_limit, daily_limit, weight, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
      )
      .run(
        input.name,
        input.provider,
        input.senderName,
        input.senderEmail,
        input.replyTo || null,
        input.host,
        input.port,
        input.encryption,
        input.username,
        input.authMethod,
        encryptSecret(cfg.secret),
        input.authMethod === 'oauth2' ? input.oauthClientId : null,
        input.authMethod === 'oauth2' ? input.oauthTokenUrl : null,
        input.allowSelfSigned ? 1 : 0,
        input.hourlyLimit,
        input.dailyLimit,
        input.weight
      )
    return Number(r.lastInsertRowid)
  })
  return getAccount(id)
}

export function updateAccount(id: number, raw: SmtpAccountInput): SmtpAccount {
  const input = normalise(raw)
  const cfg = configFromInput(input, id)
  transaction(() => {
    getDb()
      .prepare(
        `UPDATE smtp_accounts SET
           name = ?, provider = ?, sender_name = ?, sender_email = ?, reply_to = ?, host = ?, port = ?, encryption = ?,
           username = ?, auth_method = ?, secret_encrypted = ?, oauth_client_id = ?, oauth_token_url = ?,
           allow_self_signed = ?, hourly_limit = ?, daily_limit = ?, weight = ?,
           last_tested_at = NULL, last_test_ok = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(
        input.name,
        input.provider,
        input.senderName,
        input.senderEmail,
        input.replyTo || null,
        input.host,
        input.port,
        input.encryption,
        input.username,
        input.authMethod,
        encryptSecret(cfg.secret),
        input.authMethod === 'oauth2' ? input.oauthClientId : null,
        input.authMethod === 'oauth2' ? input.oauthTokenUrl : null,
        input.allowSelfSigned ? 1 : 0,
        input.hourlyLimit,
        input.dailyLimit,
        input.weight,
        id
      )
  })
  return getAccount(id)
}

/** Deletes the account. Campaign history rows keep their data; their account link becomes NULL. */
export function deleteAccount(id: number): void {
  getRow(id)
  getDb().prepare('DELETE FROM smtp_accounts WHERE id = ?').run(id)
}

export function setStatus(id: number, status: SmtpAccountStatus, reason: string): SmtpAccount {
  const before = getRow(id)
  if (before.status !== status) {
    transaction(() => {
      getDb()
        .prepare('UPDATE smtp_accounts SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(status, id)
      addEvent(id, 'status_change', true, `${before.status} → ${status}: ${reason}`)
    })
  }
  return getAccount(id)
}

export function addEvent(
  accountId: number,
  kind: SmtpAccountEvent['kind'],
  success: boolean,
  message: string,
  recipient?: string
): void {
  getDb()
    .prepare('INSERT INTO smtp_account_events (account_id, kind, success, message, recipient) VALUES (?, ?, ?, ?, ?)')
    .run(accountId, kind, success ? 1 : 0, message.slice(0, 1000), recipient ?? null)
}

export function recordTestOutcome(id: number, ok: boolean, message: string): void {
  if (ok) {
    getDb()
      .prepare('UPDATE smtp_accounts SET last_tested_at = CURRENT_TIMESTAMP, last_test_ok = 1 WHERE id = ?')
      .run(id)
  } else {
    getDb()
      .prepare(
        `UPDATE smtp_accounts SET last_tested_at = CURRENT_TIMESTAMP, last_test_ok = 0,
           last_error = ?, last_error_at = CURRENT_TIMESTAMP WHERE id = ?`
      )
      .run(message.slice(0, 1000), id)
  }
}

interface EventRow {
  id: number
  kind: SmtpAccountEvent['kind']
  success: number
  message: string
  created_at: string
}

const toEvent = (r: EventRow): SmtpAccountEvent => ({
  id: r.id,
  kind: r.kind,
  success: r.success === 1,
  message: r.message,
  createdAt: r.created_at
})

export function listEvents(accountId: number, limit = 30, onlyFailures = false): SmtpAccountEvent[] {
  const rows = getDb()
    .prepare(
      `SELECT id, kind, success, message, created_at FROM smtp_account_events
        WHERE account_id = ? ${onlyFailures ? 'AND success = 0' : ''}
        ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(accountId, limit) as unknown as EventRow[]
  return rows.map(toEvent)
}

/** Campaign sends (from phase 5/6) and test emails, newest first. */
export function listHistory(accountId: number, limit = 50): SmtpHistoryRow[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM (
         SELECT id, 'campaign' AS source, recipient_email AS recipient, result, smtp_response AS detail, created_at
           FROM send_history WHERE smtp_account_id = :id
         UNION ALL
         SELECT id, 'test_email' AS source, COALESCE(recipient, '') AS recipient,
                CASE success WHEN 1 THEN 'accepted' ELSE 'failed' END AS result, message AS detail, created_at
           FROM smtp_account_events WHERE account_id = :id AND kind = 'test_email'
       ) ORDER BY created_at DESC, id DESC LIMIT :limit`
    )
    .all({ id: accountId, limit }) as unknown as (Omit<SmtpHistoryRow, 'createdAt'> & { created_at: string })[]
  return rows.map(({ created_at, ...r }) => ({ ...r, createdAt: created_at }))
}

export function getAccountStats(accountId: number) {
  const r = getDb()
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM send_history WHERE smtp_account_id = :id AND result = 'accepted') AS accepted,
         (SELECT COUNT(*) FROM send_history WHERE smtp_account_id = :id AND result = 'failed') AS failed,
         (SELECT COUNT(*) FROM send_history WHERE smtp_account_id = :id AND result = 'bounced') AS bounced,
         (SELECT COUNT(*) FROM smtp_account_events WHERE account_id = :id AND kind = 'test_email') AS testEmails`
    )
    .get({ id: accountId }) as Record<string, number>
  const usage = getUsage(accountId)
  return {
    accepted: Number(r.accepted),
    failed: Number(r.failed),
    bounced: Number(r.bounced),
    testEmails: Number(r.testEmails),
    lastHour: usage.lastHour,
    today: usage.today
  }
}
