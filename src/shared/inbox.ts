// Inbox placement testing with seed mailboxes.
//
// An SMTP "accepted" reply never says whether a message went to the inbox or to spam.
// The only reliable way to know is to look: each campaign also goes to a few test
// mailboxes the user owns ("seed" mailboxes), and the app logs into them over IMAP to
// see which folder the message landed in. The result is a measured inbox rate for that
// campaign and sending account, from a small sample, not a count for every recipient.

export type SeedProvider = 'gmail' | 'outlook' | 'yahoo' | 'icloud' | 'custom'
export type ImapSecurity = 'ssl' | 'starttls' | 'none'

export interface SeedMailbox {
  id: number
  name: string
  provider: SeedProvider
  email: string
  imapHost: string
  imapPort: number
  imapSecurity: ImapSecurity
  username: string
  allowSelfSigned: boolean
  enabled: boolean
  hasPassword: boolean
  lastCheckAt: string | null
  lastCheckOk: boolean | null
  lastError: string | null
  createdAt: string
}

export interface SeedMailboxInput {
  name: string
  provider: SeedProvider
  email: string
  imapHost: string
  imapPort: number
  imapSecurity: ImapSecurity
  username: string
  /** Empty when editing keeps the saved password. */
  password: string
  allowSelfSigned: boolean
  enabled: boolean
}

export interface SeedTestResult {
  ok: boolean
  message: string
  inboxFolder?: string
  spamFolder?: string | null
  durationMs: number
}

/** Where a test copy ended up. */
export type PlacementStatus =
  | 'queued' // waiting to be sent
  | 'sent' // sent, being looked for
  | 'inbox'
  | 'spam'
  | 'other' // found in another folder (e.g. moved by a rule, Gmail "Updates" is still inbox)
  | 'not_found' // not in the mailbox after an hour: blocked or silently dropped
  | 'send_failed' // the test copy could not be sent (not counted in the rate)
  | 'check_failed' // the mailbox could not be checked (not counted in the rate)

export const PLACEMENT_LABELS: Record<PlacementStatus, string> = {
  queued: 'Waiting to send',
  sent: 'Checking…',
  inbox: 'Inbox',
  spam: 'Spam',
  other: 'Other folder',
  not_found: 'Not delivered',
  send_failed: 'Could not send',
  check_failed: 'Could not check'
}

export interface PlacementCounts {
  inbox: number
  spam: number
  other: number
  notFound: number
  /** Still queued or being checked. */
  pending: number
  /** Could not be sent or checked; left out of the rate. */
  errors: number
  /** inbox + spam + other + notFound: the copies with a known outcome. */
  measured: number
  /** inbox / measured, 0–1; null when nothing has been measured yet. */
  inboxRate: number | null
}

export interface PlacementCheck {
  id: number
  campaignId: number
  seedId: number | null
  seedName: string
  seedEmail: string
  seedProvider: SeedProvider | null
  accountId: number | null
  accountName: string
  status: PlacementStatus
  folder: string | null
  sentAt: string | null
  checkedAt: string | null
  detail: string | null
  /** 1 = at the account's first email; 2+ = repeat tests during the campaign. */
  round: number
  /** Real emails the account had sent when this round was queued. */
  afterSent: number
}

export interface CampaignPlacement {
  campaignId: number
  enabled: boolean
  counts: PlacementCounts
  byAccount: { accountId: number | null; name: string; counts: PlacementCounts }[]
  byProvider: { provider: string; counts: PlacementCounts }[]
  /** Inbox rate per test round and account, to show changes during a long campaign. */
  rounds: PlacementRound[]
  /** Repeat interval fixed at launch (0 = start only). */
  retestEvery: number
  spamAction: 'alert' | 'remove_account'
  /** Spam alerts and account removals for this campaign, oldest first. */
  actions: PlacementAction[]
  /** Alerts that still need the user's decision (account still sending in this campaign). */
  openAlerts: PlacementAction[]
  checks: PlacementCheck[]
}

export interface PlacementAction {
  /**
   * alert: shown to the user, who decides; removed: also taken out of this campaign automatically;
   * removed_by_user / disabled_by_user / kept: the user's decision on an alert; paused_campaign:
   * it was the last account, so the campaign was paused instead of sending with none.
   */
  kind: 'alert' | 'removed' | 'paused_campaign' | 'removed_by_user' | 'disabled_by_user' | 'kept'
  reason: 'spam' | 'failures'
  campaignId: number
  campaignName: string
  accountId: number
  accountName: string
  /** Identifies the streak, so the same streak never raises a second alert. */
  key: string
  /** What happened, in words. */
  summary: string
  at: string
  /** Set on open alerts: the campaign is still running, scheduled or paused (so it can be changed). */
  campaignActive?: boolean
}

/** A test round "lands in spam" when fewer than half of its measured copies reached the inbox. */
export const SPAM_ROUND_THRESHOLD = 0.5
/** "Continuously in spam": this many finished test rounds in a row below the threshold. */
export const SPAM_STREAK = 2
/** Alert when this many sending attempts in a row fail for an account in a campaign. */
export const FAILURE_STREAK = 100

export interface PlacementRound {
  round: number
  accounts: { accountId: number | null; name: string; afterSent: number; counts: PlacementCounts }[]
  counts: PlacementCounts
}

export const SEED_PRESETS: Record<SeedProvider, { label: string; host: string; port: number; security: ImapSecurity; notes: string[] }> = {
  gmail: {
    label: 'Gmail',
    host: 'imap.gmail.com',
    port: 993,
    security: 'ssl',
    notes: [
      'Use a Gmail address you own and only use for testing.',
      'Turn on 2-Step Verification and create an App Password (Google Account → Security → App passwords). Your normal password will not work.',
      'Messages in the Promotions or Updates tabs count as Inbox; only the Spam folder counts as spam.'
    ]
  },
  outlook: {
    label: 'Outlook.com / Hotmail',
    host: 'outlook.office365.com',
    port: 993,
    security: 'ssl',
    notes: [
      'Microsoft is switching IMAP to OAuth2 only. If the password is rejected, this mailbox cannot be checked with a password; use another provider for testing.',
      'The "Junk Email" folder counts as spam.'
    ]
  },
  yahoo: {
    label: 'Yahoo Mail',
    host: 'imap.mail.yahoo.com',
    port: 993,
    security: 'ssl',
    notes: ['Create an app password in Yahoo Account Security → Generate app password.', 'The "Bulk" folder counts as spam.']
  },
  icloud: {
    label: 'iCloud Mail',
    host: 'imap.mail.me.com',
    port: 993,
    security: 'ssl',
    notes: ['Use an app-specific password (account.apple.com → Sign-In and Security).', 'The username is usually the part before @icloud.com.']
  },
  custom: {
    label: 'Other (IMAP)',
    host: '',
    port: 993,
    security: 'ssl',
    notes: ['Any mailbox with IMAP access. Port 993 uses SSL/TLS; port 143 usually uses STARTTLS.']
  }
}

export function emptySeedInput(provider: SeedProvider = 'gmail'): SeedMailboxInput {
  const p = SEED_PRESETS[provider]
  return { name: '', provider, email: '', imapHost: p.host, imapPort: p.port, imapSecurity: p.security, username: '', password: '', allowSelfSigned: false, enabled: true }
}

export function formatRate(c: PlacementCounts): string {
  return c.inboxRate == null ? '—' : `${Math.round(c.inboxRate * 100)}%`
}
