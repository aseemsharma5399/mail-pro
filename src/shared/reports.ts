// Reports and usage analytics. Every number is counted from the local database.
// "SMTP accepted" means the receiving server took the message; it is not proof
// that it reached an inbox. Opens and clicks are not tracked.

import type { CampaignStatus } from './types'
import type { Strategy } from './campaigns'
import type { PlacementCounts } from './inbox'

export interface CampaignReportRow {
  id: number
  name: string
  status: CampaignStatus
  strategy: Strategy
  templateName: string | null
  launchedAt: string | null
  startedAt: string | null
  completedAt: string | null
  /** Recipients queued at launch. */
  recipients: number
  accepted: number
  /** Permanently failed (includes hard bounces). */
  failed: number
  /** Connection lost after the message was handed over: may have been delivered. */
  needsReview: number
  /** Recipients the server rejected as non-existent (immediate hard bounces). */
  bounced: number
  cancelled: number
  /** Still waiting: pending, retrying or being sent. */
  remaining: number
  /** Recipients recorded as unsubscribed in the app after this campaign was launched. */
  unsubscribedSince: number
  /** From the first send to completion (or the latest attempt while running). */
  durationMs: number | null
  /** Measured inbox placement on the seed mailboxes (null when the campaign had no inbox test). */
  placement: PlacementCounts | null
}

export interface CampaignAccountStat {
  accountId: number | null
  name: string
  provider: string | null
  accepted: number
  /** Failed SMTP attempts, including ones that were later retried successfully. */
  failedAttempts: number
  bounced: number
}

export interface ReportErrorStat {
  code: string
  label: string
  count: number
  example: string | null
}

export interface TimelinePoint {
  /** Start of the bucket (epoch ms). Day buckets start at local midnight. */
  t: number
  accepted: number
  failed: number
}

export interface CampaignReport extends CampaignReportRow {
  subject: string
  senderName: string
  senderEmail: string
  groupName: string | null
  ratePerHour: number | null
  excludedAtLaunch: number
  firstAttemptAt: string | null
  lastAttemptAt: string | null
  totalAttempts: number
  accounts: CampaignAccountStat[]
  errors: ReportErrorStat[]
  timeline: TimelinePoint[]
  timelineUnit: '10s' | 'minute' | 'hour' | 'day'
}

export interface ReportsOverview {
  campaigns: CampaignReportRow[]
  totals: {
    campaigns: number
    recipients: number
    accepted: number
    failed: number
    needsReview: number
    bounced: number
    unsubscribedSince: number
  }
  /** All inbox placement tests together. */
  placement: PlacementCounts
  seedMailboxes: number
}

export type UsageRange = 7 | 30 | 90 | 365

export interface UsageAnalytics {
  rangeDays: UsageRange
  localAnalyticsEnabled: boolean
  /** Oldest locally recorded usage event, or null if none. */
  trackingSince: string | null
  app: {
    launches: number
    avgStartupMs: number | null
    crashes: number
    appErrors: number
    backups: number
    pageViews: { page: string; views: number }[]
  }
  daily: { date: string; launches: number; accepted: number; failed: number }[]
  monthly: { month: string; accepted: number; failed: number; campaigns: number }[]
  campaigns: { created: number; launched: number; completed: number; failed: number; cancelled: number; recipients: number }
  emails: { attempts: number; accepted: number; failedAttempts: number; bounced: number }
  accounts: { id: number | null; name: string; provider: string | null; accepted: number; failedAttempts: number; bounced: number }[]
  templates: { name: string; campaigns: number; recipients: number }[]
  templatesSaved: { designer: number; html: number }
  errors: {
    sending: ReportErrorStat[]
    app: { channel: string; count: number }[]
  }
  imports: { files: number; rows: number; created: number; updated: number }
  placement: { counts: PlacementCounts; byAccount: { accountId: number | null; name: string; counts: PlacementCounts }[]; seedMailboxes: number }
  databaseSizeBytes: number
  generatedAt: string
}

export interface TelemetryStatus {
  enabled: boolean
  /** A collection server is configured in this build (or via MSP_TELEMETRY_ENDPOINT). */
  configured: boolean
  endpointHost: string | null
  lastSentAt: string | null
  lastError: string | null
  anonymousId: string
}

export const ERROR_LABELS: Record<string, string> = {
  auth: 'Authentication failed',
  tls: 'TLS / certificate problem',
  rejected: 'Rejected by the server',
  throttled: 'Provider rate limiting',
  rate_limit: 'Temporary server error (retried)',
  connection: 'Could not connect',
  timeout: 'Timed out',
  hard_bounce: 'Address does not exist',
  ambiguous: 'Connection lost after sending',
  config: 'Configuration problem',
  unknown: 'Other error'
}

export const errorLabel = (code: string | null | undefined): string =>
  ERROR_LABELS[code ?? 'unknown'] ?? (code ? code.replace(/_/g, ' ') : 'Other error')
