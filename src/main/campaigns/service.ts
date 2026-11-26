import type {
  AudienceSummary,
  Campaign,
  CampaignPatch,
  CampaignProgress,
  CapacityEstimate,
  ReviewSummary,
  Strategy,
  StrategyConfig
} from '@shared/campaigns'
import { CAN_CANCEL, CAN_DELETE, CAN_PAUSE, CAN_RESUME, MAX_RATE_PER_HOUR } from '@shared/campaigns'
import type { CampaignStatus } from '@shared/types'
import { checkTemplate, sampleMergeValues } from '@shared/templates'
import { isValidEmail, type SmtpTestResult } from '@shared/smtp'
import { getDb, transaction } from '../db/database'
import { createLogger } from '../logger'
import { recordEvent } from '../services/analytics'
import { getAllSettings, getSetting } from '../services/settings'
import { addEvent, configForAccount, getAccount, listAccounts } from '../smtp/accounts'
import { sendMessage } from '../smtp/transport'
import { getTemplate } from '../templates/repository'
import { listFieldDefs } from '../contacts/repository'
import { UserError } from '../userError'
import { buildMessage, type SendSettings } from './message'
import { queuePlacementChecks } from '../inbox/placement'

const log = createLogger('campaigns')

interface Row {
  id: number
  name: string
  status: CampaignStatus
  wizard_step: number
  inbox_test: number
  inbox_spam_action: string
  group_id: number | null
  group_name: string | null
  template_id: number | null
  template_name: string | null
  live_template_name: string | null
  subject: string
  preheader: string | null
  sender_name: string | null
  sender_email: string | null
  reply_to: string | null
  strategy: Strategy
  strategy_config: string
  rate_per_hour: number | null
  scheduled_at: string | null
  test_sent_at: string | null
  test_recipient: string | null
  total_recipients: number
  excluded_recipients: number
  launched_at: string | null
  started_at: string | null
  completed_at: string | null
  status_note: string | null
  created_at: string
  updated_at: string
}

const SELECT = `SELECT c.*, g.name AS group_name, t.name AS live_template_name
  FROM campaigns c LEFT JOIN contact_groups g ON g.id = c.group_id LEFT JOIN templates t ON t.id = c.template_id`

function parseConfig(s: string): StrategyConfig {
  try {
    const o = JSON.parse(s || '{}')
    return {
      accountIds: Array.isArray(o.accountIds) ? o.accountIds.filter((n: unknown) => Number.isInteger(n)) : [],
      senderMode: o.senderMode === 'fixed' ? 'fixed' : 'account'
    }
  } catch {
    return { accountIds: [], senderMode: 'account' }
  }
}

function progressFor(ids: number[]): Map<number, CampaignProgress> {
  const map = new Map<number, CampaignProgress>()
  if (!ids.length) return map
  const rows = getDb()
    .prepare(`SELECT campaign_id, status, COUNT(*) AS n FROM send_queue WHERE campaign_id IN (${ids.map(() => '?').join(',')}) GROUP BY campaign_id, status`)
    .all(...ids) as { campaign_id: number; status: string; n: number }[]
  for (const id of ids) map.set(id, { pending: 0, processing: 0, accepted: 0, failed: 0, retryable: 0, permanentlyFailed: 0, cancelled: 0 })
  const key: Record<string, keyof CampaignProgress> = {
    pending: 'pending',
    processing: 'processing',
    accepted: 'accepted',
    failed: 'failed',
    retryable: 'retryable',
    permanently_failed: 'permanentlyFailed',
    cancelled: 'cancelled'
  }
  for (const r of rows) map.get(r.campaign_id)![key[r.status]] = Number(r.n)
  return map
}

function toCampaign(r: Row, progress: CampaignProgress): Campaign {
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    wizardStep: r.wizard_step,
    groupId: r.group_id,
    groupName: r.group_name,
    templateId: r.template_id,
    templateName: r.template_name ?? r.live_template_name,
    subject: r.subject,
    preheader: r.preheader ?? '',
    senderName: r.sender_name ?? '',
    senderEmail: r.sender_email ?? '',
    replyTo: r.reply_to ?? '',
    strategy: r.strategy,
    config: parseConfig(r.strategy_config),
    ratePerHour: r.rate_per_hour,
    scheduledAt: r.scheduled_at,
    testSentAt: r.test_sent_at,
    testRecipient: r.test_recipient,
    totalRecipients: r.total_recipients,
    excludedRecipients: r.excluded_recipients,
    launchedAt: r.launched_at,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    statusNote: r.status_note,
    inboxTest: r.inbox_test !== 0,
    inboxSpamAction: r.inbox_spam_action === 'remove_account' ? 'remove_account' : 'alert',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    progress
  }
}

export function listCampaigns(): Campaign[] {
  const rows = getDb().prepare(`${SELECT} ORDER BY c.created_at DESC, c.id DESC`).all() as unknown as Row[]
  const p = progressFor(rows.map((r) => r.id))
  return rows.map((r) => toCampaign(r, p.get(r.id)!))
}

export function getCampaign(id: number): Campaign {
  const r = getDb().prepare(`${SELECT} WHERE c.id = ?`).get(id) as Row | undefined
  if (!r) throw new UserError('Campaign not found. It may have been deleted.')
  return toCampaign(r, progressFor([id]).get(id)!)
}

// ---- Drafts -------------------------------------------------------------------

export function createDraft(name: string): Campaign {
  const s = getAllSettings()
  const active = listAccounts().filter((a) => a.status === 'active')
  const first = active[0]
  const templateOk = s.defaultTemplateId && getDb().prepare('SELECT 1 FROM templates WHERE id = ?').get(s.defaultTemplateId)
  const tpl = templateOk ? getTemplate(s.defaultTemplateId) : null
  const config: StrategyConfig = { accountIds: active.map((a) => a.id), senderMode: 'account' }
  const r = getDb()
    .prepare(
      `INSERT INTO campaigns (name, template_id, subject, preheader, sender_name, sender_email, reply_to, strategy, strategy_config, rate_per_hour)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      name.trim() || 'Untitled campaign',
      tpl?.id ?? null,
      tpl?.subject ?? '',
      tpl?.preheader ?? '',
      s.defaultSenderName || first?.senderName || '',
      s.defaultSenderEmail || first?.senderEmail || '',
      '',
      active.length <= 1 ? 'single' : s.defaultStrategy,
      JSON.stringify(config),
      s.defaultRatePerHour
    )
  recordEvent('campaign_created')
  return getCampaign(Number(r.lastInsertRowid))
}

function requireStatus(c: Campaign, allowed: CampaignStatus[], action: string) {
  if (!allowed.includes(c.status)) throw new UserError(`A ${c.status} campaign cannot be ${action}.`)
}

export function updateDraft(id: number, patch: CampaignPatch): Campaign {
  const c = getCampaign(id)
  requireStatus(c, ['draft'], 'edited')
  const next = { ...c, ...patch, config: { ...c.config, ...(patch.config ?? {}) } }
  if (patch.templateId !== undefined && patch.templateId !== c.templateId && patch.templateId) {
    // Picking a template brings its subject/preheader if the campaign has none yet.
    const t = getTemplate(patch.templateId)
    if (!next.subject.trim() && t.subject) next.subject = t.subject
    if (!next.preheader.trim() && t.preheader) next.preheader = t.preheader
  }
  if (next.ratePerHour !== null && (!Number.isInteger(next.ratePerHour) || next.ratePerHour < 1 || next.ratePerHour > MAX_RATE_PER_HOUR)) {
    throw new UserError(`The sending rate must be a whole number from 1 to ${MAX_RATE_PER_HOUR}.`)
  }
  getDb()
    .prepare(
      `UPDATE campaigns SET name = ?, group_id = ?, template_id = ?, subject = ?, preheader = ?, sender_name = ?, sender_email = ?,
         reply_to = ?, strategy = ?, strategy_config = ?, rate_per_hour = ?, scheduled_at = ?, wizard_step = ?, inbox_test = ?, inbox_spam_action = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    )
    .run(
      next.name.trim().slice(0, 120) || 'Untitled campaign',
      next.groupId,
      next.templateId,
      next.subject.slice(0, 300),
      next.preheader.slice(0, 300),
      next.senderName.trim().slice(0, 120),
      next.senderEmail.trim().toLowerCase(),
      next.replyTo.trim().toLowerCase(),
      next.strategy,
      JSON.stringify(next.config),
      next.ratePerHour,
      next.scheduledAt,
      Math.min(Math.max(next.wizardStep, 1), 10),
      next.inboxTest ? 1 : 0,
      next.inboxSpamAction === 'remove_account' ? 'remove_account' : 'alert',
      id
    )
  return getCampaign(id)
}

export function duplicateCampaign(id: number): Campaign {
  const c = getCampaign(id)
  const d = createDraft(`${c.name} (copy)`.slice(0, 120))
  return updateDraft(d.id, {
    groupId: c.groupId,
    templateId: c.templateId && getDb().prepare('SELECT 1 FROM templates WHERE id = ?').get(c.templateId) ? c.templateId : null,
    subject: c.subject,
    preheader: c.preheader,
    senderName: c.senderName,
    senderEmail: c.senderEmail,
    replyTo: c.replyTo,
    strategy: c.strategy,
    config: c.config,
    ratePerHour: c.ratePerHour,
    scheduledAt: null,
    wizardStep: 1
  })
}

export function deleteCampaign(id: number): void {
  const c = getCampaign(id)
  requireStatus(c, CAN_DELETE, 'deleted')
  getDb().prepare('DELETE FROM campaigns WHERE id = ?').run(id) // queue rows cascade; history keeps a NULL link
}

// ---- Audience & capacity --------------------------------------------------------

export function audienceFor(groupId: number): AudienceSummary {
  const r = getDb()
    .prepare(
      `SELECT COUNT(*) AS members,
         SUM(c.subscription_status = 'subscribed' AND s.id IS NULL) AS sendable,
         SUM(c.subscription_status = 'unsubscribed') AS unsubscribed,
         SUM(c.subscription_status = 'bounced') AS bounced,
         SUM(c.subscription_status = 'complained') AS complained,
         SUM(c.subscription_status = 'pending') AS pending,
         SUM(c.subscription_status = 'subscribed' AND s.id IS NOT NULL) AS suppressed
       FROM contact_group_members m JOIN contacts c ON c.id = m.contact_id
       LEFT JOIN suppression_list s ON s.email = c.email
       WHERE m.group_id = ?`
    )
    .get(groupId) as Record<string, number | null>
  const n = (k: string) => Number(r[k] ?? 0)
  return {
    groupId,
    members: n('members'),
    sendable: n('sendable'),
    excluded: { unsubscribed: n('unsubscribed'), bounced: n('bounced'), complained: n('complained'), pending: n('pending'), suppressed: n('suppressed') }
  }
}

export function estimateCapacity(recipients: number, ratePerHour: number | null, accounts: ReviewSummary['accounts']): CapacityEstimate {
  const usable = accounts.filter((a) => a.status === 'active')
  const hourly = usable.every((a) => a.hourlyLimit !== null) && usable.length ? usable.reduce((s, a) => s + (a.hourlyLimit ?? 0), 0) : null
  const effective = [ratePerHour, hourly].filter((v): v is number => v !== null)
  const perHour = effective.length ? Math.min(...effective) : null
  const remainingToday =
    usable.length && usable.every((a) => a.dailyLimit !== null)
      ? usable.reduce((s, a) => s + Math.max(0, (a.dailyLimit ?? 0) - a.usedToday), 0)
      : null
  const hours = perHour ? recipients / perHour : null
  return {
    effectivePerHour: perHour,
    remainingToday,
    estimatedHours: hours,
    spansMultipleDays: (remainingToday !== null && recipients > remainingToday) || (hours !== null && hours > 24)
  }
}

function selectedAccounts(c: Campaign) {
  const all = listAccounts()
  const ids = c.strategy === 'single' ? c.config.accountIds.slice(0, 1) : c.config.accountIds
  return ids
    .map((id) => all.find((a) => a.id === id))
    .filter((a): a is NonNullable<typeof a> => !!a)
    .map((a) => ({
      id: a.id,
      name: a.name,
      senderEmail: a.senderEmail,
      status: a.status,
      hourlyLimit: a.hourlyLimit,
      dailyLimit: a.dailyLimit,
      weight: a.weight,
      usedToday: a.usage.today
    }))
}

export function sendSettingsNow(): SendSettings {
  const s = getAllSettings()
  return { unsubscribeMethod: s.unsubscribeMethod, unsubscribeEmail: s.unsubscribeEmail, unsubscribeUrl: s.unsubscribeUrl, companyAddress: s.companyAddress }
}

/** Everything step 9 shows, plus the problems that block launching. */
export function review(id: number): ReviewSummary {
  const c = getCampaign(id)
  const problems: string[] = []
  const warnings: string[] = []
  const audience = c.groupId ? audienceFor(c.groupId) : null
  const accounts = selectedAccounts(c)

  if (!c.name.trim()) problems.push('Give the campaign a name (step 1).')
  if (!c.groupId) problems.push('Choose who receives this campaign (step 2).')
  else if (!audience || audience.sendable === 0) problems.push('The chosen group has no contacts who can be emailed (step 2).')
  if (!c.senderName.trim()) problems.push('Enter a sender name (step 3).')
  if (c.config.senderMode === 'fixed' && !isValidEmail(c.senderEmail)) problems.push('Enter a valid sender email (step 3).')
  if (c.replyTo && !isValidEmail(c.replyTo)) problems.push('The reply-to address is not valid (step 3).')
  if (!c.subject.trim()) problems.push('Write a subject line (step 4).')
  if (!c.templateId) problems.push('Choose a template (step 5).')
  else {
    try {
      const t = getTemplate(c.templateId)
      for (const i of checkTemplate(t.html, c.subject, listFieldDefs().map((d) => d.key))) {
        if (i.level === 'error') problems.push(`Template: ${i.message}`)
        else warnings.push(`Template: ${i.message}`)
      }
    } catch {
      problems.push('The chosen template no longer exists (step 5).')
    }
  }
  if (accounts.length === 0) problems.push('Select at least one SMTP account (step 6).')
  if (c.strategy === 'single' && c.config.accountIds.length !== 1) problems.push('Single-account mode needs exactly one account (step 6).')
  const inactive = accounts.filter((a) => a.status !== 'active')
  if (inactive.length) warnings.push(`${inactive.map((a) => a.name).join(', ')} ${inactive.length > 1 ? 'are' : 'is'} not active and will be skipped.`)
  if (accounts.length && inactive.length === accounts.length) problems.push('None of the selected accounts is active (step 6).')
  if (c.config.senderMode === 'fixed' && accounts.some((a) => a.senderEmail !== c.senderEmail)) {
    warnings.push('Some accounts will send as an address they do not own. Providers often reject this or mark it as spam; “each account’s own address” is safer.')
  }
  if (c.scheduledAt && new Date(c.scheduledAt).getTime() < Date.now() - 60_000) problems.push('The scheduled time is in the past (step 7).')
  if (!c.testSentAt) warnings.push('No test email has been sent for this campaign (step 8).')
  const s = sendSettingsNow()
  if (s.unsubscribeMethod === 'url' && !/^https?:\/\//i.test(s.unsubscribeUrl)) problems.push('Settings: the unsubscribe page URL is not set.')
  if (s.unsubscribeMethod === 'mailto') warnings.push('Unsubscribe requests arrive by email. Add those addresses to the suppression list promptly.')

  const capacity = estimateCapacity(audience?.sendable ?? 0, c.ratePerHour, accounts)
  if (capacity.spansMultipleDays) warnings.push('With the limits you configured, sending will continue over more than one day.')
  return { campaign: c, audience, accounts, capacity, problems, warnings }
}

// ---- Test email ---------------------------------------------------------------

export async function sendCampaignTest(id: number, to: string, accountId?: number): Promise<SmtpTestResult> {
  const recipient = to.trim().toLowerCase()
  if (!isValidEmail(recipient)) throw new UserError('Enter a valid email address for the test.')
  const c = getCampaign(id)
  if (!c.templateId) throw new UserError('Choose a template first (step 5).')
  if (!c.subject.trim()) throw new UserError('Write a subject line first (step 4).')
  const accId = accountId ?? c.config.accountIds[0]
  if (!accId) throw new UserError('Select an SMTP account first (step 6).')
  const account = getAccount(accId)
  if (account.status === 'disabled') throw new UserError(`${account.name} is disabled.`)
  if (account.dailyLimit !== null && account.usage.today >= account.dailyLimit) throw new UserError(`${account.name} has reached its daily limit.`)
  if (account.hourlyLimit !== null && account.usage.lastHour >= account.hourlyLimit) throw new UserError(`${account.name} has reached its hourly limit.`)
  const t = getTemplate(c.templateId)

  // Personalise as the matching contact if there is one, otherwise with sample data.
  const contactRow = getDb()
    .prepare('SELECT id, email, first_name, last_name, company, phone, country, custom_fields FROM contacts WHERE email = ?')
    .get(recipient) as { id: number; email: string; first_name: string | null; last_name: string | null; company: string | null; phone: string | null; country: string | null; custom_fields: string } | undefined
  const sample = sampleMergeValues()
  const contact = contactRow
    ? { id: contactRow.id, email: contactRow.email, firstName: contactRow.first_name, lastName: contactRow.last_name, company: contactRow.company, phone: contactRow.phone, country: contactRow.country, customFields: JSON.parse(contactRow.custom_fields || '{}') }
    : { id: null, email: recipient, firstName: sample.first_name, lastName: sample.last_name, company: sample.company, phone: sample.phone, country: sample.country }

  const fromEmail = c.config.senderMode === 'fixed' && c.senderEmail ? c.senderEmail : account.senderEmail
  const { mail } = buildMessage(
    { campaignId: c.id, subject: `[TEST] ${c.subject}`, preheader: c.preheader, html: t.html, senderName: c.senderName || account.senderName, fromEmail, replyTo: c.replyTo || account.replyTo || '' },
    contact,
    sendSettingsNow()
  )
  const res = await sendMessage(configForAccount(accId), mail)
  addEvent(accId, 'test_email', res.ok, res.ok ? `Campaign test “${c.name}”: ${res.message}` : `${res.message}${res.hint ? ` — ${res.hint}` : ''}`, recipient)
  if (res.ok) {
    getDb().prepare('UPDATE campaigns SET test_sent_at = CURRENT_TIMESTAMP, test_recipient = ? WHERE id = ?').run(recipient, id)
  }
  log.info(`Campaign #${id} test via account #${accId} → ${res.ok ? 'accepted' : res.category}`)
  return res
}

// ---- Launch & status ------------------------------------------------------------

/**
 * Freezes the content, snapshots the recipients into the persistent send queue
 * and marks the campaign scheduled. The sending engine (phase 6) works the queue.
 */
function retestEvery(): number {
  const n = Number(getSetting('inboxRetestEvery'))
  return Number.isInteger(n) && n >= 100 ? n : 0
}

export function launch(id: number): Campaign {
  const r = review(id)
  if (r.problems.length) throw new UserError(r.problems[0])
  const c = r.campaign
  requireStatus(c, ['draft'], 'launched')
  const t = getTemplate(c.templateId!)
  const startAt = c.scheduledAt ?? new Date().toISOString()

  transaction(() => {
    const db = getDb()
    const recipients = db
      .prepare(
        `SELECT c.id, c.email FROM contact_group_members m JOIN contacts c ON c.id = m.contact_id
          LEFT JOIN suppression_list s ON s.email = c.email
         WHERE m.group_id = ? AND c.subscription_status = 'subscribed' AND s.id IS NULL
         ORDER BY c.id`
      )
      .all(c.groupId) as { id: number; email: string }[]
    const ins = db.prepare(
      `INSERT OR IGNORE INTO send_queue (campaign_id, contact_id, recipient_email, status, next_attempt_at) VALUES (?, ?, ?, 'pending', ?)`
    )
    for (const rcp of recipients) ins.run(c.id, rcp.id, rcp.email, startAt)
    if (c.inboxTest) queuePlacementChecks(c.id, c.config.accountIds)
    db.prepare(
      `UPDATE campaigns SET status = 'scheduled', launched_at = CURRENT_TIMESTAMP, scheduled_at = ?, total_recipients = ?, excluded_recipients = ?,
         template_name = ?, html_snapshot = ?, preheader = ?, send_settings = ?, wizard_step = 10, inbox_retest_every = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(startAt, recipients.length, (r.audience?.members ?? 0) - recipients.length, t.name, t.html, c.preheader, JSON.stringify(sendSettingsNow()), retestEvery(), c.id)
  })
  log.info(`Campaign #${id} launched with ${r.audience?.sendable ?? 0} recipients, start ${startAt}`)
  recordEvent('campaign_launched', { recipients: r.audience?.sendable ?? 0 })
  return getCampaign(id)
}

export function pause(id: number): Campaign {
  requireStatus(getCampaign(id), CAN_PAUSE, 'paused')
  getDb().prepare(`UPDATE campaigns SET status = 'paused', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(id)
  return getCampaign(id)
}

export function resume(id: number): Campaign {
  const c = getCampaign(id)
  requireStatus(c, CAN_RESUME, 'resumed')
  getDb().prepare(`UPDATE campaigns SET status = ?, status_note = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(c.startedAt ? 'running' : 'scheduled', id)
  return getCampaign(id)
}

/** Stops a campaign for good. Messages already accepted stay accepted; everything not yet sent is cancelled. */
export function cancel(id: number): Campaign {
  requireStatus(getCampaign(id), CAN_CANCEL, 'cancelled')
  transaction(() => {
    getDb()
      .prepare(`UPDATE send_queue SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE campaign_id = ? AND status IN ('pending', 'retryable')`)
      .run(id)
    getDb().prepare(`UPDATE campaigns SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(id)
  })
  return getCampaign(id)
}

export type { QueueRow } from '@shared/campaigns'
import type { QueueRow } from '@shared/campaigns'

export function campaignRecipients(id: number, limit = 200): QueueRow[] {
  return (
    getDb()
      .prepare(
        `SELECT q.id, q.recipient_email AS email, q.status, q.attempts, q.last_error AS lastError, a.name AS account, q.updated_at AS updatedAt
           FROM send_queue q LEFT JOIN smtp_accounts a ON a.id = q.smtp_account_id
          WHERE q.campaign_id = ? ORDER BY q.id LIMIT ?`
      )
      .all(id, limit) as unknown as QueueRow[]
  )
}
