import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'
import { contactsScenario } from './contactsScenario'
import { templatesScenario } from './templatesScenario'
import { campaignsScenario } from './campaignsScenario'
import { engineScenario } from './engineScenario'
import { reportsScenario } from './reportsScenario'
import { restoreScenario } from './restoreScenario'
import { placementScenario } from './placementScenario'
import { licenceScenario } from './licenceScenario'

// Development/test hook only. Runs when MSP_SCREENSHOT_DIR is set:
// captures the main screens in dark and light themes, restores the
// original theme setting, then quits. Never active in normal use.

const log = createLogger('screenshots')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function capture(win: BrowserWindow, dir: string, name: string): Promise<void> {
  // Park the mouse off-screen so hover states and tooltips don't appear.
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 })
  win.webContents.invalidate() // force a fresh frame
  await wait(300)
  const image = await win.webContents.capturePage()
  const file = join(dir, `${name}.png`)
  writeFileSync(file, image.toPNG())
  log.info(`Captured ${file}`)
}

async function nav(win: BrowserWindow, label: string): Promise<void> {
  await win.webContents.executeJavaScript(
    `[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes(${JSON.stringify(label)}))?.click(); undefined`
  )
  await wait(1200)
}

async function currentTheme(win: BrowserWindow): Promise<string> {
  return win.webContents.executeJavaScript('document.documentElement.dataset.theme')
}

export function runScreenshotHook(win: BrowserWindow): void {
  const dir = process.env['MSP_SCREENSHOT_DIR']
  if (!dir) return
  mkdirSync(dir, { recursive: true })

  win.webContents.once('did-finish-load', async () => {
    try {
      win.setSize(1440, 1900)
      await wait(2000)
      const startTheme = await savedTheme(win)
      const smtpPort = process.env['MSP_E2E_SMTP_PORT']
      if (smtpPort && !process.env['MSP_E2E_CAMPAIGNS'] && !process.env['MSP_E2E_ENGINE'] && !process.env['MSP_E2E_REPORTS'] && !process.env['MSP_E2E_RESTORE'] && !process.env['MSP_E2E_PLACEMENT'] && !process.env['MSP_E2E_LICENCE']) await smtpScenario(win, dir, Number(smtpPort))
      if (process.env['MSP_E2E_LICENCE']) {
        win.setSize(1440, 1000)
        await licenceScenario(win, dir, (name) => capture(win, dir, name))
        app.quit()
        return
      }
      if (process.env['MSP_E2E_PLACEMENT']) {
        win.setSize(1440, 1000)
        await placementScenario(win, dir, (name) => capture(win, dir, name), (label) => nav(win, label))
        app.quit()
        return
      }
      if (process.env['MSP_E2E_RESTORE']) {
        win.setSize(1440, 1000)
        const r = await restoreScenario(win, dir, (name) => capture(win, dir, name), (label) => nav(win, label))
        if (r === 'done') app.quit() // otherwise the app is restarting itself to apply the restore
        return
      }
      if (process.env['MSP_E2E_REPORTS']) {
        win.setSize(1440, 1000)
        await reportsScenario(win, dir, (name) => capture(win, dir, name), (label) => nav(win, label), (t) => setTheme(win, t))
        await setTheme(win, startTheme)
        app.quit()
        return
      }
      if (process.env['MSP_E2E_ENGINE']) {
        win.setSize(1440, 1000)
        await engineScenario(win, dir, process.env['MSP_E2E_ENGINE'], (name) => capture(win, dir, name), (label) => nav(win, label))
        app.quit()
        return
      }
      if (process.env['MSP_E2E_CAMPAIGNS']) {
        win.setSize(1440, 1000)
        await campaignsScenario(
          win,
          dir,
          (name) => capture(win, dir, name),
          (label) => nav(win, label)
        )
        win.setSize(1440, 1900)
      }
      if (process.env['MSP_E2E_TEMPLATES']) {
        win.setSize(1440, 1000)
        await templatesScenario(
          win,
          dir,
          (name) => capture(win, dir, name),
          (label) => nav(win, label)
        )
        win.setSize(1440, 1900)
      }
      if (process.env['MSP_E2E_CONTACTS']) {
        win.setSize(1440, 1000)
        await contactsScenario(
          win,
          dir,
          (name) => capture(win, dir, name),
          (label) => nav(win, label)
        )
        win.setSize(1440, 1900)
      }
      for (const pass of ['first', 'second']) {
        const theme = await currentTheme(win)
        await nav(win, 'Dashboard')
        await capture(win, dir, `dashboard-${theme}`)
        await nav(win, 'Settings')
        await capture(win, dir, `settings-${theme}`)
        await nav(win, 'Contacts')
        await capture(win, dir, `placeholder-${theme}`)
        await nav(win, 'SMTP Accounts')
        await capture(win, dir, `smtp-${theme}`)
        if (pass === 'first') await setTheme(win, theme === 'dark' ? 'light' : 'dark')
      }
      await setTheme(win, startTheme)
      await nav(win, 'Dashboard')
    } catch (err) {
      log.error('Screenshot hook failed', err)
    }
    app.quit()
  })
}

async function savedTheme(win: BrowserWindow): Promise<string> {
  return win.webContents.executeJavaScript('window.api.settings.getAll().then(s => s.theme)')
}

async function setTheme(win: BrowserWindow, theme: string): Promise<void> {
  // Uses the Settings page's segmented control so the real UI path is exercised.
  await nav(win, 'Settings')
  const label = theme.charAt(0).toUpperCase() + theme.slice(1)
  await win.webContents.executeJavaScript(
    `[...document.querySelectorAll('.segmented button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})?.click(); undefined`
  )
  await wait(800)
}


async function js<T = unknown>(win: BrowserWindow, code: string): Promise<T> {
  return win.webContents.executeJavaScript(code)
}

/**
 * End-to-end SMTP scenario against a local SMTP server (scripts/local-smtp-server.mjs):
 * creates accounts through the real IPC API, tests them, sends a test email,
 * and captures the list, form, details drawer and validation states.
 */
async function smtpScenario(win: BrowserWindow, dir: string, port: number): Promise<void> {
  const report: Record<string, unknown> = {}
  const base = {
    provider: 'custom', senderName: 'Acme Marketing', replyTo: '', host: '127.0.0.1', port, encryption: 'starttls',
    username: 'test@localhost.test', authMethod: 'password', oauthClientId: '', oauthClientSecret: '',
    oauthRefreshToken: '', oauthTokenUrl: '', allowSelfSigned: true, hourlyLimit: 20, dailyLimit: 100, weight: 2
  }
  const good = { ...base, name: 'Local test server', senderEmail: 'test@localhost.test', password: 'testpass' }
  const bad = { ...base, name: 'Wrong password', senderEmail: 'other@localhost.test', password: 'nope', weight: 1, hourlyLimit: null, dailyLimit: null }
  const invalid = { ...base, name: '', senderEmail: 'not-an-email', password: '' }

  report.invalidSave = await js(win, `window.api.smtp.create(${JSON.stringify(invalid)})`)
  report.unsavedTest = await js(win, `window.api.smtp.testUnsaved(${JSON.stringify(good)})`)
  const g = await js<{ ok: boolean; account: { id: number } }>(win, `window.api.smtp.create(${JSON.stringify(good)})`)
  const b = await js<{ ok: boolean; account: { id: number } }>(win, `window.api.smtp.create(${JSON.stringify(bad)})`)
  report.created = [g.ok, b.ok]
  report.testGood = await js(win, `window.api.smtp.test(${g.account.id})`)
  report.testBad = await js(win, `window.api.smtp.test(${b.account.id})`)
  report.sendTest = await js(win, `window.api.smtp.sendTest(${g.account.id}, 'me@localhost.test')`)
  report.disable = await js(win, `window.api.smtp.setEnabled(${b.account.id}, false).then(a => a.status)`)
  report.sendWhileDisabled = await js(win, `window.api.smtp.sendTest(${b.account.id}, 'me@localhost.test').then(() => 'sent', e => e.message)`)
  report.list = await js(win, `window.api.smtp.list().then(l => l.map(a => ({ name: a.name, status: a.status, lastTestOk: a.lastTestOk, usage: a.usage, hasSecret: a.hasSecret, keys: Object.keys(a) })))`)
  report.leakCheck = await js(win, `window.api.smtp.list().then(l => JSON.stringify(l).includes('testpass'))`)
  writeFileSync(join(dir, 'smtp-e2e-report.json'), JSON.stringify(report, null, 2))

  await nav(win, 'SMTP Accounts')
  await capture(win, dir, 'smtp-list')
  // Details drawer for the working account
  await js(win, `document.querySelector('.account-main')?.click(); undefined`)
  await wait(1000)
  await capture(win, dir, 'smtp-details')
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); undefined`)
  await wait(500)
  // Add form with Gmail preset and its guidance, then trigger validation
  await js(win, `[...document.querySelectorAll('.page-actions .btn-primary')].find(b => b.textContent.includes('Add account'))?.click(); undefined`)
  await wait(800)
  await capture(win, dir, 'smtp-form-gmail')
  await js(win, `[...document.querySelectorAll('.modal-footer .btn-primary')][0]?.click(); undefined`)
  await wait(600)
  await capture(win, dir, 'smtp-form-validation')
  await js(win, `[...document.querySelectorAll('.provider-tile')].find(b => b.textContent.includes('Outlook'))?.click(); undefined`)
  await wait(500)
  await capture(win, dir, 'smtp-form-outlook')
  await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); undefined`)
  await wait(500)
  await nav(win, 'Dashboard')
}
