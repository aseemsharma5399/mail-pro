import { ImapFlow } from 'imapflow'
import { isIP } from 'node:net'
import type { ImapSecurity, SeedTestResult } from '@shared/inbox'

// IMAP side of inbox placement testing: log in to a seed mailbox and find out which
// folder each test message is in. Read-only: messages are looked up by Message-ID,
// never opened (no \Seen flag), moved or deleted.

export interface ImapConfig {
  host: string
  port: number
  security: ImapSecurity
  username: string
  password: string
  allowSelfSigned: boolean
}

export type FolderKind = 'inbox' | 'spam' | 'other'
export interface FoundMessage {
  folder: string
  kind: FolderKind
}

const SKIP_SPECIAL = new Set(['\\Sent', '\\Drafts', '\\Trash', '\\All', '\\Flagged', '\\Archive', '\\Important'])
const SPAM_NAMES = /^(spam|junk|junk e-?mail|bulk|bulk mail|\[gmail\]\/spam|courrier ind[ée]sirable)$/i
const MAX_OTHER_FOLDERS = 25

function client(cfg: ImapConfig): ImapFlow {
  const host = cfg.host.trim()
  return new ImapFlow({
    host,
    port: cfg.port,
    secure: cfg.security === 'ssl',
    doSTARTTLS: cfg.security === 'starttls' ? true : cfg.security === 'none' ? false : undefined,
    auth: { user: cfg.username, pass: cfg.password },
    tls: { ...(isIP(host) ? {} : { servername: host }), minVersion: 'TLSv1.2', rejectUnauthorized: !cfg.allowSelfSigned },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    disableAutoIdle: true
  } as ConstructorParameters<typeof ImapFlow>[0])
}

export function imapErrorMessage(err: unknown): string {
  const e = err as { authenticationFailed?: boolean; responseText?: string; code?: string; message?: string }
  if (e?.authenticationFailed) {
    const why = (e.responseText ?? '').replace(/^login failed:?\s*/i, '').replace(/\.$/, '')
    return `Login failed${why ? `: ${why}` : ''}. Check the username and use an app password.`
  }
  if (e?.code === 'ECONNREFUSED') return 'Could not connect: the server refused the connection. Check the server name and port.'
  if (e?.code === 'ENOTFOUND') return 'Could not connect: the server name was not found.'
  if (e?.code === 'ETIMEDOUT' || e?.code === 'NoConnection') return 'Could not connect: the connection timed out.'
  if (/certificate|self[- ]signed/i.test(e?.message ?? '')) return `Certificate problem: ${e?.message}`
  return (e?.responseText || e?.message || String(err)).slice(0, 300)
}

interface Folders {
  inbox: string
  spam: string | null
  others: string[]
}

async function folders(c: ImapFlow): Promise<Folders> {
  const list = await c.list()
  let spam: string | null = null
  const others: string[] = []
  for (const f of list) {
    const flags = f.flags instanceof Set ? f.flags : new Set<string>()
    if (flags.has('\\Noselect') || flags.has('\\NonExistent')) continue
    if (f.path.toUpperCase() === 'INBOX') continue
    if (f.specialUse === '\\Junk' || (!spam && SPAM_NAMES.test(f.path))) {
      if (f.specialUse === '\\Junk' || !spam) spam = f.path
      continue
    }
    if (f.specialUse && SKIP_SPECIAL.has(f.specialUse)) continue
    if (/^\[gmail\]$/i.test(f.path)) continue
    others.push(f.path)
  }
  return { inbox: 'INBOX', spam, others: others.slice(0, MAX_OTHER_FOLDERS) }
}

/** Logs in and finds the inbox and spam folders (used by "Test connection"). */
export async function testSeedConnection(cfg: ImapConfig): Promise<SeedTestResult> {
  const started = Date.now()
  const c = client(cfg)
  c.on('error', () => undefined)
  try {
    await c.connect()
    const f = await folders(c)
    return {
      ok: true,
      message: f.spam ? `Connected. Inbox and spam folder (“${f.spam}”) found.` : 'Connected, but no spam/junk folder was found. Spam placement cannot be told apart from “not delivered”.',
      inboxFolder: f.inbox,
      spamFolder: f.spam,
      durationMs: Date.now() - started
    }
  } catch (err) {
    return { ok: false, message: imapErrorMessage(err), durationMs: Date.now() - started }
  } finally {
    await c.logout().catch(() => c.close())
  }
}

async function searchIn(c: ImapFlow, path: string, messageIds: string[], found: Map<string, FoundMessage>, kind: FolderKind) {
  const missing = messageIds.filter((id) => !found.has(id))
  if (!missing.length) return
  let lock
  try {
    lock = await c.getMailboxLock(path, { readOnly: true })
  } catch {
    return // folder vanished or cannot be opened
  }
  try {
    for (const id of missing) {
      const uids = await c.search({ header: { 'message-id': id } }, { uid: true })
      if (uids && uids.length) found.set(id, { folder: path, kind })
    }
  } finally {
    lock.release()
  }
}

/**
 * Looks for each Message-ID: first in the inbox, then the spam folder, then other folders
 * (filters and rules). Returns only the messages it found.
 */
export async function locateMessages(cfg: ImapConfig, messageIds: string[]): Promise<Map<string, FoundMessage>> {
  const found = new Map<string, FoundMessage>()
  if (!messageIds.length) return found
  const c = client(cfg)
  c.on('error', () => undefined)
  try {
    await c.connect()
    const f = await folders(c)
    await searchIn(c, f.inbox, messageIds, found, 'inbox')
    if (f.spam) await searchIn(c, f.spam, messageIds, found, 'spam')
    for (const other of f.others) {
      if (found.size === messageIds.length) break
      await searchIn(c, other, messageIds, found, 'other')
    }
    return found
  } finally {
    await c.logout().catch(() => c.close())
  }
}
