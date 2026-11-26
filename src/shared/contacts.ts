// Contact, group, suppression and import types shared by main and renderer.

export type SubscriptionStatus = 'subscribed' | 'unsubscribed' | 'bounced' | 'complained' | 'pending'
export type SuppressionReason = 'unsubscribed' | 'bounced' | 'complained' | 'manual'

export const SUBSCRIPTION_LABELS: Record<SubscriptionStatus, string> = {
  subscribed: 'Subscribed',
  pending: 'Pending confirmation',
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  complained: 'Complained'
}

export interface Contact {
  id: number
  email: string
  firstName: string | null
  lastName: string | null
  company: string | null
  phone: string | null
  country: string | null
  customFields: Record<string, string>
  subscriptionStatus: SubscriptionStatus
  consentSource: string | null
  consentDate: string | null
  suppressed: SuppressionReason | null
  groupIds: number[]
  createdAt: string
  updatedAt: string
}

export interface ContactInput {
  email: string
  firstName: string
  lastName: string
  company: string
  phone: string
  country: string
  customFields: Record<string, string>
  subscriptionStatus: SubscriptionStatus
  consentSource: string
  consentDate: string // YYYY-MM-DD or ''
  groupIds: number[]
}

export type ContactSort = 'created_desc' | 'created_asc' | 'name' | 'email' | 'company'

export interface ContactQuery {
  search?: string
  status?: SubscriptionStatus | 'sendable' | 'suppressed' | ''
  groupId?: number | null
  /** 'no_group' lists contacts that belong to no group. */
  ungrouped?: boolean
  consent?: 'with' | 'without' | ''
  sort?: ContactSort
  page?: number
  pageSize?: number
}

export interface ContactPage {
  rows: Contact[]
  total: number
  page: number
  pageSize: number
}

export interface ContactStats {
  total: number
  /** Subscribed and not on the suppression list. */
  sendable: number
  subscribed: number
  unsubscribed: number
  bounced: number
  pending: number
  complained: number
  suppressed: number
  withoutConsent: number
}

export interface ContactGroup {
  id: number
  name: string
  description: string | null
  createdAt: string
  members: number
  sendable: number
}

export interface SuppressionEntry {
  id: number
  email: string
  reason: SuppressionReason
  source: string | null
  createdAt: string
  hasContact: boolean
}

export interface CustomFieldDef {
  key: string
  label: string
}

export type BulkAction =
  | { kind: 'delete' }
  | { kind: 'addToGroup'; groupId: number }
  | { kind: 'removeFromGroup'; groupId: number }
  | { kind: 'unsubscribe' }

/** Contacts selected either by explicit ids or by "everything matching this query". */
export type ContactSelection = { ids: number[] } | { query: ContactQuery }

// ---- Import ---------------------------------------------------------------

export type ImportTarget =
  | 'ignore'
  | 'email'
  | 'first_name'
  | 'last_name'
  | 'full_name'
  | 'company'
  | 'phone'
  | 'country'
  | 'subscription_status'
  | 'consent_source'
  | 'consent_date'
  | `custom:${string}`

export const STANDARD_TARGETS: { value: ImportTarget; label: string }[] = [
  { value: 'email', label: 'Email (required)' },
  { value: 'first_name', label: 'First name' },
  { value: 'last_name', label: 'Last name' },
  { value: 'full_name', label: 'Full name (split into first/last)' },
  { value: 'company', label: 'Company' },
  { value: 'phone', label: 'Phone' },
  { value: 'country', label: 'Country' },
  { value: 'subscription_status', label: 'Subscription status' },
  { value: 'consent_source', label: 'Consent source' },
  { value: 'consent_date', label: 'Consent date' }
]

export interface ImportPreview {
  token: string
  fileName: string
  fileSizeBytes: number
  kind: 'csv' | 'xlsx'
  sheetName: string | null
  sheetNames: string[]
  headers: string[]
  sampleRows: string[][]
  suggestedMapping: ImportTarget[]
}

export type DuplicateMode = 'skip' | 'update' | 'fill_empty'
export type DateFormat = 'dmy' | 'mdy' | 'ymd'

export interface ImportOptions {
  mapping: ImportTarget[]
  duplicateMode: DuplicateMode
  defaultStatus: 'subscribed' | 'pending'
  /** Used when no consent-source column is mapped, or the cell is empty. */
  consentSource: string
  /** YYYY-MM-DD used when no consent-date column is mapped, or the cell is empty. */
  consentDate: string
  dateFormat: DateFormat
  groupId: number | null
  newGroupName: string
  /** User confirmed they have permission or another valid legal basis. */
  permissionConfirmed: boolean
}

export interface ImportRowIssue {
  row: number
  email: string
  reason: string
}

export interface ImportProgress {
  token: string
  processedRows: number
  bytesRead: number
  totalBytes: number
}

export interface ImportSummary {
  totalRows: number
  created: number
  updated: number
  skippedExisting: number
  duplicatesInFile: number
  invalid: number
  emptyRows: number
  suppressed: number
  addedToGroup: number
  groupId: number | null
  issues: ImportRowIssue[]
  durationMs: number
  /** True if the user stopped the import; batches already written are kept. */
  cancelled: boolean
}

// ---- Validation -------------------------------------------------------------

export type ContactFieldErrors = Partial<Record<keyof ContactInput, string>>

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate(v: string): boolean {
  if (!ISO_DATE.test(v)) return false
  const d = new Date(v + 'T00:00:00Z')
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

export function validateContactInput(input: ContactInput, isValidEmail: (e: string) => boolean): ContactFieldErrors {
  const e: ContactFieldErrors = {}
  if (!isValidEmail(normaliseEmail(input.email))) e.email = 'Enter a valid email address'
  const tooLong = (v: string, n: number) => v.length > n
  if (tooLong(input.firstName, 100)) e.firstName = 'Too long (max 100)'
  if (tooLong(input.lastName, 100)) e.lastName = 'Too long (max 100)'
  if (tooLong(input.company, 200)) e.company = 'Too long (max 200)'
  if (tooLong(input.phone, 50)) e.phone = 'Too long (max 50)'
  if (tooLong(input.country, 100)) e.country = 'Too long (max 100)'
  if (input.consentDate && !isIsoDate(input.consentDate)) e.consentDate = 'Use a valid date'
  if (input.subscriptionStatus === 'subscribed' && !input.consentSource.trim()) {
    e.consentSource = 'Record where this person gave permission (e.g. “Website signup form”)'
  }
  return e
}

// ---- Helpers ----------------------------------------------------------------

export function normaliseEmail(value: string): string {
  return value.trim().replace(/^mailto:/i, '').replace(/^<|>$/g, '').trim().toLowerCase()
}

export function customFieldKey(label: string): string {
  return (
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'field'
  )
}

export function displayName(c: Pick<Contact, 'firstName' | 'lastName' | 'email'>): string {
  const n = [c.firstName, c.lastName].filter(Boolean).join(' ')
  return n || c.email
}

/** Contacts a marketing campaign may be sent to. */
export function isSendable(c: Pick<Contact, 'subscriptionStatus' | 'suppressed'>): boolean {
  return c.subscriptionStatus === 'subscribed' && !c.suppressed
}
