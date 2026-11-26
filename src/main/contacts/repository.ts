import type {
  BulkAction,
  Contact,
  ContactGroup,
  ContactInput,
  ContactPage,
  ContactQuery,
  ContactSelection,
  ContactStats,
  CustomFieldDef,
  SubscriptionStatus,
  SuppressionEntry,
  SuppressionReason
} from '@shared/contacts'
import { customFieldKey, normaliseEmail, validateContactInput } from '@shared/contacts'
import { isValidEmail } from '@shared/smtp'
import { getDb, transaction } from '../db/database'
import { UserError } from '../userError'

type SqlValue = string | number | null
type Params = Record<string, SqlValue>

export class ContactValidationError extends UserError {
  constructor(public fields: Record<string, string>) {
    super(Object.values(fields)[0] ?? 'Invalid contact')
  }
}

const STATUS_TO_SUPPRESSION: Partial<Record<SubscriptionStatus, SuppressionReason>> = {
  unsubscribed: 'unsubscribed',
  bounced: 'bounced',
  complained: 'complained'
}

export function searchText(c: {
  email: string
  firstName?: string | null
  lastName?: string | null
  company?: string | null
  phone?: string | null
  country?: string | null
}): string {
  return [c.email, c.firstName, c.lastName, c.company, c.phone, c.country]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

const clean = (v: string | null | undefined): string | null => {
  const t = (v ?? '').trim()
  return t ? t : null
}

// ---- Query building ---------------------------------------------------------

function buildWhere(q: ContactQuery): { where: string; params: Params } {
  const parts: string[] = []
  const params: Params = {}
  const search = q.search?.trim().toLowerCase()
  if (search) {
    // Every word must appear somewhere in the searchable text.
    search
      .split(/\s+/)
      .slice(0, 6)
      .forEach((word, i) => {
        parts.push(`c.search_text LIKE :s${i} ESCAPE '\\'`)
        params[`s${i}`] = `%${word.replace(/[\\%_]/g, (m) => '\\' + m)}%`
      })
  }
  switch (q.status) {
    case 'sendable':
      parts.push(`c.subscription_status = 'subscribed' AND s.id IS NULL`)
      break
    case 'suppressed':
      parts.push('s.id IS NOT NULL')
      break
    case undefined:
    case '':
      break
    default:
      parts.push('c.subscription_status = :status')
      params.status = q.status
  }
  if (q.groupId) {
    parts.push('EXISTS (SELECT 1 FROM contact_group_members m WHERE m.contact_id = c.id AND m.group_id = :groupId)')
    params.groupId = q.groupId
  } else if (q.ungrouped) {
    parts.push('NOT EXISTS (SELECT 1 FROM contact_group_members m WHERE m.contact_id = c.id)')
  }
  if (q.consent === 'with') parts.push(`COALESCE(c.consent_source, '') != ''`)
  if (q.consent === 'without') parts.push(`COALESCE(c.consent_source, '') = ''`)
  return { where: parts.length ? 'WHERE ' + parts.join(' AND ') : '', params }
}

const SORTS: Record<string, string> = {
  created_desc: 'c.created_at DESC, c.id DESC',
  created_asc: 'c.created_at ASC, c.id ASC',
  name: "COALESCE(NULLIF(c.last_name, ''), NULLIF(c.first_name, ''), c.email) COLLATE NOCASE, c.first_name COLLATE NOCASE, c.id",
  email: 'c.email COLLATE NOCASE, c.id',
  company: "COALESCE(NULLIF(c.company, ''), '~') COLLATE NOCASE, c.id"
}

const FROM = 'FROM contacts c LEFT JOIN suppression_list s ON s.email = c.email'

interface Row {
  id: number
  email: string
  first_name: string | null
  last_name: string | null
  company: string | null
  phone: string | null
  country: string | null
  custom_fields: string
  subscription_status: SubscriptionStatus
  consent_source: string | null
  consent_date: string | null
  suppressed: SuppressionReason | null
  created_at: string
  updated_at: string
}

function toContacts(rows: Row[]): Contact[] {
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const memberships = getDb()
    .prepare(
      `SELECT contact_id, group_id FROM contact_group_members WHERE contact_id IN (${ids.map(() => '?').join(',')})`
    )
    .all(...ids) as { contact_id: number; group_id: number }[]
  const groups = new Map<number, number[]>()
  for (const m of memberships) {
    const list = groups.get(m.contact_id) ?? []
    list.push(m.group_id)
    groups.set(m.contact_id, list)
  }
  return rows.map((r) => {
    let custom: Record<string, string> = {}
    try {
      custom = JSON.parse(r.custom_fields || '{}')
    } catch {
      custom = {}
    }
    return {
      id: r.id,
      email: r.email,
      firstName: r.first_name,
      lastName: r.last_name,
      company: r.company,
      phone: r.phone,
      country: r.country,
      customFields: custom,
      subscriptionStatus: r.subscription_status,
      consentSource: r.consent_source,
      consentDate: r.consent_date,
      suppressed: r.suppressed,
      groupIds: groups.get(r.id) ?? [],
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }
  })
}

const SELECT = `SELECT c.id, c.email, c.first_name, c.last_name, c.company, c.phone, c.country, c.custom_fields,
  c.subscription_status, c.consent_source, c.consent_date, s.reason AS suppressed, c.created_at, c.updated_at`

export function listContacts(q: ContactQuery = {}): ContactPage {
  const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 500)
  const { where, params } = buildWhere(q)
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n ${FROM} ${where}`).get(params) as { n: number }).n)
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const page = Math.min(Math.max(q.page ?? 1, 1), pages)
  const rows = getDb()
    .prepare(`${SELECT} ${FROM} ${where} ORDER BY ${SORTS[q.sort ?? 'created_desc'] ?? SORTS.created_desc} LIMIT :limit OFFSET :offset`)
    .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as Row[]
  return { rows: toContacts(rows), total, page, pageSize }
}

export function getContact(id: number): Contact {
  const row = getDb().prepare(`${SELECT} ${FROM} WHERE c.id = ?`).get(id) as Row | undefined
  if (!row) throw new UserError('Contact not found. It may have been deleted.')
  return toContacts([row])[0]
}

export function findContactIdByEmail(email: string): number | null {
  const r = getDb().prepare('SELECT id FROM contacts WHERE email = ?').get(normaliseEmail(email)) as { id: number } | undefined
  return r?.id ?? null
}

/** All contact ids for a selection (explicit ids, or everything matching a query). */
export function resolveSelection(sel: ContactSelection): number[] {
  if ('ids' in sel) return sel.ids.filter((n) => Number.isInteger(n) && n > 0)
  const { where, params } = buildWhere(sel.query)
  return (getDb().prepare(`SELECT c.id ${FROM} ${where}`).all(params) as { id: number }[]).map((r) => r.id)
}

export function contactStats(): ContactStats {
  const r = getDb()
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(c.subscription_status = 'subscribed' AND s.id IS NULL) AS sendable,
         SUM(c.subscription_status = 'subscribed') AS subscribed,
         SUM(c.subscription_status = 'unsubscribed') AS unsubscribed,
         SUM(c.subscription_status = 'bounced') AS bounced,
         SUM(c.subscription_status = 'pending') AS pending,
         SUM(c.subscription_status = 'complained') AS complained,
         SUM(s.id IS NOT NULL) AS suppressed,
         SUM(COALESCE(c.consent_source, '') = '') AS withoutConsent
       ${FROM}`
    )
    .get() as Record<string, number | null>
  const n = (k: string) => Number(r[k] ?? 0)
  return {
    total: n('total'),
    sendable: n('sendable'),
    subscribed: n('subscribed'),
    unsubscribed: n('unsubscribed'),
    bounced: n('bounced'),
    pending: n('pending'),
    complained: n('complained'),
    suppressed: n('suppressed'),
    withoutConsent: n('withoutConsent')
  }
}

// ---- Create / update / delete ---------------------------------------------

function validate(input: ContactInput): ContactInput {
  const normalised: ContactInput = {
    ...input,
    email: normaliseEmail(input.email),
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    company: input.company.trim(),
    phone: input.phone.trim(),
    country: input.country.trim(),
    consentSource: input.consentSource.trim(),
    consentDate: input.consentDate.trim(),
    customFields: Object.fromEntries(
      Object.entries(input.customFields ?? {})
        .map(([k, v]) => [customFieldKey(k), String(v ?? '').trim().slice(0, 1000)])
        .filter(([, v]) => v !== '')
    )
  }
  const errors = validateContactInput(normalised, isValidEmail)
  if (Object.keys(errors).length) throw new ContactValidationError(errors as Record<string, string>)
  return normalised
}

/** Keeps the suppression list in step with a contact's subscription status. */
export function syncSuppression(email: string, status: SubscriptionStatus, source: string): void {
  const reason = STATUS_TO_SUPPRESSION[status]
  if (reason) {
    getDb()
      .prepare(
        `INSERT INTO suppression_list (email, reason, source) VALUES (?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET reason = excluded.reason`
      )
      .run(email, reason, source)
  } else if (status === 'subscribed' || status === 'pending') {
    getDb().prepare('DELETE FROM suppression_list WHERE email = ?').run(email)
  }
}

function setGroups(contactId: number, groupIds: number[]): void {
  getDb().prepare('DELETE FROM contact_group_members WHERE contact_id = ?').run(contactId)
  const ins = getDb().prepare('INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) SELECT id, ? FROM contact_groups WHERE id = ?')
  for (const g of new Set(groupIds)) ins.run(contactId, g)
}

function ensureFieldDefs(keys: string[]): void {
  const ins = getDb().prepare('INSERT OR IGNORE INTO custom_field_defs (key, label) VALUES (?, ?)')
  for (const k of keys) ins.run(k, k.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()))
}

export function createContact(raw: ContactInput): Contact {
  const c = validate(raw)
  if (findContactIdByEmail(c.email)) {
    throw new ContactValidationError({ email: 'A contact with this email already exists' })
  }
  const id = transaction(() => {
    const r = getDb()
      .prepare(
        `INSERT INTO contacts (email, first_name, last_name, company, phone, country, custom_fields,
            subscription_status, consent_source, consent_date, search_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        c.email,
        clean(c.firstName),
        clean(c.lastName),
        clean(c.company),
        clean(c.phone),
        clean(c.country),
        JSON.stringify(c.customFields),
        c.subscriptionStatus,
        clean(c.consentSource),
        clean(c.consentDate),
        searchText(c)
      )
    const id = Number(r.lastInsertRowid)
    ensureFieldDefs(Object.keys(c.customFields))
    setGroups(id, c.groupIds)
    syncSuppression(c.email, c.subscriptionStatus, 'contact edit')
    return id
  })
  return getContact(id)
}

export function updateContact(id: number, raw: ContactInput): Contact {
  const c = validate(raw)
  const before = getContact(id)
  const other = findContactIdByEmail(c.email)
  if (other && other !== id) throw new ContactValidationError({ email: 'Another contact already uses this email' })
  transaction(() => {
    getDb()
      .prepare(
        `UPDATE contacts SET email = ?, first_name = ?, last_name = ?, company = ?, phone = ?, country = ?,
           custom_fields = ?, subscription_status = ?, consent_source = ?, consent_date = ?, search_text = ?,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(
        c.email,
        clean(c.firstName),
        clean(c.lastName),
        clean(c.company),
        clean(c.phone),
        clean(c.country),
        JSON.stringify(c.customFields),
        c.subscriptionStatus,
        clean(c.consentSource),
        clean(c.consentDate),
        searchText(c),
        id
      )
    ensureFieldDefs(Object.keys(c.customFields))
    setGroups(id, c.groupIds)
    // The old address keeps any suppression entry it had: that address opted out.
    if (before.subscriptionStatus !== c.subscriptionStatus || before.email !== c.email) {
      syncSuppression(c.email, c.subscriptionStatus, 'contact edit')
    }
  })
  return getContact(id)
}

const CHUNK = 500
function inChunks(ids: number[], fn: (chunk: number[], placeholders: string) => void): void {
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    fn(chunk, chunk.map(() => '?').join(','))
  }
}

export function bulkAction(sel: ContactSelection, action: BulkAction): { affected: number } {
  const ids = resolveSelection(sel)
  if (ids.length === 0) return { affected: 0 }
  let affected = 0
  transaction(() => {
    switch (action.kind) {
      case 'delete':
        inChunks(ids, (chunk, ph) => {
          affected += Number(getDb().prepare(`DELETE FROM contacts WHERE id IN (${ph})`).run(...chunk).changes)
        })
        break
      case 'addToGroup': {
        getGroup(action.groupId)
        const ins = getDb().prepare('INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)')
        for (const id of ids) affected += Number(ins.run(action.groupId, id).changes)
        break
      }
      case 'removeFromGroup':
        inChunks(ids, (chunk, ph) => {
          affected += Number(
            getDb()
              .prepare(`DELETE FROM contact_group_members WHERE group_id = ? AND contact_id IN (${ph})`)
              .run(action.groupId, ...chunk).changes
          )
        })
        break
      case 'unsubscribe':
        inChunks(ids, (chunk, ph) => {
          const emails = getDb()
            .prepare(`SELECT email FROM contacts WHERE id IN (${ph}) AND subscription_status != 'unsubscribed'`)
            .all(...chunk) as { email: string }[]
          getDb()
            .prepare(`UPDATE contacts SET subscription_status = 'unsubscribed', updated_at = CURRENT_TIMESTAMP WHERE id IN (${ph})`)
            .run(...chunk)
          for (const e of emails) syncSuppression(e.email, 'unsubscribed', 'bulk unsubscribe')
          affected += emails.length
        })
        break
    }
  })
  return { affected }
}

// ---- Groups -----------------------------------------------------------------

export function listGroups(): ContactGroup[] {
  const rows = getDb()
    .prepare(
      `SELECT g.id, g.name, g.description, g.created_at,
         (SELECT COUNT(*) FROM contact_group_members m WHERE m.group_id = g.id) AS members,
         (SELECT COUNT(*) FROM contact_group_members m JOIN contacts c ON c.id = m.contact_id
            LEFT JOIN suppression_list s ON s.email = c.email
           WHERE m.group_id = g.id AND c.subscription_status = 'subscribed' AND s.id IS NULL) AS sendable
       FROM contact_groups g ORDER BY g.name COLLATE NOCASE`
    )
    .all() as { id: number; name: string; description: string | null; created_at: string; members: number; sendable: number }[]
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    createdAt: r.created_at,
    members: Number(r.members),
    sendable: Number(r.sendable)
  }))
}

function getGroup(id: number): ContactGroup {
  const g = listGroups().find((x) => x.id === id)
  if (!g) throw new UserError('Group not found. It may have been deleted.')
  return g
}

function checkGroupName(name: string, exceptId?: number): string {
  const n = name.trim()
  if (!n) throw new ContactValidationError({ name: 'Enter a group name' })
  if (n.length > 80) throw new ContactValidationError({ name: 'Keep the name under 80 characters' })
  const clash = getDb().prepare('SELECT id FROM contact_groups WHERE name = ? COLLATE NOCASE').get(n) as { id: number } | undefined
  if (clash && clash.id !== exceptId) throw new ContactValidationError({ name: 'A group with this name already exists' })
  return n
}

export function createGroup(name: string, description = ''): ContactGroup {
  const n = checkGroupName(name)
  const r = getDb().prepare('INSERT INTO contact_groups (name, description) VALUES (?, ?)').run(n, clean(description))
  return getGroup(Number(r.lastInsertRowid))
}

export function updateGroup(id: number, name: string, description = ''): ContactGroup {
  getGroup(id)
  const n = checkGroupName(name, id)
  getDb()
    .prepare('UPDATE contact_groups SET name = ?, description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(n, clean(description), id)
  return getGroup(id)
}

/** Deletes a group. Its contacts stay in the database unless deleteContacts is set. */
export function deleteGroup(id: number, deleteContacts = false): { deletedContacts: number } {
  getGroup(id)
  let deletedContacts = 0
  transaction(() => {
    if (deleteContacts) {
      // Only contacts that belong to no other group.
      deletedContacts = Number(
        getDb()
          .prepare(
            `DELETE FROM contacts WHERE id IN (
               SELECT contact_id FROM contact_group_members WHERE group_id = :g
               AND contact_id NOT IN (SELECT contact_id FROM contact_group_members WHERE group_id != :g))`
          )
          .run({ g: id }).changes
      )
    }
    getDb().prepare('DELETE FROM contact_groups WHERE id = ?').run(id)
  })
  return { deletedContacts }
}

// ---- Suppression list -------------------------------------------------------

export function listSuppression(search = '', page = 1, pageSize = 100): { rows: SuppressionEntry[]; total: number } {
  const term = `%${search.trim().toLowerCase().replace(/[\\%_]/g, (m) => '\\' + m)}%`
  const total = Number(
    (getDb().prepare(`SELECT COUNT(*) AS n FROM suppression_list WHERE email LIKE ? ESCAPE '\\'`).get(term) as { n: number }).n
  )
  const rows = getDb()
    .prepare(
      `SELECT s.id, s.email, s.reason, s.source, s.created_at, (c.id IS NOT NULL) AS has_contact
         FROM suppression_list s LEFT JOIN contacts c ON c.email = s.email
        WHERE s.email LIKE ? ESCAPE '\\'
        ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`
    )
    .all(term, pageSize, (Math.max(page, 1) - 1) * pageSize) as {
    id: number
    email: string
    reason: SuppressionReason
    source: string | null
    created_at: string
    has_contact: number
  }[]
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      email: r.email,
      reason: r.reason,
      source: r.source,
      createdAt: r.created_at,
      hasContact: r.has_contact === 1
    }))
  }
}

/**
 * Adds addresses to the suppression list. Matching contacts are marked
 * unsubscribed / bounced / complained so they can never be sent marketing email.
 */
export function addSuppression(
  emails: string[],
  reason: SuppressionReason,
  source: string
): { added: number; alreadyPresent: number; invalid: string[] } {
  const invalid: string[] = []
  let added = 0
  let alreadyPresent = 0
  const unique = [...new Set(emails.map(normaliseEmail).filter(Boolean))]
  transaction(() => {
    const ins = getDb().prepare('INSERT OR IGNORE INTO suppression_list (email, reason, source) VALUES (?, ?, ?)')
    const status: SubscriptionStatus = reason === 'manual' ? 'unsubscribed' : reason
    const upd = getDb().prepare(
      `UPDATE contacts SET subscription_status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE email = ? AND subscription_status IN ('subscribed', 'pending')`
    )
    for (const e of unique) {
      if (!isValidEmail(e)) {
        invalid.push(e)
        continue
      }
      if (Number(ins.run(e, reason, source || null).changes) > 0) added++
      else alreadyPresent++
      upd.run(status, e)
    }
  })
  return { added, alreadyPresent, invalid }
}

/**
 * Removes addresses from the suppression list. Contacts stay unsubscribed; the user
 * must re-subscribe them explicitly (and should only do so with fresh consent).
 */
export function removeSuppression(ids: number[]): { removed: number } {
  let removed = 0
  transaction(() => {
    inChunks(ids, (chunk, ph) => {
      removed += Number(getDb().prepare(`DELETE FROM suppression_list WHERE id IN (${ph})`).run(...chunk).changes)
    })
  })
  return { removed }
}

export function isSuppressed(email: string): SuppressionReason | null {
  const r = getDb().prepare('SELECT reason FROM suppression_list WHERE email = ?').get(normaliseEmail(email)) as
    | { reason: SuppressionReason }
    | undefined
  return r?.reason ?? null
}

// ---- Custom fields ------------------------------------------------------------

export function listFieldDefs(): CustomFieldDef[] {
  return getDb().prepare('SELECT key, label FROM custom_field_defs ORDER BY label COLLATE NOCASE').all() as unknown as CustomFieldDef[]
}

export function upsertFieldDef(label: string): CustomFieldDef {
  const l = label.trim().slice(0, 60)
  if (!l) throw new UserError('Enter a field name')
  const key = customFieldKey(l)
  getDb().prepare('INSERT OR IGNORE INTO custom_field_defs (key, label) VALUES (?, ?)').run(key, l)
  return getDb().prepare('SELECT key, label FROM custom_field_defs WHERE key = ?').get(key) as unknown as CustomFieldDef
}
