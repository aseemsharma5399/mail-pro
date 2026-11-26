import { dialog, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'

// Test-only (MSP_E2E_REPORTS=1 with MSP_E2E_SMTP_PORT). Needs the local SMTP server started with
//   MSP_SMTP_USERS="second@localhost.test:pass2" MSP_SMTP_REJECT="gone1@localhost.test,gone2@localhost.test"
// Sends two real campaigns, records unsubscribes, then captures Reports, a campaign report,
// the CSV export, Usage Analytics and the telemetry preview in both themes.

const log = createLogger('e2e-reports')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code)

export async function reportsScenario(
  win: BrowserWindow,
  dir: string,
  capture: (name: string) => Promise<void>,
  nav: (label: string) => Promise<void>,
  setTheme: (t: string) => Promise<void>
): Promise<void> {
  const report: Record<string, unknown> = {}
  const port = Number(process.env['MSP_E2E_SMTP_PORT'])
  const consoleErrors: string[] = []
  win.webContents.on('console-message', ((_e: unknown, level: number, m: string) => level >= 3 && consoleErrors.push(m)) as never)
  const realSave = dialog.showSaveDialog
  const csvPath = join(dir, 'reports-export.csv')
  try {
    const acc = (name: string, user: string, pass: string, weight: number) =>
      js<{ account: { id: number } }>(
        win,
        `window.api.smtp.create({ name: '${name}', provider: 'custom', senderName: 'Acme', senderEmail: '${user}', replyTo: '', host: '127.0.0.1', port: ${port},
          encryption: 'starttls', username: '${user}', authMethod: 'password', password: '${pass}', oauthClientId: '', oauthClientSecret: '', oauthRefreshToken: '',
          oauthTokenUrl: '', allowSelfSigned: true, hourlyLimit: null, dailyLimit: null, weight: ${weight} })`
      )
    const a = await acc('Newsletter (primary)', 'test@localhost.test', 'testpass', 3)
    const b = await acc('Newsletter (backup)', 'second@localhost.test', 'pass2', 1)
    const group = async (name: string, emails: string[]) => {
      const g = await js<{ value: { id: number } }>(win, `window.api.groups.create(${JSON.stringify(name)}, '')`)
      await js(
        win,
        `(async () => { for (const e of ${JSON.stringify(emails)}) await window.api.contacts.create({ email: e, firstName: e.split('@')[0].replace(/\\d+/, ''), lastName: '',
          company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Website form', consentDate: '', groupIds: [${g.value.id}] }) })()`
      )
      return g.value.id
    }
    const people = Array.from({ length: 80 }, (_, i) => `reader${i}@localhost.test`)
    const g1 = await group('Newsletter readers', [...people, 'gone1@localhost.test', 'gone2@localhost.test'])
    const g2 = await group('VIP customers', Array.from({ length: 24 }, (_, i) => `vip${i}@localhost.test`))
    const tpl = (name: string) =>
      js<{ id: number }>(
        win,
        `window.api.templates.create({ name: ${JSON.stringify(name)}, editorType: 'html', subject: '', preheader: '', mjml: null, projectJson: null, html: '<p>Hello {{first_name}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a>' })`
      )
    const t1 = await tpl('Monthly newsletter')
    const t2 = await tpl('VIP early access')
    const run = async (name: string, groupId: number, templateId: number, strategy: string, accountIds: number[]) => {
      const c = await js<{ id: number }>(win, `window.api.campaigns.create(${JSON.stringify(name)})`)
      await js(
        win,
        `window.api.campaigns.update(${c.id}, { groupId: ${groupId}, templateId: ${templateId}, subject: 'Hi {{first_name}}', senderName: 'Acme', strategy: '${strategy}',
          config: { accountIds: ${JSON.stringify(accountIds)}, senderMode: 'account' }, ratePerHour: 18000 })`
      )
      await js(win, `window.api.campaigns.launch(${c.id})`)
      for (let i = 0; i < 240; i++) {
        await wait(500)
        const s = await js<string>(win, `window.api.campaigns.get(${c.id}).then(c => c.status)`)
        if (s === 'completed' || s === 'failed') break
      }
      return c.id
    }
    const c1 = await run('November newsletter', g1, t1.id, 'weighted', [a.account.id, b.account.id])
    const c2 = await run('VIP early access', g2, t2.id, 'single', [a.account.id])
    // Three readers unsubscribe after the newsletter (e.g. replied to the mailto link).
    report.unsubscribe = await js(win, `window.api.suppression.add(['reader3@localhost.test','reader9@localhost.test','reader40@localhost.test'], 'unsubscribed', 'Reply to November newsletter')`)

    for (const p of ['Contacts', 'Campaigns', 'Sending Queue', 'Dashboard', 'Templates Library']) await nav(p)

    report.overview = await js(win, `window.api.reports.overview().then(o => o.totals)`)
    report.campaign1 = await js(win, `window.api.reports.campaign(${c1}).then(r => ({ ...r, timeline: r.timeline.length }))`)
    report.campaign2 = await js(win, `window.api.reports.campaign(${c2}).then(r => ({ recipients: r.recipients, accepted: r.accepted, accounts: r.accounts }))`)

    await nav('Reports')
    await capture('reports-list')
    await js(win, `document.querySelector('.report-table tbody tr:last-child')?.click(); undefined`)
    await wait(1200)
    await capture('reports-detail')
    ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: csvPath })
    await js(win, `[...document.querySelectorAll('.page-actions .btn')].find(b => b.textContent.includes('Export recipients'))?.click(); undefined`)
    await wait(1500)
    const csv = readFileSync(csvPath, 'utf8')
    report.csv = { lines: csv.trim().split(/\r?\n/).length, header: csv.split(/\r?\n/)[0], bounced: csv.split(/\r?\n/).filter((l) => l.includes('gone')) }
    await capture('reports-exported')

    await nav('Usage Analytics')
    await wait(800)
    await capture('usage-dark')
    report.usage = await js(win, `window.api.usage.get(30).then(u => ({ app: u.app, campaigns: u.campaigns, emails: u.emails, templates: u.templates, accounts: u.accounts, errors: u.errors }))`)

    await nav('Settings')
    await js(win, `[...document.querySelectorAll('.btn')].find(b => b.textContent.includes('See what would be sent'))?.click(); undefined`)
    await wait(800)
    await capture('telemetry-preview')
    const payload = await js<unknown>(win, `window.api.telemetry.preview()`)
    const pj = JSON.stringify(payload)
    report.telemetry = { status: await js(win, `window.api.telemetry.status()`), payload, containsAt: pj.includes('@'), containsNames: /Newsletter|reader|VIP|Acme/.test(pj) }
    await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); undefined`)
    await wait(400)

    await setTheme('light')
    await nav('Reports')
    await js(win, `document.querySelector('.report-table tbody tr:last-child')?.click(); undefined`)
    await wait(1200)
    await capture('reports-detail-light')
    await nav('Usage Analytics')
    await wait(800)
    await capture('usage-light')
    await setTheme('dark')
  } catch (err) {
    log.error('Reports scenario failed', err)
    report.error = String(err)
  } finally {
    ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = realSave
  }
  report.consoleErrors = consoleErrors
  writeFileSync(join(dir, 'reports-e2e-report.json'), JSON.stringify(report, null, 2))
}
