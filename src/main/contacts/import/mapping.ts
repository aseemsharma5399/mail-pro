import type { DateFormat, ImportOptions, ImportTarget, SubscriptionStatus } from '@shared/contacts'
import { customFieldKey, isIsoDate, normaliseEmail } from '@shared/contacts'
import { isValidEmail } from '@shared/smtp'

// Pure helpers: header → field guessing and row → contact normalisation.

const SYNONYMS: [Exclude<ImportTarget, 'ignore' | `custom:${string}`>, string[]][] = [
  ['email', ['email', 'e-mail', 'email address', 'e-mail address', 'emailaddress', 'mail', 'email id', 'e mail', 'work email']],
  ['first_name', ['first name', 'firstname', 'first', 'given name', 'fname', 'forename']],
  ['last_name', ['last name', 'lastname', 'last', 'surname', 'family name', 'lname']],
  ['full_name', ['name', 'full name', 'fullname', 'contact name', 'contact']],
  ['company', ['company', 'company name', 'organisation', 'organization', 'business', 'org', 'employer']],
  ['phone', ['phone', 'phone number', 'telephone', 'tel', 'mobile', 'mobile number', 'cell', 'contact number']],
  ['country', ['country', 'country name', 'nation', 'country/region']],
  ['subscription_status', ['status', 'subscription', 'subscription status', 'subscribed', 'opt in', 'opt-in', 'optin', 'marketing consent', 'email consent']],
  ['consent_source', ['consent source', 'source', 'signup source', 'sign up source', 'lead source', 'opt in source']],
  ['consent_date', ['consent date', 'signup date', 'sign up date', 'opt in date', 'opt-in date', 'date subscribed', 'subscribed date', 'subscription date']]
]

const norm = (h: string) => h.toLowerCase().replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim()

export function guessMapping(headers: string[], knownCustomKeys: string[] = []): ImportTarget[] {
  const used = new Set<string>()
  return headers.map((h) => {
    const n = norm(h)
    for (const [target, words] of SYNONYMS) {
      if (!used.has(target) && words.includes(n)) {
        used.add(target)
        return target
      }
    }
    const key = customFieldKey(h)
    if (knownCustomKeys.includes(key)) return `custom:${key}` as ImportTarget
    return 'ignore'
  })
}

export function mappingProblems(mapping: ImportTarget[]): string[] {
  const problems: string[] = []
  const count = (t: ImportTarget) => mapping.filter((m) => m === t).length
  if (count('email') === 0) problems.push('Choose which column contains the email address.')
  for (const t of ['email', 'first_name', 'last_name', 'full_name', 'company', 'phone', 'country', 'subscription_status', 'consent_source', 'consent_date'] as const) {
    if (count(t) > 1) problems.push(`More than one column is mapped to "${t.replace(/_/g, ' ')}".`)
  }
  const customs = mapping.filter((m) => m.startsWith('custom:'))
  if (new Set(customs).size !== customs.length) problems.push('Two columns are mapped to the same custom field.')
  if (count('full_name') && (count('first_name') || count('last_name'))) {
    problems.push('Map either "Full name" or first/last name, not both.')
  }
  return problems
}

const OPT_IN = new Set(['subscribed', 'subscribe', 'yes', 'y', 'true', '1', 'opt in', 'opt-in', 'opted in', 'optin', 'active', 'confirmed'])
const OPT_OUT = new Set(['unsubscribed', 'unsubscribe', 'no', 'n', 'false', '0', 'opt out', 'opt-out', 'opted out', 'optout', 'inactive'])
const PENDING = new Set(['pending', 'unconfirmed', 'awaiting confirmation'])

export function parseStatus(value: string): SubscriptionStatus | null {
  const v = value.trim().toLowerCase()
  if (!v) return null
  if (OPT_IN.has(v)) return 'subscribed'
  if (OPT_OUT.has(v)) return 'unsubscribed'
  if (PENDING.has(v)) return 'pending'
  if (v === 'bounced' || v === 'hard bounce' || v === 'cleaned') return 'bounced'
  if (v === 'complained' || v === 'spam' || v === 'spam complaint') return 'complained'
  return null
}

/** Parses a date cell to YYYY-MM-DD. Returns null if it can't be read unambiguously. */
export function parseDate(value: string, format: DateFormat): string | null {
  const v = value.trim()
  if (!v) return null
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(v)
  const pad = (n: string) => n.padStart(2, '0')
  if (iso) {
    const d = `${iso[1]}-${pad(iso[2])}-${pad(iso[3])}`
    return isIsoDate(d) ? d : null
  }
  const m = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[ T].*)?$/.exec(v)
  if (!m) return null
  let y: string, mo: string, d: string
  if (m[1].length === 4) [y, mo, d] = [m[1], m[2], m[3]]
  else if (format === 'mdy') [mo, d, y] = [m[1], m[2], m[3]]
  else [d, mo, y] = [m[1], m[2], m[3]]
  if (y.length === 2) y = (Number(y) > 50 ? '19' : '20') + y
  const out = `${y}-${pad(mo)}-${pad(d)}`
  return isIsoDate(out) ? out : null
}

export interface NormalisedContact {
  email: string
  firstName: string | null
  lastName: string | null
  company: string | null
  phone: string | null
  country: string | null
  status: SubscriptionStatus | null // null → use the import default
  consentSource: string | null
  consentDate: string | null
  custom: Record<string, string>
}

export type RowResult = { ok: true; contact: NormalisedContact } | { ok: false; email: string; reason: string } | { ok: 'empty' }

export function splitFullName(full: string): { first: string | null; last: string | null } {
  const parts = full.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { first: null, last: null }
  if (parts.length === 1) return { first: parts[0], last: null }
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] }
}

const cut = (v: string, n: number): string | null => {
  const t = v.trim()
  return t ? t.slice(0, n) : null
}

export function normaliseRow(cells: string[], mapping: ImportTarget[], opts: Pick<ImportOptions, 'dateFormat'>): RowResult {
  if (cells.every((c) => !c || !c.trim())) return { ok: 'empty' }
  const c: NormalisedContact = {
    email: '',
    firstName: null,
    lastName: null,
    company: null,
    phone: null,
    country: null,
    status: null,
    consentSource: null,
    consentDate: null,
    custom: {}
  }
  let rawEmail = ''
  mapping.forEach((target, i) => {
    const v = (cells[i] ?? '').trim()
    if (target === 'ignore' || v === '') return
    switch (target) {
      case 'email':
        rawEmail = v
        break
      case 'first_name':
        c.firstName = cut(v, 100)
        break
      case 'last_name':
        c.lastName = cut(v, 100)
        break
      case 'full_name': {
        const s = splitFullName(v)
        c.firstName = s.first?.slice(0, 100) ?? null
        c.lastName = s.last?.slice(0, 100) ?? null
        break
      }
      case 'company':
        c.company = cut(v, 200)
        break
      case 'phone':
        c.phone = cut(v, 50)
        break
      case 'country':
        c.country = cut(v, 100)
        break
      case 'subscription_status':
        c.status = parseStatus(v)
        break
      case 'consent_source':
        c.consentSource = cut(v, 200)
        break
      case 'consent_date':
        c.consentDate = parseDate(v, opts.dateFormat)
        break
      default:
        if (target.startsWith('custom:')) c.custom[target.slice(7)] = v.slice(0, 1000)
    }
  })
  if (!rawEmail) return { ok: false, email: '', reason: 'No email address' }
  const email = normaliseEmail(rawEmail)
  if (!isValidEmail(email)) return { ok: false, email: rawEmail, reason: 'Invalid email address' }
  c.email = email
  return { ok: true, contact: c }
}
