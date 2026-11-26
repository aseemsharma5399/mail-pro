import type { ImapSecurity, SeedMailbox, SeedMailboxInput, SeedProvider } from '@shared/inbox'
import { isValidEmail } from '@shared/smtp'
import { getDb } from '../db/database'
import { decryptSecret, encryptSecret } from '../smtp/secrets'
import { UserError } from '../userError'
import type { ImapConfig } from './imap'

// Seed (test) mailboxes. Passwords are encrypted with the same Windows-protected
// storage as SMTP passwords and never leave the main process.

interface Row {
  id: number
  name: string
  provider: SeedProvider
  email: string
  imap_host: string
  imap_port: number
  imap_security: ImapSecurity
  username: string
  secret_encrypted: string | null
  allow_self_signed: number
  enabled: number
  last_check_at: string | null
  last_check_ok: number | null
  last_error: string | null
  created_at: string
}

const PROVIDERS: SeedProvider[] = ['gmail', 'outlook', 'yahoo', 'icloud', 'custom']
const SECURITY: ImapSecurity[] = ['ssl', 'starttls', 'none']

function toSeed(r: Row): SeedMailbox {
  return {
    id: r.id,
    name: r.name,
    provider: r.provider,
    email: r.email,
    imapHost: r.imap_host,
    imapPort: r.imap_port,
    imapSecurity: r.imap_security,
    username: r.username,
    allowSelfSigned: !!r.allow_self_signed,
    enabled: !!r.enabled,
    hasPassword: !!r.secret_encrypted,
    lastCheckAt: r.last_check_at,
    lastCheckOk: r.last_check_ok == null ? null : !!r.last_check_ok,
    lastError: r.last_error,
    createdAt: r.created_at
  }
}

export class SeedValidationError extends UserError {
  constructor(public fields: Record<string, string>) {
    super(Object.values(fields)[0] ?? 'Invalid input')
  }
}

export function validateSeed(raw: SeedMailboxInput, isNew: boolean): SeedMailboxInput {
  const v: SeedMailboxInput = {
    name: String(raw.name ?? '').trim().slice(0, 80),
    provider: PROVIDERS.includes(raw.provider) ? raw.provider : 'custom',
    email: String(raw.email ?? '').trim().toLowerCase(),
    imapHost: String(raw.imapHost ?? '').trim(),
    imapPort: Number(raw.imapPort),
    imapSecurity: SECURITY.includes(raw.imapSecurity) ? raw.imapSecurity : 'ssl',
    username: String(raw.username ?? '').trim(),
    password: String(raw.password ?? ''),
    allowSelfSigned: raw.allowSelfSigned === true,
    enabled: raw.enabled !== false
  }
  const f: Record<string, string> = {}
  if (!isValidEmail(v.email)) f.email = 'Enter the test mailbox address.'
  if (!v.imapHost || /\s/.test(v.imapHost)) f.imapHost = 'Enter the IMAP server name.'
  if (!Number.isInteger(v.imapPort) || v.imapPort < 1 || v.imapPort > 65535) f.imapPort = 'Port must be 1–65535.'
  if (!v.username) f.username = 'Enter the IMAP username (usually the full address).'
  if (isNew && !v.password) f.password = 'Enter the password or app password.'
  if (Object.keys(f).length) throw new SeedValidationError(f)
  if (!v.name) v.name = v.email
  return v
}

export function listSeeds(): SeedMailbox[] {
  return (getDb().prepare('SELECT * FROM seed_mailboxes ORDER BY name COLLATE NOCASE, id').all() as unknown as Row[]).map(toSeed)
}

export function getSeed(id: number): SeedMailbox {
  const r = getDb().prepare('SELECT * FROM seed_mailboxes WHERE id = ?').get(id) as unknown as Row | undefined
  if (!r) throw new UserError('Test mailbox not found')
  return toSeed(r)
}

export function createSeed(raw: SeedMailboxInput): SeedMailbox {
  const v = validateSeed(raw, true)
  if (getDb().prepare('SELECT 1 FROM seed_mailboxes WHERE email = ?').get(v.email)) throw new SeedValidationError({ email: 'This test mailbox is already added.' })
  const r = getDb()
    .prepare(
      `INSERT INTO seed_mailboxes (name, provider, email, imap_host, imap_port, imap_security, username, secret_encrypted, allow_self_signed, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(v.name, v.provider, v.email, v.imapHost, v.imapPort, v.imapSecurity, v.username, encryptSecret({ password: v.password }), v.allowSelfSigned ? 1 : 0, v.enabled ? 1 : 0)
  return getSeed(Number(r.lastInsertRowid))
}

export function updateSeed(id: number, raw: SeedMailboxInput): SeedMailbox {
  getSeed(id)
  const v = validateSeed(raw, false)
  const dupe = getDb().prepare('SELECT id FROM seed_mailboxes WHERE email = ? AND id != ?').get(v.email, id)
  if (dupe) throw new SeedValidationError({ email: 'This test mailbox is already added.' })
  getDb()
    .prepare(
      `UPDATE seed_mailboxes SET name = ?, provider = ?, email = ?, imap_host = ?, imap_port = ?, imap_security = ?, username = ?,
         allow_self_signed = ?, enabled = ?, secret_encrypted = COALESCE(?, secret_encrypted) WHERE id = ?`
    )
    .run(v.name, v.provider, v.email, v.imapHost, v.imapPort, v.imapSecurity, v.username, v.allowSelfSigned ? 1 : 0, v.enabled ? 1 : 0, v.password ? encryptSecret({ password: v.password }) : null, id)
  return getSeed(id)
}

export function deleteSeed(id: number): void {
  getDb().prepare('DELETE FROM seed_mailboxes WHERE id = ?').run(id)
}

export function imapConfigFor(seed: Pick<SeedMailbox, 'imapHost' | 'imapPort' | 'imapSecurity' | 'username' | 'allowSelfSigned'>, password: string): ImapConfig {
  return { host: seed.imapHost, port: seed.imapPort, security: seed.imapSecurity, username: seed.username, password, allowSelfSigned: seed.allowSelfSigned }
}

export function imapConfigForSeed(id: number): ImapConfig {
  const seed = getSeed(id)
  const r = getDb().prepare('SELECT secret_encrypted FROM seed_mailboxes WHERE id = ?').get(id) as { secret_encrypted: string | null }
  return imapConfigFor(seed, decryptSecret(r.secret_encrypted).password ?? '')
}

/** Config for an unsaved form: the typed password, or the saved one when editing. */
export function imapConfigFromInput(raw: SeedMailboxInput, existingId?: number): ImapConfig {
  const v = validateSeed(raw, !existingId)
  let password = v.password
  if (!password && existingId) password = imapConfigForSeed(existingId).password
  return imapConfigFor({ imapHost: v.imapHost, imapPort: v.imapPort, imapSecurity: v.imapSecurity, username: v.username, allowSelfSigned: v.allowSelfSigned }, password)
}

export function recordSeedCheck(id: number, ok: boolean, error: string | null): void {
  getDb().prepare('UPDATE seed_mailboxes SET last_check_at = CURRENT_TIMESTAMP, last_check_ok = ?, last_error = ? WHERE id = ?').run(ok ? 1 : 0, error ? error.slice(0, 300) : null, id)
}
