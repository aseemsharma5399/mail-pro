import type { SmtpAccountDetails, SmtpAccountInput, SmtpTestResult } from '@shared/smtp'
import { isValidEmail } from '@shared/smtp'
import { createLogger } from '../logger'
import { UserError } from '../userError'
import {
  addEvent,
  configForAccount,
  configFromInput,
  getAccount,
  getAccountStats,
  listEvents,
  listHistory,
  recordTestOutcome,
  setStatus
} from './accounts'
import { sendTestEmail, verifyConnection } from './transport'

const log = createLogger('smtp')

/** Tests unsaved form values (optionally falling back to the stored secret of accountId). */
export async function testUnsaved(input: SmtpAccountInput, accountId?: number): Promise<SmtpTestResult> {
  const cfg = configFromInput(input, accountId)
  const res = await verifyConnection(cfg)
  log.info(`Connection test (unsaved, ${cfg.host}:${cfg.port}) → ${res.ok ? 'ok' : res.category}`)
  return res
}

export async function testAccount(id: number): Promise<SmtpTestResult> {
  const account = getAccount(id)
  const res = await verifyConnection(configForAccount(id))
  recordTestOutcome(id, res.ok, res.ok ? res.message : `${res.message}${res.hint ? ` — ${res.hint}` : ''}`)
  addEvent(id, 'connection_test', res.ok, res.ok ? res.message : res.message)
  log.info(`Connection test for account #${id} (${account.provider}) → ${res.ok ? 'ok' : res.category}`)
  // A passing test clears an error state, but never re-enables an account the user disabled.
  if (res.ok && account.status === 'error') setStatus(id, 'active', 'connection test passed')
  return res
}

export async function sendTest(id: number, to: string): Promise<SmtpTestResult> {
  const recipient = to.trim()
  if (!isValidEmail(recipient)) throw new UserError('Enter a valid recipient email address')
  const a = getAccount(id)
  if (a.status === 'disabled') throw new UserError('This account is disabled. Enable it before sending a test email.')
  if (a.dailyLimit !== null && a.usage.today >= a.dailyLimit) {
    throw new UserError(`This account has reached the daily limit you configured (${a.dailyLimit}).`)
  }
  if (a.hourlyLimit !== null && a.usage.lastHour >= a.hourlyLimit) {
    throw new UserError(`This account has reached the hourly limit you configured (${a.hourlyLimit}).`)
  }
  const res = await sendTestEmail(configForAccount(id), {
    fromName: a.senderName,
    fromEmail: a.senderEmail,
    replyTo: a.replyTo,
    to: recipient,
    accountName: a.name
  })
  addEvent(id, 'test_email', res.ok, res.ok ? res.message : `${res.message}${res.hint ? ` — ${res.hint}` : ''}`, recipient)
  recordTestOutcome(id, res.ok, res.message)
  log.info(`Test email from account #${id} → ${res.ok ? 'accepted' : res.category}`)
  return res
}

export function setEnabled(id: number, enabled: boolean) {
  return setStatus(id, enabled ? 'active' : 'disabled', enabled ? 'enabled by user' : 'disabled by user')
}

export function getDetails(id: number): SmtpAccountDetails {
  return {
    account: getAccount(id),
    stats: getAccountStats(id),
    recentErrors: listEvents(id, 10, true),
    events: listEvents(id, 30),
    history: listHistory(id, 50)
  }
}
