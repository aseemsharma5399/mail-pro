import type { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'

// Test-only (MSP_E2E_PLACEMENT=1 with MSP_E2E_SMTP_PORT, MSP_E2E_IMAP_PORT and
// MSP_E2E_PLACEMENT_FAST=1). Needs scripts/local-smtp-server.mjs started with
//   MSP_SMTP_USERS="second@localhost.test:pass2" MSP_LAB_IMAP_PORT=<imap>
//   MSP_LAB_JUNK_FROM="second@localhost.test"
// so test copies from the second account land in Junk. Adds three test mailboxes, sends a
// round-robin campaign over both accounts, waits for the inbox checks and captures the screens.

const log = createLogger('e2e-placement')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code)
const click = (win: BrowserWindow, text: string, scope = 'button') =>
  js(win, `[...document.querySelectorAll(${JSON.stringify(scope)})].find(b => b.textContent.includes(${JSON.stringify(text)}))?.click(); undefined`)

export async function placementScenario(win: BrowserWindow, dir: string, capture: (name: string) => Promise<void>, nav: (label: string) => Promise<void>): Promise<void> {
  const report: Record<string, unknown> = {}
  const smtpPort = Number(process.env['MSP_E2E_SMTP_PORT'])
  const imapPort = Number(process.env['MSP_E2E_IMAP_PORT'])
  const consoleErrors: string[] = []
  win.webContents.on('console-message', ((_e: unknown, level: number, m: string) => level >= 3 && consoleErrors.push(m)) as never)
  try {
    const acc = (name: string, user: string, pass: string) =>
      js<{ account: { id: number } }>(
        win,
        `window.api.smtp.create({ name: '${name}', provider: 'custom', senderName: 'Acme', senderEmail: '${user}', replyTo: '', host: '127.0.0.1', port: ${smtpPort},
          encryption: 'starttls', username: '${user}', authMethod: 'password', password: '${pass}', oauthClientId: '', oauthClientSecret: '', oauthRefreshToken: '',
          oauthTokenUrl: '', allowSelfSigned: true, hourlyLimit: 2000, dailyLimit: 10000, weight: 1 })`
      )
    const a = await acc('Main domain (good reputation)', 'test@localhost.test', 'testpass')
    const b = await acc('New SMTP server', 'second@localhost.test', 'pass2')

    // Seed mailboxes through the real API, then open the drawer for screenshots.
    const seed = (name: string, email: string, provider: string) =>
      js(
        win,
        `window.api.seeds.create({ name: ${JSON.stringify(name)}, provider: '${provider}', email: '${email}', imapHost: '127.0.0.1', imapPort: ${imapPort}, imapSecurity: 'none',
          username: '${email}', password: 'seedpass', allowSelfSigned: false, enabled: true })`
      )
    report.seeds = [await seed('Gmail test', 'one@seed.test', 'gmail'), await seed('Yahoo test', 'two@seed.test', 'yahoo'), await seed('Outlook test', 'three@seed.test', 'outlook')]
    report.seedTest = await js(win, `window.api.seeds.list().then(l => window.api.seeds.test({ ...l[0], password: '' }, l[0].id))`)
    report.seedTestWrong = await js(win, `window.api.seeds.list().then(l => window.api.seeds.test({ ...l[0], password: 'wrong' }, l[0].id))`)

    // MSP_E2E_PLACEMENT_REPEAT: a longer campaign with a repeat test every 100 emails per account.
    const repeat = !!process.env['MSP_E2E_PLACEMENT_REPEAT']
    const people = repeat ? 600 : 30
    await js(win, `window.api.settings.set('inboxRetestEvery', ${repeat ? 100 : 0})`)
    const g = await js<{ value: { id: number } }>(win, `window.api.groups.create('Customers', '')`)
    await js(
      win,
      `(async () => { for (let i = 0; i < ${people}; i++) await window.api.contacts.create({ email: 'customer' + i + '@localhost.test', firstName: 'C' + i, lastName: '',
        company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Form', consentDate: '', groupIds: [${g.value.id}] }) })()`
    )
    const t = await js<{ id: number }>(
      win,
      `window.api.templates.create({ name: 'December offer', editorType: 'html', subject: '', preheader: '', mjml: null, projectJson: null, html: '<p>Hello {{first_name}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a>' })`
    )
    const make = async (name: string) => {
      const c = await js<{ id: number }>(win, `window.api.campaigns.create(${JSON.stringify(name)})`)
      await js(
        win,
        `window.api.campaigns.update(${c.id}, { groupId: ${g.value.id}, templateId: ${t.id}, subject: 'Hi {{first_name}}, your December offer', senderName: 'Acme', strategy: 'round_robin',
          config: { accountIds: [${a.account.id}, ${b.account.id}], senderMode: 'account' }, ratePerHour: 36000, wizardStep: 10 })`
      )
      return c.id
    }
    const c1 = await make('December offer')

    // Wizard confirm step with the inbox test switch.
    await nav('Campaigns')
    await click(win, 'Continue')
    for (let i = 0; i < 40 && !(await js<boolean>(win, `!!document.querySelector('.inbox-test-box')`)); i++) await wait(250)
    await wait(400)
    await capture('placement-wizard-confirm')
    report.wizardInboxText = await js(win, `document.querySelector('.inbox-test-box')?.textContent ?? null`)
    await nav('Dashboard')

    await nav('Dashboard')
    await js(win, `window.api.campaigns.launch(${c1})`)
    const t0 = Date.now()
    for (let i = 0; i < 240; i++) {
      await wait(1000)
      const p = await js<{ counts: { pending: number; measured: number } }>(win, `window.api.placement.campaign(${c1})`)
      const st = await js<string>(win, `window.api.campaigns.get(${c1}).then(c => c.status)`)
      if (p.counts.pending === 0 && p.counts.measured > 0 && st === 'completed') break
    }
    report.rounds = await js(win, `window.api.placement.campaign(${c1}).then(p => p.rounds.map(r => ({ round: r.round, accounts: r.accounts.map(a => a.name + ' after ' + a.afterSent + ': ' + a.counts.inbox + '/' + a.counts.measured) })))`)
    report.secondsToResults = Math.round((Date.now() - t0) / 1000)
    report.placement = await js(win, `window.api.placement.campaign(${c1}).then(p => ({ counts: p.counts, byAccount: p.byAccount.map(a => ({ name: a.name, rate: a.counts.inboxRate, inbox: a.counts.inbox, spam: a.counts.spam })), checks: p.checks.map(c => c.seedEmail + ' via ' + c.accountName + ': ' + c.status + (c.folder ? ' (' + c.folder + ')' : '')) }))`)
    report.campaignStatus = await js(win, `window.api.campaigns.get(${c1}).then(c => ({ status: c.status, accepted: c.progress.accepted }))`)
    report.overview = await js(win, `window.api.reports.overview().then(o => ({ placement: o.placement, rows: o.campaigns.map(c => ({ name: c.name, rate: c.placement && c.placement.inboxRate })) }))`)
    report.dashboard = await js(win, `window.api.dashboard.getSummary().then(d => d.placement)`)
    report.usage = await js(win, `window.api.usage.get(30).then(u => u.placement)`)

    // The Dashboard stayed open while the results came in: it must show them without a reload.
    await wait(2500)
    report.dashboardScreenText = await js(win, `document.querySelector('.inbox-hero-value')?.textContent ?? null`)
    await capture('placement-dashboard')
    await nav('Reports')
    await wait(800)
    await capture('placement-reports')
    await js(win, `document.querySelector('.report-table tbody tr')?.click(); undefined`)
    await wait(1500)
    await capture('placement-campaign')
    if (repeat) {
      await js(win, `[...document.querySelectorAll('.card h3')].find(h => h.textContent.includes('over this campaign'))?.scrollIntoView({ block: 'start' }); undefined`)
      await wait(600)
      await capture('placement-rounds')
    }
    if (repeat) {
      // Alert raised for the account that kept landing in spam: shown on the Dashboard, decided there.
      report.alerts = await js(win, `window.api.placement.alerts()`)
      await nav('Dashboard')
      for (let i = 0; i < 20 && !(await js<boolean>(win, `!!document.querySelector('.account-alert')`)); i++) await wait(250)
      report.dashboardCheck = await js(win, `({ page: document.querySelector('.topbar-title')?.textContent, alertShown: !!document.querySelector('.account-alert'), text: document.querySelector('.account-alert')?.textContent })`)
      await js(win, `document.querySelector('.content')?.scrollTo(0, 0); window.scrollTo(0, 0); undefined`)
      await wait(400)
      await capture('alert-dashboard')
      await click(win, 'Disable account everywhere')
      await wait(1500)
      report.afterDisable = await js(win, `Promise.all([window.api.placement.alerts(), window.api.smtp.list()]).then(([al, l]) => ({ open: al.length, accounts: l.map(a => a.name + ': ' + a.status) }))`)
      await nav('Reports')
      await js(win, `document.querySelector('.report-table tbody tr')?.click(); undefined`)
      await wait(1500)
      await capture('alert-history')
    }
    await nav('Usage Analytics')
    await wait(1000)
    await capture('placement-usage')
    await click(win, 'Test mailboxes')
    await wait(800)
    await capture('placement-seeds')
    await click(win, 'Add test mailbox')
    await wait(600)
    await capture('placement-seed-form')
  } catch (err) {
    log.error('Placement scenario failed', err)
    report.error = String(err)
  }
  report.consoleErrors = consoleErrors
  writeFileSync(join(dir, 'placement-e2e-report.json'), JSON.stringify(report, null, 2))
}
