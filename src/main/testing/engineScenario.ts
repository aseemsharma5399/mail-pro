import type { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'

// Test-only. Phase A (MSP_E2E_ENGINE=start): creates two accounts, 150 contacts and a
// round-robin campaign, launches it, watches the Sending Queue page while it sends.
// Combine with MSP_E2E_CRASH_AFTER to kill the app mid-campaign.
// Phase B (MSP_E2E_ENGINE=resume): reopens the same profile and waits for completion.

const log = createLogger('e2e-engine')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code)

export async function engineScenario(
  win: BrowserWindow,
  dir: string,
  phase: string,
  capture: (name: string) => Promise<void>,
  nav: (label: string) => Promise<void>
): Promise<void> {
  const report: Record<string, unknown> = { phase }
  const port = Number(process.env['MSP_E2E_SMTP_PORT'])
  const consoleErrors: string[] = []
  win.webContents.on('console-message', ((_e: unknown, level: number, m: string) => level >= 3 && consoleErrors.push(m)) as never)
  try {
    if (phase === 'start') {
      // Verify the secure-storage key reaches disk (see the warm-up in index.ts).
      const { readFileSync, existsSync } = await import('node:fs')
      const { app } = await import('electron')
      const localState = join(app.getPath('userData'), 'Local State')
      const t0 = Date.now()
      while (Date.now() - t0 < 20_000) {
        if (existsSync(localState) && readFileSync(localState, 'utf8').includes('encrypted_key')) break
        await wait(250)
      }
      report.keyPersistedAfterMs = existsSync(localState) && readFileSync(localState, 'utf8').includes('encrypted_key') ? Date.now() - t0 : null
      const acc = (user: string, pass: string) =>
        js<{ account: { id: number } }>(
          win,
          `window.api.smtp.create({ name: '${user}', provider: 'custom', senderName: 'Acme', senderEmail: '${user}', replyTo: '', host: '127.0.0.1', port: ${port},
            encryption: 'starttls', username: '${user}', authMethod: 'password', password: '${pass}', oauthClientId: '', oauthClientSecret: '', oauthRefreshToken: '',
            oauthTokenUrl: '', allowSelfSigned: true, hourlyLimit: null, dailyLimit: null, weight: 1 })`
        )
      const a = await acc('test@localhost.test', 'testpass')
      const b = await acc('second@localhost.test', 'pass2')
      const g = await js<{ value: { id: number } }>(win, `window.api.groups.create('Engine test', '')`)
      await js(
        win,
        `(async () => { for (let i = 0; i < 150; i++) await window.api.contacts.create({ email: 'person' + i + '@localhost.test', firstName: 'P' + i, lastName: '',
          company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Form', consentDate: '', groupIds: [${g.value.id}] }) })()`
      )
      const t = await js<{ id: number }>(
        win,
        `window.api.templates.create({ name: 'Engine', editorType: 'html', subject: '', preheader: '', mjml: null, projectJson: null, html: '<p>Hello {{first_name}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a>' })`
      )
      const c = await js<{ id: number }>(win, `window.api.campaigns.create('Engine run')`)
      await js(
        win,
        `window.api.campaigns.update(${c.id}, { groupId: ${g.value.id}, templateId: ${t.id}, subject: 'Hi {{first_name}}', senderName: 'Acme', strategy: 'round_robin',
          config: { accountIds: [${a.account.id}, ${b.account.id}], senderMode: 'account' }, ratePerHour: 36000 })`
      )
      await js(win, `window.api.campaigns.launch(${c.id})`)
      await nav('Sending Queue')
      // Responsiveness probe while the engine sends.
      const probe = await js<{ max: number; avg: number; n: number }>(
        win,
        `(async () => { const t = []; for (let i = 0; i < 25; i++) { const s = performance.now(); await window.api.queue.counts(); t.push(performance.now() - s); await new Promise(r => setTimeout(r, 80)) }
          return { max: Math.round(Math.max(...t)), avg: Math.round(t.reduce((a, b) => a + b, 0) / t.length), n: t.length } })()`
      )
      report.ipcLatencyWhileSending = probe
      await capture('engine-sending')
      report.countsMidway = await js(win, `window.api.queue.counts()`)
      writeFileSync(join(dir, `engine-${phase}-report.json`), JSON.stringify(report, null, 2))
      // If MSP_E2E_CRASH_AFTER is set the process dies around here; otherwise wait for completion.
      for (let i = 0; i < 120; i++) {
        await wait(500)
        const s = await js<string>(win, `window.api.campaigns.list().then(l => l[0].status)`)
        if (s === 'completed' || s === 'failed') break
      }
    } else {
      // Resume: the engine recovered at startup; wait for the campaign to finish.
      report.engineAtStart = await js(win, `window.api.engine.status()`)
      for (let i = 0; i < 120; i++) {
        const s = await js<string>(win, `window.api.campaigns.list().then(l => l[0].status)`)
        if (s === 'completed' || s === 'failed') break
        await wait(500)
      }
      await nav('Sending Queue')
      await wait(800)
      await capture('engine-after-restart')
      await js(win, `[...document.querySelectorAll('.tabs button')].find(b => b.textContent.includes('Needs review'))?.click()`)
      await wait(800)
      await capture('engine-needs-review')
      await nav('Campaigns')
      await capture('engine-campaigns')
      await nav('Dashboard')
      await wait(1000)
      await capture('engine-dashboard')
    }
    report.final = await js(win, `Promise.all([window.api.campaigns.list(), window.api.queue.counts()]).then(([l, c]) => ({ status: l[0].status, progress: l[0].progress, counts: c }))`)
    report.byAccount = await js(win, `window.api.smtp.list().then(l => l.map(a => ({ name: a.name, status: a.status })))`)
  } catch (err) {
    log.error('Engine scenario failed', err)
    report.error = String(err)
  }
  report.consoleErrors = consoleErrors
  writeFileSync(join(dir, `engine-${phase}-report.json`), JSON.stringify(report, null, 2))
}
