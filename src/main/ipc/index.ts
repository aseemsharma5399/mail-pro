import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { release } from 'node:os'
import { statSync } from 'node:fs'
import type { AppInfo, AppSettings, BackupResult, ResolvedTheme } from '@shared/types'
import { join } from 'node:path'
import { backupDatabase, getDataDir, getDatabasePath, getDatabaseSize, getSchemaVersion } from '../db/database'
import { cancelStagedRestore, embedAssetsInBackup, inspectBackup, stageRestore, takeRestoreResult } from '../db/restore'
import { getLogDirectory, createLogger } from '../logger'
import { UserError } from '../userError'
import { getDashboardSummary } from '../services/dashboard'
import { getAllSettings, setSetting } from '../services/settings'
import { recordEvent } from '../services/analytics'
import { applyTitleBarTheme, applyThemeSource } from '../window'
import { getLicenseStatus, isUnlocked, signInWithKey, signOut, verifyLicense } from '../licensing'
import type { SmtpAccountInput, SmtpSaveResult } from '@shared/smtp'
import { createAccount, deleteAccount, listAccounts, updateAccount, ValidationError } from '../smtp/accounts'
import { getDetails, sendTest, setEnabled, testAccount, testUnsaved } from '../smtp/service'
import { registerContactsIpc } from './contacts'
import { registerTemplatesIpc } from './templates'
import { registerCampaignsIpc } from './campaigns'
import { registerQueueIpc } from './queue'
import { registerReportsIpc } from './reports'
import { registerInboxIpc } from './inbox'
import { notifyQueueChanged } from '../sending/notify'

const log = createLogger('ipc')

/** Registers a handler that logs failures and passes a clean message to the renderer. */
/** What still works while the app is locked (licence sign-in screen). */
const ALLOWED_WHILE_LOCKED = new Set(['app:getInfo', 'app:openFolder', 'app:trackPage', 'settings:getAll', 'window:setTitleBarTheme', 'db:restoreResult'])

export function handle<A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>): void {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      // Locked (no valid licence sign-in): refuse everything except the sign-in itself.
      if (!channel.startsWith('license:') && !ALLOWED_WHILE_LOCKED.has(channel) && !isUnlocked()) {
        throw new UserError('Mail Studio Pro is locked. Sign in with your licence key.')
      }
      return await fn(...(args as A))
    } catch (err) {
      if (err instanceof UserError) {
        log.warn(`IPC ${channel}: ${err.message}`)
      } else {
        log.error(`IPC ${channel} failed`, err)
        recordEvent('error', { channel })
      }
      throw new Error(err instanceof Error ? err.message : String(err))
    }
  })
}

export function registerIpc(): void {
  handle('app:getInfo', (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    osRelease: release(),
    arch: process.arch,
    userDataPath: app.getPath('userData'),
    databasePath: getDatabasePath(),
    databaseSizeBytes: getDatabaseSize(),
    schemaVersion: getSchemaVersion(),
    logDirectory: getLogDirectory()
  }))

  handle('app:openFolder', async (which: 'data' | 'logs') => {
    const target = which === 'logs' ? getLogDirectory() : app.getPath('userData')
    const err = await shell.openPath(target)
    if (err) throw new Error(err)
  })

  handle('app:trackPage', (page: string) => {
    if (typeof page === 'string' && /^[a-z-]{1,40}$/.test(page)) recordEvent('page_view', { page })
  })

  handle('dashboard:getSummary', () => getDashboardSummary())

  handle('settings:getAll', () => getAllSettings())
  handle('settings:set', <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    const next = setSetting(key, value)
    if (key === 'theme') applyThemeSource(next.theme)
    return next
  })

  handle('window:setTitleBarTheme', (theme: ResolvedTheme) => {
    for (const win of BrowserWindow.getAllWindows()) applyTitleBarTheme(win, theme)
  })

  handle('db:backup', async (): Promise<BackupResult> => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    const win = BrowserWindow.getFocusedWindow()
    const options = {
      title: 'Back up database',
      defaultPath: `MailStudioPro-backup-${stamp}.db`,
      filters: [{ name: 'SQLite database', extensions: ['db'] }]
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { canceled: true }
    backupDatabase(result.filePath)
    let images = 0
    try {
      images = embedAssetsInBackup(result.filePath, join(app.getPath('userData'), 'assets'))
    } catch (err) {
      log.warn('Could not add template images to the backup', err)
    }
    const sizeBytes = statSync(result.filePath).size
    recordEvent('database_backup', { sizeBytes })
    log.info(`Database backed up to ${result.filePath} (${images} images)`)
    return { canceled: false, path: result.filePath, sizeBytes, images }
  })

  // ---- Restore: choose and check a file, then apply it on restart ----
  handle('db:chooseRestore', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const options = {
      title: 'Restore from backup',
      properties: ['openFile'] as ('openFile')[],
      filters: [{ name: 'Mail Studio Pro backup', extensions: ['db'] }, { name: 'All files', extensions: ['*'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (r.canceled || !r.filePaths[0]) return null
    return inspectBackup(r.filePaths[0])
  })
  handle('db:restore', (path: string) => {
    const info = stageRestore(String(path), getDataDir())
    log.warn(`Restarting to restore ${info.fileName}`)
    // Restart through the normal quit path so messages being sent finish first.
    setTimeout(() => {
      app.relaunch()
      app.quit()
    }, 300)
    return info
  })
  handle('db:cancelRestore', () => cancelStagedRestore(getDataDir()))
  handle('db:restoreResult', () => takeRestoreResult(getDataDir()))

  // ---- SMTP accounts ----
  const asId = (v: unknown): number => {
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1) throw new Error('Invalid account id')
    return n
  }
  const save = (fn: () => ReturnType<typeof createAccount>): SmtpSaveResult => {
    try {
      return { ok: true, account: fn() }
    } catch (err) {
      if (err instanceof ValidationError) return { ok: false, errors: err.fields }
      throw err
    }
  }
  handle('smtp:list', () => listAccounts())
  handle('smtp:details', (id: number) => getDetails(asId(id)))
  handle('smtp:create', (input: SmtpAccountInput) => save(() => createAccount(input)))
  handle('smtp:update', (id: number, input: SmtpAccountInput) => save(() => updateAccount(asId(id), input)))
  handle('smtp:delete', (id: number) => deleteAccount(asId(id)))
  handle('smtp:setEnabled', (id: number, enabled: boolean) => setEnabled(asId(id), enabled === true))
  handle('smtp:test', (id: number) => testAccount(asId(id)))
  handle('smtp:testUnsaved', async (input: SmtpAccountInput, id?: number) => {
    try {
      return await testUnsaved(input, id ? asId(id) : undefined)
    } catch (err) {
      if (err instanceof ValidationError) {
        return { ok: false, category: 'config', message: err.message, durationMs: 0, fieldErrors: err.fields }
      }
      throw err
    }
  })
  handle('smtp:sendTest', (id: number, to: string) => sendTest(asId(id), String(to ?? '')))

  registerContactsIpc(handle)
  registerTemplatesIpc(handle)
  registerCampaignsIpc(handle)
  registerQueueIpc(handle, notifyQueueChanged)
  registerReportsIpc(handle)
  registerInboxIpc(handle)

  handle('license:getStatus', () => getLicenseStatus())
  handle('license:signIn', (key: string) => signInWithKey(String(key ?? '')))
  handle('license:signOut', () => signOut())
  handle('license:verify', () => verifyLicense())
}
