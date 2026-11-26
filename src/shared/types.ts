// Types shared between the main process, the preload bridge and the renderer.

export type ThemeSetting = 'dark' | 'light' | 'system'
export type ResolvedTheme = 'dark' | 'light'

export type QueueStatus =
  | 'pending'
  | 'processing'
  | 'accepted'
  | 'failed'
  | 'retryable'
  | 'permanently_failed'
  | 'cancelled'

export type CampaignStatus =
  | 'draft'
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'

export interface AppSettings {
  theme: ThemeSetting
  defaultSenderName: string
  defaultSenderEmail: string
  defaultStrategy: 'round_robin' | 'weighted' | 'manual' | 'single'
  defaultRatePerHour: number
  /** 0 = none */
  defaultTemplateId: number
  /** How recipients unsubscribe: an email to you, or a page on your own website. */
  unsubscribeMethod: 'mailto' | 'url'
  /** Address that receives unsubscribe requests ('' = the sending account's address). */
  unsubscribeEmail: string
  /** Your unsubscribe page, e.g. https://example.com/unsubscribe?email={{email}} */
  unsubscribeUrl: string
  /** Postal address shown in footers ({{company_address}}); required by some anti-spam laws. */
  companyAddress: string
  /** Global safety switch: stop dispatching any campaign email. */
  sendingPaused: boolean
  /** Messages sent at the same time across all accounts (1–5). Each account sends one at a time. */
  maxConcurrentSends: number
  /** Repeat the inbox placement test after every N emails per account (0 = only at the start). */
  inboxRetestEvery: number
  cloudTelemetryEnabled: boolean
  localAnalyticsEnabled: boolean
}

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  osRelease: string
  arch: string
  userDataPath: string
  databasePath: string
  databaseSizeBytes: number
  schemaVersion: number
  logDirectory: string
}

export interface DailyPoint {
  date: string // YYYY-MM-DD (local time)
  accepted: number
  failed: number
}

export interface MonthlyPoint {
  month: string // YYYY-MM (local time)
  accepted: number
  failed: number
}

export interface AccountUsage {
  id: number
  name: string
  provider: string
  status: string
  sentToday: number
  dailyLimit: number | null
  accepted: number
  failed: number
}

export interface RecentCampaign {
  id: number
  name: string
  status: CampaignStatus
  totalRecipients: number
  accepted: number
  failed: number
  createdAt: string
}

export interface DashboardSummary {
  totals: {
    contacts: number
    groups: number
    smtpAccounts: number
    activeSmtpAccounts: number
    activeCampaigns: number
    processed: number
    accepted: number
    failed: number
    bounced: number
  }
  queue: Record<QueueStatus, number>
  daily: DailyPoint[]
  monthly: MonthlyPoint[]
  accounts: AccountUsage[]
  recentCampaigns: RecentCampaign[]
  /** Inbox placement measured on seed mailboxes in the last 30 days. */
  placement: import('./inbox').PlacementCounts
  seedMailboxes: number
  generatedAt: string
}

// ---- Licensing (prepared for a future phase; not enforced) ----

export type LicenseMode = 'development' | 'licensed' | 'unlicensed'
export type LicenseType = 'single_device' | 'multi_device'
export type LicenseTerm = 'lifetime' | 'annual'
export type LicenseState = 'valid' | 'expired' | 'revoked' | 'device_limit_reached' | 'not_activated'

export interface LicenseStatus {
  mode: LicenseMode
  /** false while licensing is disabled; the app never blocks features then. */
  enforced: boolean
  state: LicenseState
  providerName: string
  installationId: string
  licenseKeyMasked: string | null
  type: LicenseType | null
  term: LicenseTerm | null
  expiresAt: string | null
  maxDevices: number | null
  lastVerifiedAt: string | null
  message: string
  /** Licence-key sign-in (enforced builds). */
  locked: boolean
  lockReason: 'sign_in' | 'session_ended' | 'deactivated' | 'expired' | 'other_pc' | null
  /** Customer / label the key was issued to. */
  label: string | null
  endDate: string | null
  /** When the current 24-hour sign-in ends (ISO). */
  sessionExpiresAt: string | null
  /** Signed in offline on the last good sign-in (server unreachable). */
  offline: boolean
  /** Campaigns may send (also while locked only because the 24 hours ended). */
  sendingAllowed: boolean
  pcName: string
}

export interface BackupResult {
  canceled: boolean
  path?: string
  sizeBytes?: number
  /** Designer images stored inside the backup file. */
  images?: number
}

export interface BackupInspection {
  path: string
  fileName: string
  sizeBytes: number
  schemaVersion: number
  /** Made by an older version; it is upgraded automatically after restoring. */
  needsUpgrade: boolean
  contacts: number
  groups: number
  smtpAccounts: number
  templates: number
  campaigns: number
  /** Running or scheduled in the backup; they are paused when restored. */
  activeCampaigns: number
  images: number
  lastActivity: string | null
}

export interface RestoreOutcome {
  ok: boolean
  at: string
  safetyCopy: string | null
  images: number
  pausedCampaigns: number
  message: string
}
