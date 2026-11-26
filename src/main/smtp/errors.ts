import type { SmtpErrorCategory } from '@shared/smtp'

export interface ClassifiedError {
  category: SmtpErrorCategory
  /** Safe to retry later without user action (used by the queue in phase 6). */
  retryable: boolean
  /** Problem with the account itself; the rotation engine should pause it. */
  pauseAccount: boolean
  message: string
  hint: string
  responseCode?: number
  /**
   * The connection failed during or after the message data, so the server may
   * have accepted it. Never retried automatically (duplicate protection).
   */
  ambiguous: boolean
  /** The recipient address does not exist (permanent 5.1.x): treat as a hard bounce. */
  hardBounce: boolean
  /** SMTP stage reported by nodemailer (CONN, EHLO, AUTH …, MAIL FROM, RCPT TO, DATA). */
  command?: string
}

interface MaybeSmtpError {
  code?: string
  responseCode?: number
  response?: string
  command?: string
  message?: string
}

const SOCKET_CODES = new Set(['ETIMEDOUT', 'ESOCKET', 'ECONNRESET', 'EPIPE', 'ECONNECTION', 'ESOCKETTIMEDOUT'])
const BEFORE_DATA = /^(CONN|EHLO|HELO|LHLO|STARTTLS|AUTH|MAIL FROM|RCPT TO)/i

/** Maps nodemailer / socket errors to a category, retry/pause decisions and a user hint. */
export function classifySmtpError(err: unknown, ctx: { dataSent?: boolean } = {}): ClassifiedError {
  const e = (typeof err === 'object' && err !== null ? err : {}) as MaybeSmtpError
  const inner = classifyInner(err)
  const rc = typeof e.responseCode === 'number' ? e.responseCode : undefined
  const command = typeof e.command === 'string' ? e.command : undefined
  // An explicit SMTP reply is definitive; a dropped socket after MAIL/RCPT is not.
  // When the caller knows whether the full message was handed over, that decides it;
  // otherwise fall back to nodemailer's stage (which can say CONN even after DATA).
  const beforeData = ctx.dataSent === undefined ? !!(command && BEFORE_DATA.test(command)) : !ctx.dataSent
  const ambiguous = rc === undefined && SOCKET_CODES.has(e.code ?? '') && !beforeData
  const text = `${e.response ?? ''} ${e.message ?? ''}`
  const hardBounce =
    rc !== undefined && rc >= 550 && rc <= 553 && /5\.1\.(0|1|10)|user unknown|unknown user|no such user|does not exist|mailbox unavailable|recipient (address )?rejected|address rejected/i.test(text)
  return { ...inner, ambiguous, hardBounce, command, retryable: ambiguous ? false : inner.retryable }
}

type InnerResult = Omit<ClassifiedError, 'ambiguous' | 'hardBounce' | 'command'>

function classifyInner(err: unknown): InnerResult {
  const e = (typeof err === 'object' && err !== null ? err : { message: String(err) }) as MaybeSmtpError
  const code = e.code ?? ''
  const rc = typeof e.responseCode === 'number' ? e.responseCode : undefined
  const text = `${e.response ?? ''} ${e.message ?? ''}`.trim()
  const message = (e.response || e.message || 'Unknown SMTP error').trim().slice(0, 500)
  const base = { message, responseCode: rc }

  if (code === 'EAUTH' || rc === 535 || rc === 534 || (rc === 530 && /auth/i.test(text))) {
    let hint = 'The server rejected the username or password. Check the credentials.'
    if (/application-specific password|app password|InvalidSecondFactor|534-5\.7\.9/i.test(text)) {
      hint = 'This account needs an app-specific password instead of your normal password.'
    } else if (/basic authentication is disabled|SmtpClientAuthentication is disabled|5\.7\.139/i.test(text)) {
      hint = 'Password sign-in is disabled for this mailbox. Use OAuth2, or ask an administrator to enable SMTP AUTH.'
    } else if (/oauth|xoauth2|invalid_grant/i.test(text)) {
      hint = 'The OAuth2 credentials were rejected. The refresh token may have expired or been revoked.'
    }
    return { ...base, category: 'auth', retryable: false, pauseAccount: true, hint }
  }

  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /timeout/i.test(code) || /timed? ?out/i.test(e.message ?? '')) {
    return {
      ...base,
      category: 'timeout',
      retryable: true,
      pauseAccount: false,
      hint: 'The server did not respond in time. Check your internet connection, firewall, host and port.'
    }
  }

  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|wrong version number|SSL routines|initiating TLS/i.test(`${code} ${text}`)) {
    return {
      ...base,
      category: 'tls',
      retryable: false,
      pauseAccount: true,
      hint:
        /wrong version number/i.test(text)
          ? 'Encryption mismatch: port 465 needs SSL/TLS, and port 587 needs STARTTLS.'
          : 'The secure connection failed. Check the encryption setting and the server certificate.'
    }
  }

  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EDNS', 'ESOCKET', 'ECONNECTION'].includes(code)) {
    const hint =
      code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EDNS'
        ? 'The hostname could not be found. Check the SMTP host and your internet connection.'
        : 'Could not connect to the server. Check the host, port and encryption, and that a firewall is not blocking it.'
    return { ...base, category: 'connection', retryable: true, pauseAccount: false, hint }
  }

  if (rc === 421 || rc === 450 || rc === 451 || rc === 452 || /rate limit|too many|try again later|exceeded|throttl/i.test(text)) {
    // 421 or explicit throttling wording = the account is being limited (cool it down).
    // A plain 450/451/452 is usually per-recipient (greylisting, full mailbox): retry that message later.
    const accountLevel = rc === 421 || /rate limit|too many|exceeded|throttl/i.test(text)
    return {
      ...base,
      category: 'rate_limit',
      retryable: true,
      pauseAccount: accountLevel,
      hint: accountLevel
        ? 'The provider is temporarily limiting this account. Sending from it pauses for a while; review your configured limits.'
        : 'The receiving server asked to try again later (common for greylisting). The message will be retried.'
    }
  }

  if (rc && rc >= 500) {
    return {
      ...base,
      category: 'rejected',
      retryable: false,
      pauseAccount: /5\.7\.|policy|blocked|suspend|spam/i.test(text),
      hint: /sender|from address|5\.7\.60|not owned|SendAsDenied/i.test(text)
        ? 'The server would not let this account send as that sender address. Use the account’s own address.'
        : 'The server permanently rejected the message.'
    }
  }

  if (rc && rc >= 400) {
    return { ...base, category: 'rate_limit', retryable: true, pauseAccount: false, hint: 'Temporary server error. It can be retried later.' }
  }

  if (code === 'EENVELOPE' || code === 'EMESSAGE') {
    return { ...base, category: 'config', retryable: false, pauseAccount: false, hint: 'The sender or recipient address is invalid.' }
  }

  return { ...base, category: 'unknown', retryable: true, pauseAccount: false, hint: 'An unexpected error occurred. See the message for details.' }
}
