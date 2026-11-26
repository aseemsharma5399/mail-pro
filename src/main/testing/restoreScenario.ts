import { dialog, type BrowserWindow } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'

// Test-only (MSP_E2E_RESTORE=1). Run 1: creates data, backs up through the real Settings
// button, adds more data, then restores the backup through the UI; the app restarts itself.
// Run 2 (after the automatic restart, detected by a marker file): checks the restored data
// and the notice in Settings, then quits.

const log = createLogger('e2e-restore')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code)
const click = (win: BrowserWindow, text: string) =>
  js(win, `[...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(text)}))?.click(); undefined`)

export async function restoreScenario(win: BrowserWindow, dir: string, capture: (name: string) => Promise<void>, nav: (label: string) => Promise<void>): Promise<'restarting' | 'done'> {
  const marker = join(dir, 'restore-phase1.json')
  const backup = join(dir, 'e2e-backup.db')
  const contact = (email: string) =>
    js(win, `window.api.contacts.create({ email: '${email}', firstName: 'R', lastName: '', company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Form', consentDate: '', groupIds: [] })`)
  const counts = () => js<{ total: number }>(win, `window.api.contacts.list({ page: 1, pageSize: 1 }).then(p => ({ total: p.total }))`)

  if (!existsSync(marker)) {
    const report: Record<string, unknown> = {}
    try {
      for (const e of ['one@x.test', 'two@x.test', 'three@x.test']) await contact(e)
      report.beforeBackup = await counts()
      const realSave = dialog.showSaveDialog
      ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: backup })
      await nav('Settings')
      await click(win, 'Back up database')
      await wait(1500)
      ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = realSave
      report.backupExists = existsSync(backup)
      for (const e of ['four@x.test', 'five@x.test']) await contact(e)
      report.afterMoreData = await counts()

      ;(dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [backup] })
      await nav('Dashboard')
      await nav('Settings')
      await click(win, 'Restore from backup')
      await wait(1000)
      await capture('restore-confirm')
      writeFileSync(marker, JSON.stringify(report, null, 2))
      await click(win, 'Restore and restart')
      return 'restarting'
    } catch (err) {
      log.error('Restore scenario (run 1) failed', err)
      report.error = String(err)
      writeFileSync(marker, JSON.stringify(report, null, 2))
      return 'done'
    }
  }

  const report: Record<string, unknown> = { run1: JSON.parse(readFileSync(marker, 'utf8')) }
  try {
    await nav('Dashboard')
    await nav('Settings')
    await wait(800)
    report.notice = await js(win, `document.querySelector('.app-banner')?.textContent ?? null`)
    report.afterRestore = await counts()
    report.info = await js(win, `window.api.app.getInfo().then(i => ({ schemaVersion: i.schemaVersion }))`)
    await capture('restore-done')
  } catch (err) {
    log.error('Restore scenario (run 2) failed', err)
    report.error = String(err)
  }
  writeFileSync(join(dir, 'restore-e2e-report.json'), JSON.stringify(report, null, 2))
  return 'done'
}
