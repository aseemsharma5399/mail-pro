import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import Papa from 'papaparse'
import type { ImportOptions, ImportPreview, ImportProgress, ImportRowIssue, ImportSummary, SubscriptionStatus } from '@shared/contacts'
import { isIsoDate } from '@shared/contacts'
import { getDb, transaction } from '../../db/database'
import { createLogger } from '../../logger'
import { UserError } from '../../userError'
import { createGroup, listFieldDefs, searchText, syncSuppression } from '../repository'
import { guessMapping, mappingProblems, normaliseRow, type NormalisedContact } from './mapping'
import { openRows, readPreview } from './parse'

const log = createLogger('import')
const BATCH = 500
const MAX_ISSUES = 5000

interface Session {
  path: string
  fileName: string
  cancelled: boolean
  running: boolean
  issues: ImportRowIssue[]
}
const sessions = new Map<string, Session>()

export async function previewImport(path: string): Promise<ImportPreview> {
  if (!existsSync(path)) throw new UserError('File not found.')
  const p = await readPreview(path)
  const token = randomUUID()
  sessions.set(token, { path, fileName: p.fileName, cancelled: false, running: false, issues: [] })
  return {
    token,
    fileName: p.fileName,
    fileSizeBytes: p.fileSizeBytes,
    kind: p.kind,
    sheetName: null,
    sheetNames: [],
    headers: p.headers,
    sampleRows: p.sampleRows,
    suggestedMapping: guessMapping(p.headers, listFieldDefs().map((d) => d.key))
  }
}

export function cancelImport(token: string): void {
  const s = sessions.get(token)
  if (s) s.cancelled = true
}

export function validateOptions(o: ImportOptions): void {
  const problems = mappingProblems(o.mapping)
  if (problems.length) throw new UserError(problems[0])
  if (!o.permissionConfirmed) {
    throw new UserError('Confirm that you have permission (or another valid legal basis) to email these contacts.')
  }
  const hasSourceColumn = o.mapping.includes('consent_source')
  if (!hasSourceColumn && !o.consentSource.trim()) {
    throw new UserError('Describe where these contacts gave permission (consent source).')
  }
  if (o.consentDate && !isIsoDate(o.consentDate)) throw new UserError('The default consent date is not a valid date.')
  if (o.groupId === null && o.newGroupName.trim().length > 80) throw new UserError('Group name is too long.')
}

const yieldToEventLoop = () => new Promise<void>((r) => setImmediate(r))

/**
 * Streams the file, validates and de-duplicates rows, and writes contacts in
 * batches of 500 (one transaction each). The UI stays responsive because the
 * loop yields between batches. Cancelling keeps the batches already written.
 */
export async function runImport(
  token: string,
  options: ImportOptions,
  onProgress: (p: ImportProgress) => void
): Promise<ImportSummary> {
  const session = sessions.get(token)
  if (!session) throw new UserError('This import has expired. Choose the file again.')
  if (session.running) throw new UserError('This import is already running.')
  validateOptions(options)
  session.running = true
  session.cancelled = false
  session.issues = []
  const started = Date.now()

  let groupId = options.groupId
  if (!groupId && options.newGroupName.trim()) groupId = createGroup(options.newGroupName.trim(), `Imported from ${session.fileName}`).id

  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const defaultSource = options.consentSource.trim() || `Import: ${session.fileName}`
  const defaultDate = options.consentDate || today
  const summary: ImportSummary = {
    totalRows: 0,
    created: 0,
    updated: 0,
    skippedExisting: 0,
    duplicatesInFile: 0,
    invalid: 0,
    emptyRows: 0,
    suppressed: 0,
    addedToGroup: 0,
    groupId,
    issues: [],
    durationMs: 0,
    cancelled: false
  }

  // Register any custom fields that are mapped.
  const customKeys = options.mapping.filter((m) => m.startsWith('custom:')).map((m) => m.slice(7))
  const db = getDb()
  const insDef = db.prepare('INSERT OR IGNORE INTO custom_field_defs (key, label) VALUES (?, ?)')
  for (const k of customKeys) insDef.run(k, k.replace(/_/g, ' ').replace(/\b\w/g, (x) => x.toUpperCase()))

  const findExisting = db.prepare(
    `SELECT c.id, c.subscription_status AS status, c.first_name, c.last_name, c.company, c.phone, c.country,
            c.custom_fields, c.consent_source, c.consent_date, s.reason AS suppressed
       FROM contacts c LEFT JOIN suppression_list s ON s.email = c.email WHERE c.email = ?`
  )
  const findSuppressed = db.prepare('SELECT reason FROM suppression_list WHERE email = ?')
  const insert = db.prepare(
    `INSERT INTO contacts (email, first_name, last_name, company, phone, country, custom_fields,
        subscription_status, consent_source, consent_date, search_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const update = db.prepare(
    `UPDATE contacts SET first_name = ?, last_name = ?, company = ?, phone = ?, country = ?, custom_fields = ?,
        subscription_status = ?, consent_source = ?, consent_date = ?, search_text = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`
  )
  const addMember = db.prepare('INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)')

  const seen = new Set<string>()
  const issue = (row: number, email: string, reason: string) => {
    if (session.issues.length < MAX_ISSUES) session.issues.push({ row, email, reason })
  }

  const statusRank: Record<SubscriptionStatus, number> = { subscribed: 0, pending: 0, unsubscribed: 1, bounced: 1, complained: 1 }

  function writeOne(c: NormalisedContact): void {
    const existing = findExisting.get(c.email) as
      | {
          id: number
          status: SubscriptionStatus
          first_name: string | null
          last_name: string | null
          company: string | null
          phone: string | null
          country: string | null
          custom_fields: string
          consent_source: string | null
          consent_date: string | null
          suppressed: string | null
        }
      | undefined

    const supp = existing ? existing.suppressed : (findSuppressed.get(c.email) as { reason: string } | undefined)?.reason ?? null
    let status: SubscriptionStatus = c.status ?? options.defaultStatus
    if (supp) {
      // Opt-outs always win: an import can never re-subscribe a suppressed address.
      status = supp === 'manual' ? 'unsubscribed' : (supp as SubscriptionStatus)
      summary.suppressed++
    }

    let contactId: number
    if (!existing) {
      const r = insert.run(
        c.email,
        c.firstName,
        c.lastName,
        c.company,
        c.phone,
        c.country,
        JSON.stringify(c.custom),
        status,
        c.consentSource ?? defaultSource,
        c.consentDate ?? defaultDate,
        searchText(c)
      )
      contactId = Number(r.lastInsertRowid)
      summary.created++
    } else {
      contactId = existing.id
      if (options.duplicateMode === 'skip') {
        // Leave the existing contact untouched (it can still be added to the group).
        status = existing.status
        summary.skippedExisting++
        if (supp) summary.suppressed--
      } else {
        const fill = options.duplicateMode === 'fill_empty'
        const pick = <T>(incoming: T | null, current: T | null): T | null =>
          fill ? (current ?? incoming) : (incoming ?? current)
        let custom: Record<string, string> = {}
        try {
          custom = JSON.parse(existing.custom_fields || '{}')
        } catch {
          custom = {}
        }
        for (const [k, v] of Object.entries(c.custom)) if (!fill || !custom[k]) custom[k] = v
        // Never upgrade an opted-out contact; an explicit opt-out in the file may downgrade.
        const newStatus =
          statusRank[existing.status] > statusRank[status] ? existing.status : c.status || supp ? status : existing.status
        const merged = {
          email: c.email,
          firstName: pick(c.firstName, existing.first_name),
          lastName: pick(c.lastName, existing.last_name),
          company: pick(c.company, existing.company),
          phone: pick(c.phone, existing.phone),
          country: pick(c.country, existing.country)
        }
        update.run(
          merged.firstName,
          merged.lastName,
          merged.company,
          merged.phone,
          merged.country,
          JSON.stringify(custom),
          newStatus,
          pick(c.consentSource, existing.consent_source),
          pick(c.consentDate, existing.consent_date),
          searchText(merged),
          contactId
        )
        status = newStatus
        summary.updated++
      }
    }
    if (status === 'unsubscribed' || status === 'bounced' || status === 'complained') {
      syncSuppression(c.email, status, `Import: ${session!.fileName}`)
    }
    if (groupId) summary.addedToGroup += Number(addMember.run(groupId, contactId).changes)
  }

  const { rows, bytesRead, totalBytes } = openRows(session.path)
  let header = true
  let batch: NormalisedContact[] = []

  const flush = async () => {
    if (batch.length === 0) return
    const items = batch
    batch = []
    transaction(() => {
      for (const c of items) writeOne(c)
    })
    onProgress({ token, processedRows: summary.totalRows, bytesRead: bytesRead(), totalBytes })
    await yieldToEventLoop()
  }

  try {
    for await (const { n: rowNo, cells } of rows) {
      if (header) {
        // The first non-blank row is the header row.
        if (cells.some((c) => c !== '')) header = false
        continue
      }
      if (session.cancelled) break
      const r = normaliseRow(cells, options.mapping, options)
      if (r.ok === 'empty') {
        summary.emptyRows++
        continue
      }
      summary.totalRows++
      if (r.ok === false) {
        summary.invalid++
        issue(rowNo, r.email, r.reason)
        continue
      }
      if (seen.has(r.contact.email)) {
        summary.duplicatesInFile++
        issue(rowNo, r.contact.email, 'Duplicate of an earlier row in this file')
        continue
      }
      seen.add(r.contact.email)
      batch.push(r.contact)
      if (batch.length >= BATCH) await flush()
    }
    if (!session.cancelled) await flush()
  } finally {
    await rows.return(undefined)
    session.running = false
  }

  summary.durationMs = Date.now() - started
  summary.cancelled = session.cancelled
  summary.issues = session.issues.slice(0, 200)
  db.prepare(
    `INSERT INTO contact_imports (file_name, total_rows, created, updated, skipped, invalid, group_id, consent_source, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    session.fileName,
    summary.totalRows,
    summary.created,
    summary.updated,
    summary.skippedExisting + summary.duplicatesInFile,
    summary.invalid,
    groupId,
    defaultSource,
    summary.durationMs
  )
  log.info(
    `Import ${session.cancelled ? 'cancelled' : 'finished'}: ${session.fileName} rows=${summary.totalRows} created=${summary.created} updated=${summary.updated} invalid=${summary.invalid} dupes=${summary.duplicatesInFile} in ${summary.durationMs} ms`
  )
  onProgress({ token, processedRows: summary.totalRows, bytesRead: totalBytes, totalBytes })
  return summary
}

export function importIssuesCsv(token: string): string {
  const s = sessions.get(token)
  if (!s) throw new UserError('This import has expired.')
  return Papa.unparse({ fields: ['Row', 'Email', 'Problem'], data: s.issues.map((i) => [i.row, i.email, i.reason]) })
}

export function writeIssues(token: string, path: string): number {
  const csv = importIssuesCsv(token)
  writeFileSync(path, '﻿' + csv, 'utf8')
  return sessions.get(token)!.issues.length
}

export function wasCancelled(token: string): boolean {
  return sessions.get(token)?.cancelled ?? false
}
