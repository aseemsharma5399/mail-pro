import { BrowserWindow, dialog } from 'electron'
import type {
  BulkAction,
  ContactInput,
  ContactQuery,
  ContactSelection,
  ImportOptions,
  SuppressionReason
} from '@shared/contacts'
import {
  addSuppression,
  bulkAction,
  ContactValidationError,
  contactStats,
  createContact,
  createGroup,
  deleteGroup,
  getContact,
  listContacts,
  listFieldDefs,
  listGroups,
  listSuppression,
  removeSuppression,
  updateContact,
  updateGroup,
  upsertFieldDef
} from '../contacts/repository'
import { exportContactsCsv } from '../contacts/export'
import { cancelImport, previewImport, runImport, writeIssues } from '../contacts/import/run'
import { recordEvent } from '../services/analytics'
import { UserError } from '../userError'

type Handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => void

const asId = (v: unknown): number => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1) throw new UserError('Invalid id')
  return n
}

/** Returns validation problems as data so forms can show them next to fields. */
function withFields<T>(fn: () => T): { ok: true; value: T } | { ok: false; errors: Record<string, string> } {
  try {
    return { ok: true, value: fn() }
  } catch (err) {
    if (err instanceof ContactValidationError) return { ok: false, errors: err.fields }
    throw err
  }
}

const REASONS: SuppressionReason[] = ['unsubscribed', 'bounced', 'complained', 'manual']

function parentWindow() {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
}

export function registerContactsIpc(handle: Handle): void {
  handle('contacts:list', (q: ContactQuery) => listContacts(q ?? {}))
  handle('contacts:get', (id: number) => getContact(asId(id)))
  handle('contacts:stats', () => contactStats())
  handle('contacts:create', (input: ContactInput) => withFields(() => createContact(input)))
  handle('contacts:update', (id: number, input: ContactInput) => withFields(() => updateContact(asId(id), input)))
  handle('contacts:bulk', (sel: ContactSelection, action: BulkAction) => bulkAction(sel, action))

  handle('groups:list', () => listGroups())
  handle('groups:create', (name: string, description: string) => withFields(() => createGroup(String(name ?? ''), String(description ?? ''))))
  handle('groups:update', (id: number, name: string, description: string) =>
    withFields(() => updateGroup(asId(id), String(name ?? ''), String(description ?? '')))
  )
  handle('groups:delete', (id: number, deleteContacts: boolean) => deleteGroup(asId(id), deleteContacts === true))

  handle('fields:list', () => listFieldDefs())
  handle('fields:create', (label: string) => upsertFieldDef(String(label ?? '')))

  handle('suppression:list', (search: string, page: number) => listSuppression(String(search ?? ''), Number(page) || 1))
  handle('suppression:add', (emails: string[], reason: SuppressionReason, source: string) => {
    if (!Array.isArray(emails)) throw new UserError('Expected a list of email addresses')
    if (!REASONS.includes(reason)) throw new UserError('Unknown suppression reason')
    return addSuppression(emails.map(String).slice(0, 100000), reason, String(source ?? 'Manual entry'))
  })
  handle('suppression:remove', (ids: number[]) => removeSuppression((ids ?? []).map(asId)))

  // ---- Import / export ----
  handle('import:chooseFile', async () => {
    const win = parentWindow()
    const opts = {
      title: 'Import contacts',
      properties: ['openFile'] as 'openFile'[],
      filters: [
        { name: 'Spreadsheets', extensions: ['csv', 'xlsx', 'txt', 'tsv'] },
        { name: 'All files', extensions: ['*'] }
      ]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    return previewImport(r.filePaths[0])
  })
  handle('import:run', async (token: string, options: ImportOptions) => {
    const win = parentWindow()
    const summary = await runImport(String(token), options, (p) => {
      if (win && !win.isDestroyed()) win.webContents.send('import:progress', p)
    })
    recordEvent('contacts_imported', { rows: summary.totalRows, created: summary.created, durationMs: summary.durationMs })
    return summary
  })
  handle('import:cancel', (token: string) => cancelImport(String(token)))
  handle('import:saveIssues', async (token: string) => {
    const win = parentWindow()
    const opts = { title: 'Save rows that were not imported', defaultPath: 'import-problems.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    return { path: r.filePath, rows: writeIssues(String(token), r.filePath) }
  })
  handle('contacts:export', async (q: ContactQuery) => {
    const win = parentWindow()
    const stamp = new Date().toISOString().slice(0, 10)
    const opts = { title: 'Export contacts', defaultPath: `contacts-${stamp}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    return { path: r.filePath, rows: await exportContactsCsv(q ?? {}, r.filePath) }
  })
}
