import { nativeImage, type BrowserWindow } from 'electron'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'

// Test-only scenario (MSP_E2E_CAMPAIGNS=1, MSP_E2E_SMTP_PORT, MSP_E2E_MAILDIR):
// walks the real 10-step wizard, sends a test email to the local SMTP server,
// confirms the campaign and exercises pause/resume/cancel.

const log = createLogger('e2e-campaigns')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code)

async function click(win: BrowserWindow, selector: string, text?: string) {
  await js(
    win,
    `(() => { const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const el = ${text ? `els.find(e => e.textContent.includes(${JSON.stringify(text)}))` : 'els[0]'};
      if (!el) throw new Error('not found: ${selector} ${text ?? ''}'); el.click(); })()`
  )
  await wait(700)
}
async function setValue(win: BrowserWindow, selector: string, value: string) {
  await js(
    win,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true })); })()`
  )
  await wait(300)
}
const next = (win: BrowserWindow) => click(win, '.wizard-foot .btn-primary')

export async function campaignsScenario(
  win: BrowserWindow,
  dir: string,
  capture: (name: string) => Promise<void>,
  nav: (label: string) => Promise<void>
): Promise<void> {
  const report: Record<string, unknown> = {}
  const port = Number(process.env['MSP_E2E_SMTP_PORT'])
  const mailDir = process.env['MSP_E2E_MAILDIR'] ?? ''
  const consoleErrors: string[] = []
  const onConsole = (_e: unknown, level: number, message: string) => {
    if (level >= 3) consoleErrors.push(message)
  }
  win.webContents.on('console-message', onConsole as never)
  try {
    // ---- Prerequisites through the real API ----
    await js(win, `window.api.settings.set('companyAddress', '1 Example Street, London')`)
    await js(
      win,
      `window.api.smtp.create({ name: 'Local test server', provider: 'custom', senderName: 'Acme Marketing', senderEmail: 'test@localhost.test', replyTo: '',
        host: '127.0.0.1', port: ${port}, encryption: 'starttls', username: 'test@localhost.test', authMethod: 'password', password: 'testpass',
        oauthClientId: '', oauthClientSecret: '', oauthRefreshToken: '', oauthTokenUrl: '', allowSelfSigned: true, hourlyLimit: 120, dailyLimit: 1000, weight: 1 })`
    )
    const group = await js<{ value: { id: number } }>(win, `window.api.groups.create('Spring customers', '')`)
    const gid = group.value.id
    const people = [
      ['ana@localhost.test', 'Ana', 'subscribed'],
      ['bo@localhost.test', 'Bo', 'subscribed'],
      ['cy@localhost.test', 'Cy', 'subscribed'],
      ['di@localhost.test', 'Di', 'unsubscribed'],
      ['ed@localhost.test', 'Ed', 'pending']
    ]
    for (const [email, first, status] of people) {
      await js(
        win,
        `window.api.contacts.create({ email: '${email}', firstName: '${first}', lastName: 'Tester', company: 'Acme', phone: '', country: '', customFields: {},
          subscriptionStatus: '${status}', consentSource: 'Signup form', consentDate: '2026-01-01', groupIds: [${gid}] })`
      )
    }
    const logo = nativeImage.createFromBitmap(Buffer.alloc(120 * 40 * 4, 0x80), { width: 120, height: 40 }).toPNG()
    const asset = await js<{ url: string }>(win, `window.api.assets.save('logo.png', new Uint8Array(${JSON.stringify(Array.from(logo))}))`)
    await js(
      win,
      `window.api.templates.create({ name: 'Spring offer', editorType: 'html', subject: '', preheader: 'Fresh picks inside', mjml: null, projectJson: null,
        html: '<html><body style="font-family:Arial"><img src="${asset.url}" alt="Acme"><h1>Hi {{first_name|there}}</h1><p>Our spring offer for {{company|you}}.</p><p style="font-size:12px">{{company_address}} · <a href="{{unsubscribe_url}}">Unsubscribe</a></p></body></html>' })`
    )
    await wait(1500)

    // ---- Wizard through the UI ----
    await nav('Campaigns')
    await capture('camp-empty')
    await click(win, '.empty-contacts .btn-primary', 'Create your first campaign')
    await wait(800)
    await setValue(win, '.wizard-body input', 'Spring offer 2026')
    await capture('camp-step1')
    await next(win)
    await click(win, '.choice', 'Spring customers')
    await wait(600)
    await capture('camp-step2-recipients')
    report.audienceTiles = await js(win, `[...document.querySelectorAll('.audience .mini-stat')].map(t => t.innerText.replace(/\\n/g, ' '))`)
    await next(win)
    await capture('camp-step3-sender')
    await next(win)
    await setValue(win, '.wizard-body input', 'Hi {{first_name|there}}, our spring offer!!!')
    await capture('camp-step4-subject')
    report.subjectWarnings = await js(win, `[...document.querySelectorAll('.wizard-body .warn-text')].map(e => e.textContent)`)
    await setValue(win, '.wizard-body input', '{{first_name|Hi}}, our spring offer is here')
    await next(win)
    await click(win, '.pick-card', 'Spring offer')
    await capture('camp-step5-template')
    await next(win)
    await capture('camp-step6-accounts')
    await next(win)
    await capture('camp-step7-schedule')
    await next(win)
    await setValue(win, '.wizard-body input[type=email]', 'ana@localhost.test')
    await click(win, '.wizard-body .btn-primary', 'Send test email')
    await wait(2000)
    await capture('camp-step8-test')
    report.testResult = await js(win, `document.querySelector('.test-result')?.innerText`)
    await next(win)
    await wait(600)
    await capture('camp-step9-review')
    report.reviewIssues = await js(win, `[...document.querySelectorAll('.issue-list li')].map(e => e.textContent)`)
    await next(win)
    await wait(600)
    await click(win, '.permission-box input')
    await capture('camp-step10-confirm')
    report.summary = await js(win, `[...document.querySelectorAll('.summary > div')].map(d => d.innerText.replace(/\\n/g, ': '))`)
    await click(win, '.wizard-body .btn-primary', 'Confirm and start sending')
    await wait(1500)
    await capture('camp-detail')
    report.detailTiles = await js(win, `[...document.querySelectorAll('.stats-grid .mini-stat')].map(t => t.innerText.replace(/\\n/g, ' '))`)
    report.queue = await js(win, `[...document.querySelectorAll('.issues-scroll tbody tr')].map(r => r.innerText.replace(/\\t/g, ' | '))`)

    // Pause, resume, cancel via the UI
    await click(win, '.page-actions .btn', 'Pause')
    report.afterPause = await js(win, `window.api.campaigns.list().then(l => l[0].status)`)
    await click(win, '.page-actions .btn', 'Resume')
    report.afterResume = await js(win, `window.api.campaigns.list().then(l => l[0].status)`)
    await click(win, '.page-actions .btn', 'All campaigns')
    await capture('camp-list')

    // Duplicate, then cancel the original through the confirm dialog
    await click(win, '.camp-table .icon-btn[title^="Duplicate"]')
    await wait(600)
    await click(win, '.camp-table .btn', 'Cancel')
    await click(win, '.modal-footer .btn-danger')
    await wait(800)
    report.final = await js(win, `window.api.campaigns.list().then(l => l.map(c => ({ name: c.name, status: c.status, recipients: c.totalRecipients, progress: c.progress })))`)
    await capture('camp-list-final')

    // What did the test recipient actually receive?
    if (mailDir) {
      const files = readdirSync(mailDir).map((f) => join(mailDir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
      const raw = readFileSync(files[0], 'utf8').replace(/=\r\n/g, '').replace(/\r\n[ \t]+/g, ' ')
      report.received = {
        subject: /^Subject: (.*)$/m.exec(raw)?.[1],
        from: /^From: (.*)$/m.exec(raw)?.[1],
        to: /^To: (.*)$/m.exec(raw)?.[1],
        listUnsubscribe: /^List-Unsubscribe: (.*)$/m.exec(raw)?.[1]?.slice(0, 80),
        hasTextPart: /Content-Type: text\/plain/.test(raw),
        hasHtmlPart: /Content-Type: text\/html/.test(raw),
        inlineImage: /Content-ID: <[a-f0-9]{32}@mailstudiopro>/.test(raw),
        personalised: raw.includes('Hi Ana'),
        address: raw.includes('1 Example Street'),
        noLocalUrls: !raw.includes('msp-asset://')
      }
    }
  } catch (err) {
    log.error('Campaigns scenario failed', err)
    report.error = String(err)
  } finally {
    win.webContents.off('console-message', onConsole as never)
    report.consoleErrors = consoleErrors
    writeFileSync(join(dir, 'campaigns-e2e-report.json'), JSON.stringify(report, null, 2))
  }
}
