import nodemailer from 'nodemailer'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import MailComposer from 'nodemailer/lib/mail-composer'
import type SMTPTransport from 'nodemailer/lib/smtp-transport'
import type Mail from 'nodemailer/lib/mailer'
import type { Transporter } from 'nodemailer'
import type { SmtpAuthMethod, SmtpEncryption, SmtpTestResult } from '@shared/smtp'
import { classifySmtpError, type ClassifiedError } from './errors'

// Pure nodemailer layer: no Electron or database imports, so it is unit-testable
// against a local SMTP server.

export interface SmtpSecret {
  password?: string
  oauthClientSecret?: string
  oauthRefreshToken?: string
}

export interface TransportConfig {
  host: string
  port: number
  encryption: SmtpEncryption
  username: string
  authMethod: SmtpAuthMethod
  oauthClientId?: string | null
  oauthTokenUrl?: string | null
  allowSelfSigned?: boolean
  secret: SmtpSecret
}

export const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 }

export function buildTransportOptions(cfg: TransportConfig): SMTPTransport.Options {
  const auth: SMTPTransport.Options['auth'] =
    cfg.authMethod === 'oauth2'
      ? {
          type: 'OAuth2',
          user: cfg.username,
          clientId: cfg.oauthClientId ?? undefined,
          clientSecret: cfg.secret.oauthClientSecret,
          refreshToken: cfg.secret.oauthRefreshToken,
          accessUrl: cfg.oauthTokenUrl ?? undefined
        }
      : { user: cfg.username, pass: cfg.secret.password }

  const host = cfg.host.trim()
  return {
    host,
    port: cfg.port,
    secure: cfg.encryption === 'ssl',
    requireTLS: cfg.encryption === 'starttls',
    ignoreTLS: cfg.encryption === 'none',
    auth,
    tls: {
      // SNI must be a hostname; Node rejects an IP address here.
      ...(isIP(host) ? {} : { servername: host }),
      minVersion: 'TLSv1.2',
      rejectUnauthorized: !cfg.allowSelfSigned
    },
    ...TIMEOUTS
  }
}

function result(ok: boolean, started: number, extra: Partial<SmtpTestResult>): SmtpTestResult {
  return { ok, message: '', durationMs: Date.now() - started, ...extra } as SmtpTestResult
}

/** Connects, negotiates TLS and authenticates without sending anything. */
export async function verifyConnection(cfg: TransportConfig): Promise<SmtpTestResult> {
  const started = Date.now()
  const transporter = nodemailer.createTransport(buildTransportOptions(cfg))
  try {
    await transporter.verify()
    return result(true, started, { message: 'Connected and signed in successfully.' })
  } catch (err) {
    const c = classifySmtpError(err)
    return result(false, started, { category: c.category, message: c.message, hint: c.hint, responseCode: c.responseCode })
  } finally {
    transporter.close()
  }
}

export interface TestEmail {
  fromName: string
  fromEmail: string
  replyTo?: string | null
  to: string
  accountName: string
}

export function buildTestEmail(m: TestEmail) {
  const sentAt = new Date().toLocaleString()
  const text = [
    'This is a test email from Mail Studio Pro.',
    '',
    `Account: ${m.accountName}`,
    `Sent: ${sentAt}`,
    '',
    'If you received this, the account can send mail. The SMTP server accepting a message does not guarantee inbox placement.'
  ].join('\n')
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f6fa;font-family:Segoe UI,Arial,sans-serif;color:#171b26">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;border:1px solid #e4e7ef">
<tr><td style="padding:28px 32px">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#5b4ef0;font-weight:600">Mail Studio Pro</p>
<h1 style="margin:0 0 12px;font-size:20px">Test email</h1>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5">If you received this, the account <strong>${esc(m.accountName)}</strong> can send mail.</p>
<p style="margin:0;font-size:12px;color:#5d6679">Sent ${esc(sentAt)}. The SMTP server accepting a message does not guarantee inbox placement.</p>
</td></tr></table></td></tr></table></body></html>`
  return {
    from: { name: m.fromName, address: m.fromEmail },
    replyTo: m.replyTo || undefined,
    to: m.to,
    subject: 'Mail Studio Pro test email',
    text,
    html
  }
}

export interface SendResult extends SmtpTestResult {
  accepted: string[]
  rejected: string[]
  response?: string
  /** Full classification when the send failed. */
  error?: ClassifiedError
}

/** Builds the complete RFC 5322 message (headers, MIME parts, inline images). */
function compose(mail: Mail.Options): Promise<{ raw: Buffer; envelope: { from: string; to: string[] }; messageId: string }> {
  return new Promise((resolve, reject) => {
    const node = new MailComposer(mail).compile()
    const envelope = node.getEnvelope() as { from: string; to: string[] }
    const messageId = node.messageId()
    node.build((err: Error | null, raw: Buffer) => (err ? reject(err) : resolve({ raw, envelope, messageId })))
  })
}

/**
 * Sends with an existing transporter. Never throws: failures are classified.
 *
 * Duplicate protection: the message is handed to the transport as a stream we
 * own, so we know whether the server received all of it. An SMTP server cannot
 * accept a message before the whole body has arrived, so a failure while the
 * stream was still being read means "definitely not delivered", and a lost
 * connection after it was fully read (with no reply) means "may have been
 * delivered". nodemailer alone reports both as a CONN error.
 */
/**
 * Watches the server's replies on a transporter that sends one message at a time.
 * Before the server's "354 start mail input" reply nothing can have been delivered;
 * after it, a dropped connection may mean the message was delivered (duplicate risk).
 * Only reply codes are looked at; client lines (addresses) are ignored and never stored.
 */
interface DataTracker {
  dataStarted: boolean
  /** Last reply line from the server during the current message (code and text only). */
  lastReply: string
}
const trackers = new WeakMap<Transporter, DataTracker>()

function trackingLogger(t: DataTracker) {
  const noop = () => undefined
  return {
    trace: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    debug: (entry: { tnx?: string } | undefined, message?: unknown) => {
      if (entry?.tnx !== 'server' || typeof message !== 'string') return
      t.lastReply = message.slice(0, 300)
      if (/^354[ -]/.test(message)) t.dataStarted = true
    }
  }
}

/** Creates a transporter whose DATA stage is tracked for duplicate protection. */
function trackedTransport(options: SMTPTransport.Options): Transporter {
  const t: DataTracker = { dataStarted: false, lastReply: '' }
  const transporter = nodemailer.createTransport({ ...options, transactionLog: true, logger: trackingLogger(t) } as SMTPTransport.Options)
  trackers.set(transporter, t)
  return transporter
}

export async function sendWith(transporter: Transporter, mail: Mail.Options): Promise<SendResult> {
  const started = Date.now()
  const tracker = trackers.get(transporter)
  let streamDone = false
  // Without a tracker, fall back to "the whole message was read" (can over-report, never under-report).
  const dataSent = () => (tracker ? tracker.dataStarted : streamDone)
  if (tracker) {
    tracker.dataStarted = false
    tracker.lastReply = ''
  }
  try {
    const { raw, envelope, messageId } = await compose(mail)
    const source = Readable.from([raw])
    source.on('end', () => (streamDone = true))
    const info = (await transporter.sendMail({ envelope, raw: source })) as SMTPTransport.SentMessageInfo
    const accepted = (info.accepted ?? []).map(String)
    const rejected = (info.rejected ?? []).map(String)
    if (rejected.length > 0 && accepted.length === 0) {
      const rej = (info as unknown as { rejectedErrors?: unknown[] }).rejectedErrors?.[0]
      const c = classifySmtpError(rej ?? { responseCode: 550, response: String(info.response) }, { dataSent: false })
      return { ...result(false, started, { category: c.category, message: c.message, hint: c.hint, responseCode: c.responseCode }), accepted, rejected, response: String(info.response), error: c }
    }
    return { ...result(true, started, { message: `Accepted by the SMTP server (${String(info.response).slice(0, 120)})`, messageId }), accepted, rejected, response: String(info.response) }
  } catch (err) {
    // A server that answers 421 closes the connection; the error then only says "connection
    // closed". Use the 421 reply itself so throttling is recognised as throttling.
    const reply = tracker?.lastReply ?? ''
    const e = err as { responseCode?: number }
    const closedAfter421 = !dataSent() && typeof e?.responseCode !== 'number' && /^421[ -]/.test(reply)
    const c = classifySmtpError(closedAfter421 ? { responseCode: 421, response: reply, message: reply } : err, { dataSent: dataSent() })
    return { ...result(false, started, { category: c.category, message: c.message, hint: c.hint, responseCode: c.responseCode }), accepted: [], rejected: [], error: c }
  }
}

/** One-off send on a fresh connection (test emails). */
export async function sendMessage(cfg: TransportConfig, mail: Mail.Options): Promise<SendResult> {
  const transporter = trackedTransport(buildTransportOptions(cfg))
  try {
    return await sendWith(transporter, mail)
  } finally {
    transporter.close()
  }
}

/**
 * Pooled transporter: one reused connection per account, reconnecting after 100 messages.
 * maxRequeues: 0 turns off nodemailer's silent re-send when a connection closes mid-message.
 * The engine decides about retries itself (it knows whether the data was handed over), and a
 * hidden re-send would replay an already-consumed stream and hide the real error (e.g. a 421).
 */
export function createPooledTransport(cfg: TransportConfig): Transporter {
  return trackedTransport({ ...buildTransportOptions(cfg), pool: true, maxConnections: 1, maxMessages: 100, maxRequeues: 0 } as SMTPTransport.Options)
}

export async function sendTestEmail(cfg: TransportConfig, mail: TestEmail): Promise<SmtpTestResult> {
  const started = Date.now()
  const transporter = nodemailer.createTransport(buildTransportOptions(cfg))
  try {
    const info = await transporter.sendMail(buildTestEmail(mail))
    const rejected = (info.rejected ?? []).length
    if (rejected > 0) {
      return result(false, started, { category: 'rejected', message: `Server rejected the recipient: ${String(info.response)}`, hint: 'Check the recipient address.' })
    }
    return result(true, started, {
      message: `Accepted by the SMTP server for ${mail.to}. Check that inbox to confirm delivery.`,
      messageId: info.messageId
    })
  } catch (err) {
    const c = classifySmtpError(err)
    return result(false, started, { category: c.category, message: c.message, hint: c.hint, responseCode: c.responseCode })
  } finally {
    transporter.close()
  }
}
