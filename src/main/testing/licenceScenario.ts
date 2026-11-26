import type { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'

// Test-only (MSP_E2E_LICENCE=1, with MSP_LICENSING=on, MSP_LICENCE_URL and MSP_LICENCE_PUBKEY pointing
// at scripts/mock-licence-server.mjs, and MSP_E2E_LICENCE_KEY = its test key). Walks the lock screen:
// wrong key, right key, unlocked app, Lock button, deactivation by the supplier, re-activation.

const log = createLogger('e2e-licence')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code)

export async function licenceScenario(win: BrowserWindow, dir: string, capture: (name: string) => Promise<void>): Promise<void> {
  const report: Record<string, unknown> = {}
  const url = process.env['MSP_LICENCE_URL'] ?? ''
  const key = process.env['MSP_E2E_LICENCE_KEY'] ?? ''
  const consoleErrors: string[] = []
  win.webContents.on('console-message', ((_e: unknown, level: number, m: string) => level >= 3 && consoleErrors.push(m)) as never)
  const type = async (value: string) => {
    await js(
      win,
      `(() => { const i = document.querySelector('.login-key'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`
    )
  }
  const submit = async () => {
    await js(win, `document.querySelector('.login-btn')?.click(); undefined`)
    await wait(1500)
  }
  const control = (path: string) => fetch(url + path, { method: 'POST' })
  try {
    await wait(1000)
    report.lockedAtStart = await js(win, `!!document.querySelector('.login-overlay')`)
    report.blockedIpc = await js(win, `window.api.contacts.stats().then(() => 'allowed', e => e.message)`)
    await capture('licence-locked')

    await type('MSP-WRONG-WRONG-WRONG-WRONG')
    await submit()
    report.wrongKeyError = await js(win, `document.querySelector('.login-error')?.textContent ?? null`)
    await capture('licence-wrong-key')

    await type(key)
    await submit()
    report.unlockedAfterKey = !(await js<boolean>(win, `!!document.querySelector('.login-overlay')`))
    report.ipcAfterSignIn = await js(win, `window.api.contacts.stats().then(() => 'allowed', e => e.message)`)
    report.status = await js(win, `window.api.license.getStatus().then(s => ({ locked: s.locked, label: s.label, until: s.sessionExpiresAt, pc: s.pcName }))`)
    report.sidebar = await js(win, `document.querySelector('.licence-line')?.textContent ?? null`)
    await capture('licence-signed-in')

    // "Lock" button: locked again until the key is entered.
    await js(win, `[...document.querySelectorAll('.licence-line button')][0]?.click(); undefined`)
    await wait(800)
    report.lockedAfterLockButton = await js(win, `!!document.querySelector('.login-overlay')`)
    await type(key)
    await submit()

    // Supplier deactivates the key: the next check locks the app and stops sending.
    await control('/test/deactivate')
    report.afterDeactivate = await js(win, `window.api.license.verify().then(s => ({ locked: s.locked, reason: s.lockReason, sending: s.sendingAllowed }))`)
    await wait(1200)
    report.deactivatedScreen = await js(win, `document.querySelector('.login-card h1')?.textContent ?? null`)
    await capture('licence-deactivated')
    await type(key)
    await submit()
    report.signInWhileDeactivated = await js(win, `document.querySelector('.login-error')?.textContent ?? null`)

    // Re-activated: signing in works again.
    await control('/test/activate')
    await type(key)
    await submit()
    report.unlockedAfterReactivate = !(await js<boolean>(win, `!!document.querySelector('.login-overlay')`))
    await js(win, `[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('Settings'))?.click(); undefined`)
    await wait(1200)
    await js(win, `[...document.querySelectorAll('.card h3')].find(h => h.textContent.trim() === 'Licence')?.scrollIntoView({ block: 'center' }); undefined`)
    await wait(500)
    await capture('licence-settings')
  } catch (err) {
    log.error('Licence scenario failed', err)
    report.error = String(err)
  }
  report.consoleErrors = consoleErrors
  writeFileSync(join(dir, 'licence-e2e-report.json'), JSON.stringify(report, null, 2))
}
