// Campaign types and rules shared by main and renderer.

import type { CampaignStatus } from './types'

export type Strategy = 'round_robin' | 'weighted' | 'manual' | 'single'
export type SenderMode = 'account' | 'fixed'

export const STRATEGY_INFO: Record<Strategy, { label: string; description: string }> = {
  round_robin: { label: 'Round robin', description: 'Spread sending evenly across the selected accounts, one after another.' },
  weighted: { label: 'Weighted allocation', description: 'Share sending by each account’s rotation weight (set on the SMTP Accounts page).' },
  manual: {
    label: 'Manual (priority order)',
    description: 'Use the accounts in the order you choose. The next account is used only when the previous one reaches its limit.'
  },
  single: { label: 'Single account', description: 'Send everything from one account.' }
}

export type InboxSpamAction = 'alert' | 'remove_account'

export interface StrategyConfig {
  accountIds: number[]
  senderMode: SenderMode
}

export interface Campaign {
  id: number
  name: string
  status: CampaignStatus
  wizardStep: number
  groupId: number | null
  groupName: string | null
  templateId: number | null
  templateName: string | null
  subject: string
  preheader: string
  senderName: string
  senderEmail: string
  replyTo: string
  strategy: Strategy
  config: StrategyConfig
  ratePerHour: number | null
  scheduledAt: string | null // ISO UTC; null = send as soon as possible
  testSentAt: string | null
  testRecipient: string | null
  totalRecipients: number
  excludedRecipients: number
  launchedAt: string | null
  startedAt: string | null
  completedAt: string | null
  /** Why the campaign is waiting or was paused by the engine. */
  statusNote: string | null
  /** Also send to the seed mailboxes and measure inbox placement. */
  inboxTest: boolean
  /** Spam (2 tests in a row) or 100 failures in a row always raise an alert; 'remove_account' also stops using the account here. */
  inboxSpamAction: InboxSpamAction
  createdAt: string
  updatedAt: string
  progress: CampaignProgress
}

export interface CampaignProgress {
  pending: number
  processing: number
  accepted: number
  failed: number
  retryable: number
  permanentlyFailed: number
  cancelled: number
}

export type CampaignPatch = Partial<
  Pick<
    Campaign,
    | 'name'
    | 'groupId'
    | 'templateId'
    | 'subject'
    | 'preheader'
    | 'senderName'
    | 'senderEmail'
    | 'replyTo'
    | 'strategy'
    | 'config'
    | 'ratePerHour'
    | 'scheduledAt'
    | 'wizardStep'
    | 'inboxTest'
    | 'inboxSpamAction'
  >
>

export interface AudienceSummary {
  groupId: number
  members: number
  sendable: number
  excluded: { unsubscribed: number; bounced: number; complained: number; pending: number; suppressed: number }
}

export interface CapacityEstimate {
  /** Messages per hour the campaign can send (campaign rate and account hourly limits combined). */
  effectivePerHour: number | null
  /** Total that can still go out today across the selected accounts (null = no daily limits set). */
  remainingToday: number | null
  estimatedHours: number | null
  spansMultipleDays: boolean
}

export interface ReviewSummary {
  campaign: Campaign
  audience: AudienceSummary | null
  accounts: { id: number; name: string; senderEmail: string; status: string; hourlyLimit: number | null; dailyLimit: number | null; weight: number; usedToday: number }[]
  capacity: CapacityEstimate
  problems: string[]
  warnings: string[]
}

export interface QueueRow {
  id: number
  email: string
  status: string
  attempts: number
  lastError: string | null
  account: string | null
  updatedAt: string
}

export const WIZARD_STEPS = [
  { n: 1, title: 'Campaign name' },
  { n: 2, title: 'Recipients' },
  { n: 3, title: 'Sender' },
  { n: 4, title: 'Subject line' },
  { n: 5, title: 'Template' },
  { n: 6, title: 'Sending accounts' },
  { n: 7, title: 'Schedule & rate' },
  { n: 8, title: 'Test email' },
  { n: 9, title: 'Review' },
  { n: 10, title: 'Confirm' }
] as const

export const EDITABLE_STATUSES: CampaignStatus[] = ['draft']
export const CAN_PAUSE: CampaignStatus[] = ['scheduled', 'running']
export const CAN_RESUME: CampaignStatus[] = ['paused']
export const CAN_CANCEL: CampaignStatus[] = ['scheduled', 'running', 'paused']
export const CAN_DELETE: CampaignStatus[] = ['draft', 'cancelled', 'completed', 'failed']

export const MAX_RATE_PER_HOUR = 100_000
