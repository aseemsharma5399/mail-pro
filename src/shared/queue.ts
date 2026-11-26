export type QueueFilter =
  | 'all'
  | 'pending'
  | 'processing'
  | 'accepted'
  | 'failed'
  | 'retryable'
  | 'permanently_failed'
  | 'cancelled'
  | 'needs_review'

export interface QueueQuery {
  status?: QueueFilter
  campaignId?: number | null
  search?: string
  page?: number
  pageSize?: number
}

export interface QueueListItem {
  id: number
  email: string
  status: string
  attempts: number
  lastError: string | null
  needsReview: boolean
  updatedAt: string
  nextAttemptAt: string | null
  campaignId: number
  campaign: string
  account: string | null
}

export type QueueCounts = Record<Exclude<QueueFilter, 'all' | 'needs_review'>, number> & { all: number; needs_review: number }

export interface EngineState {
  paused: boolean
  inFlight: number
  sentLastHour: number
  running: { id: number; name: string; note: string | null }[]
  recoveredOnStart: number
  accounts: { id: number; name: string; state: string }[]
}

export const QUEUE_LABELS: Record<QueueFilter, string> = {
  all: 'All',
  pending: 'Pending',
  processing: 'Processing',
  accepted: 'SMTP accepted',
  failed: 'Failed',
  retryable: 'Retrying',
  permanently_failed: 'Permanently failed',
  cancelled: 'Cancelled',
  needs_review: 'Needs review'
}
