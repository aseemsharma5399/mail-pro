import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-reports-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import Papa from 'papaparse'
import { emptyAccountInput } from '@shared/smtp'
import { getDb, openDatabase } from '../src/main/db/database'
import { setSecretCodec } from '../src/main/smtp/secrets'
import { createAccount } from '../src/main/smtp/accounts'
import { createContact, createGroup, getContact, updateContact } from '../src/main/contacts/repository'
import { createTemplate } from '../src/main/templates/repository'
import { setAssetDir } from '../src/main/templates/assets'
import { setSetting } from '../src/main/services/settings'
import { recordEvent } from '../src/main/services/analytics'
import { createDraft, launch, updateDraft } from '../src/main/campaigns/service'
import { SendingEngine } from '../src/main/sending/engine'
import { campaignReport, exportCampaignCsv, exportSummaryCsv, reportsOverview } from '../src/main/reports/service'
import { clearUsageEvents, usageAnalytics } from '../src/main/reports/usage'
import { bucket, buildPayload, sendReport, telemetryEndpoint, telemetryStatus } from '../src/main/telemetry'
import { startTestSmtp, TEST_PASS, TEST_USER, type TestSmtp } from './helpers/smtpServer'

setSecretCodec({ encrypt: (p) => 'e:' + Buffer.from(p).toString('base64'), decrypt: (s) => Buffer.from(s.slice(2), 'base64').toString() })

let smtp: TestSmtp
const greyOnce = new Set<string>()
beforeAll(async () => {
  smtp = await startTestSmtp({
    users: { 'b@example.test': 'pw-b' },
    rejectRecipient: 'nobody@x.test',
    onRcpt: (addr) => {
      if (addr === 'grey@x.test' && !greyOnce.has(addr)) {
        greyOnce.add(addr)
        return Object.assign(new Error('4.7.1 Greylisted, please try again'), { responseCode: 451 })
      }
      return null
    },
    dropAfterData: (to) => to.includes('drop@x.test')
  })
})
afterAll(() => smtp.close())

let engine: SendingEngine
beforeEach(() => {
  openDatabase(':memory:')
  setAssetDir(join(tmp, 'assets'))
  smtp.messages.length = 0
  greyOnce.clear()
  delete process.env['MSP_TELEMETRY_ENDPOINT']
  engine = new SendingEngine({ tickMs: 20, retryDelaysMs: [30], maxAttempts: 3, cooldownMs: 60_000 })
})
afterEach(() => engine.stop())

const RECIPIENTS = ['ann@x.test', 'bob@x.test', 'cy@x.test', 'grey@x.test', 'nobody@x.test', 'drop@x.test']

/** Sends a real campaign through two local accounts: 4 accepted (one after a greylist retry), 1 hard bounce, 1 needs review. */
async function sentCampaign() {
  const a = createAccount({ ...emptyAccountInput('custom'), name: 'Primary', senderName: 'Acme', senderEmail: TEST_USER, host: '127.0.0.1', port: smtp.port, username: TEST_USER, password: TEST_PASS, allowSelfSigned: true })
  const b = createAccount({ ...emptyAccountInput('custom'), name: 'Backup', senderName: 'Acme', senderEmail: 'b@example.test', host: '127.0.0.1', port: smtp.port, username: 'b@example.test', password: 'pw-b', allowSelfSigned: true })
  const g = createGroup('Customers')
  for (const e of RECIPIENTS) {
    createContact({ email: e, firstName: e.split('@')[0], lastName: 'Doe', company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Form', consentDate: '', groupIds: [g.id] })
  }
  const t = createTemplate({ name: 'Secret Winter Sale', editorType: 'html', subject: '', preheader: '', mjml: null, projectJson: null, html: '<p>Hi {{first_name}}</p><a href="{{unsubscribe_url}}">u</a>' })
  const draft = updateDraft(createDraft('Winter newsletter').id, { groupId: g.id, templateId: t.id, subject: 'Private subject line', senderName: 'Acme', strategy: 'round_robin', config: { accountIds: [a.id, b.id], senderMode: 'account' }, ratePerHour: null })
  const c = launch(draft.id)
  // drain() returns while the greylisted message waits for its retry, so keep going until the queue is empty.
  for (let i = 0; i < 50; i++) {
    await engine.drain()
    const left = getDb().prepare(`SELECT COUNT(*) AS n FROM send_queue WHERE status IN ('pending','retryable','processing')`).get() as { n: number }
    const running = getDb().prepare(`SELECT status FROM campaigns WHERE id = ?`).get(c.id) as { status: string }
    if (left.n === 0 && running.status !== 'running') break
    await new Promise((r) => setTimeout(r, 40))
  }
  return { c, a, b }
}

describe('campaign reports', () => {
  it('counts accepted, failed, bounces, needs-review and per-account sending from real sends', async () => {
    const { c } = await sentCampaign()
    // Unsubscribe one recipient after launch (e.g. they replied to the mailto link).
    const ann = getDb().prepare(`SELECT id FROM contacts WHERE email = 'ann@x.test'`).get() as { id: number }
    const cur = getContact(ann.id)
    updateContact(ann.id, { ...cur, firstName: cur.firstName ?? '', lastName: cur.lastName ?? '', company: '', phone: '', country: '', consentSource: cur.consentSource ?? '', consentDate: cur.consentDate ?? '', subscriptionStatus: 'unsubscribed' })

    const r = campaignReport(c.id)
    expect(r).toMatchObject({ recipients: 6, accepted: 4, failed: 1, bounced: 1, needsReview: 1, remaining: 0, cancelled: 0, unsubscribedSince: 1, status: 'completed' })
    expect(r.accounts.reduce((n, a) => n + a.accepted, 0)).toBe(4)
    expect(r.accounts.map((a) => a.name).sort()).toEqual(['Backup', 'Primary'])
    const codes = Object.fromEntries(r.errors.map((e) => [e.code, e.count]))
    expect(codes).toMatchObject({ hard_bounce: 1, ambiguous: 1, rate_limit: 1 })
    expect(r.errors.find((e) => e.code === 'hard_bounce')!.example).toMatch(/user unknown/)
    expect(r.timelineUnit).toBe('10s')
    expect(r.timeline.reduce((n, p) => n + p.accepted, 0)).toBe(4)
    expect(r.durationMs).not.toBeNull()
    expect(r.totalAttempts).toBe(7) // 6 recipients + 1 greylist retry

    const o = reportsOverview()
    expect(o.campaigns).toHaveLength(1)
    expect(o.totals).toMatchObject({ campaigns: 1, recipients: 6, accepted: 4, failed: 1, needsReview: 1, bounced: 1, unsubscribedSince: 1 })
  })

  it('leaves drafts out of reports', () => {
    createDraft('Not launched')
    expect(reportsOverview().campaigns).toHaveLength(0)
  })

  it('exports a per-recipient CSV and a summary CSV that Excel can open', async () => {
    const { c } = await sentCampaign()
    const file = join(tmp, `recipients-${Date.now()}.csv`)
    expect(await exportCampaignCsv(c.id, file)).toBe(6)
    const text = readFileSync(file, 'utf8')
    expect(text.charCodeAt(0)).toBe(0xfeff)
    const rows = Papa.parse<string[]>(text.slice(1).trim()).data
    expect(rows[0][0]).toBe('Email')
    const by = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]))
    expect(by['ann@x.test'][3]).toBe('SMTP accepted')
    expect(by['nobody@x.test'][3]).toBe('Permanently failed')
    expect(by['nobody@x.test'][5]).toBe('Yes')
    expect(by['drop@x.test'][3]).toMatch(/needs review/)
    expect(by['grey@x.test'][7]).toBe('2')

    const sum = join(tmp, `summary-${Date.now()}.csv`)
    expect(await exportSummaryCsv(sum)).toBe(1)
    const srows = Papa.parse<string[]>(readFileSync(sum, 'utf8').slice(1).trim()).data
    expect(srows[1].slice(0, 2)).toEqual(['Winter newsletter', 'completed'])
    expect(srows[1].slice(6, 11)).toEqual(['6', '4', '1', '1', '1'])
  })
})

describe('usage analytics', () => {
  it('combines usage events with sending history for the selected range', async () => {
    recordEvent('app_launch', { version: '1', startupMs: 800 })
    recordEvent('app_launch', { version: '1', startupMs: 1200 })
    recordEvent('page_view', { page: 'reports' })
    recordEvent('page_view', { page: 'reports' })
    recordEvent('page_view', { page: 'contacts' })
    recordEvent('error', { channel: 'smtp:test' })
    await sentCampaign()
    const u = usageAnalytics(7)
    expect(u.rangeDays).toBe(7)
    expect(u.daily).toHaveLength(7)
    expect(u.monthly).toHaveLength(12)
    expect(u.app).toMatchObject({ launches: 2, avgStartupMs: 1000, appErrors: 1 })
    expect(u.app.pageViews[0]).toEqual({ page: 'reports', views: 2 })
    expect(u.daily[6]).toMatchObject({ launches: 2, accepted: 4 })
    expect(u.campaigns).toMatchObject({ created: 1, launched: 1, completed: 1, recipients: 6 })
    expect(u.emails).toMatchObject({ accepted: 4, failedAttempts: 3, bounced: 1 })
    expect(u.templates).toEqual([{ name: 'Secret Winter Sale', campaigns: 1, recipients: 6 }])
    expect(u.errors.app).toEqual([{ channel: 'smtp:test', count: 1 }])
    expect(u.monthly[11].campaigns).toBe(1)
    expect(usageAnalytics(12345).rangeDays).toBe(30)
  })

  it('records nothing while local analytics is off, but sending figures stay complete', async () => {
    setSetting('localAnalyticsEnabled', false)
    recordEvent('app_launch', { startupMs: 5 })
    await sentCampaign()
    const u = usageAnalytics(30)
    expect(u.localAnalyticsEnabled).toBe(false)
    expect(u.app.launches).toBe(0)
    expect(u.emails.accepted).toBe(4)
  })

  it('clearing usage data keeps sending history and reports', async () => {
    recordEvent('app_launch', { startupMs: 5 })
    const { c } = await sentCampaign()
    expect(clearUsageEvents()).toBeGreaterThan(0)
    expect(usageAnalytics(30).app.launches).toBe(0)
    expect(campaignReport(c.id).accepted).toBe(4)
  })
})

describe('anonymous telemetry', () => {
  let server: Server
  let received: unknown[] = []
  let url = ''
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        received.push(JSON.parse(body))
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/collect`
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))
  beforeEach(() => {
    received = []
  })

  it('contains no addresses, names, subjects or content', async () => {
    recordEvent('page_view', { page: 'campaigns' })
    await sentCampaign()
    const p = buildPayload('1.2.3')
    const json = JSON.stringify(p)
    for (const secret of ['@', 'x.test', 'example.test', 'Winter', 'Private subject', 'Customers', 'Primary', 'Doe', TEST_PASS, 'pw-b']) {
      expect(json).not.toContain(secret)
    }
    expect(p.features).toMatchObject({ smtpAccountsByProvider: { custom: 2 }, rotationStrategies: { round_robin: 1 }, campaignsLaunched: 1 })
    expect(p.volume).toEqual({ contacts: '1-100', emailsAccepted: '1-100', emailsFailed: '1-100' })
    expect(p.usage.pageViews).toEqual({ campaigns: 1 })
    expect(p.app.version).toBe('1.2.3')
  })

  it('buckets volumes instead of sharing exact numbers', () => {
    expect([0, 1, 100, 101, 1000, 1001, 10_000, 50_000, 200_000].map(bucket)).toEqual(['0', '1-100', '1-100', '101-1k', '101-1k', '1k-10k', '1k-10k', '10k-100k', '100k+'])
  })

  it('sends nothing unless the user opted in and a server is configured', async () => {
    expect(telemetryEndpoint()).toBeNull()
    setSetting('cloudTelemetryEnabled', true)
    await sendReport('1.0.0', { force: true })
    process.env['MSP_TELEMETRY_ENDPOINT'] = url
    setSetting('cloudTelemetryEnabled', false)
    await sendReport('1.0.0', { force: true })
    expect(received).toHaveLength(0)
    expect(telemetryStatus()).toMatchObject({ enabled: false, configured: true, lastSentAt: null })
  })

  it('sends at most once a day when enabled, and records failures without throwing', async () => {
    process.env['MSP_TELEMETRY_ENDPOINT'] = url
    setSetting('cloudTelemetryEnabled', true)
    const s1 = await sendReport('1.0.0')
    expect(received).toHaveLength(1)
    expect(s1.lastSentAt).not.toBeNull()
    expect((received[0] as { anonymousId: string }).anonymousId).toBe(s1.anonymousId)
    await sendReport('1.0.0')
    expect(received).toHaveLength(1) // within 24 h
    process.env['MSP_TELEMETRY_ENDPOINT'] = 'http://127.0.0.1:1/collect'
    const s2 = await sendReport('1.0.0', { force: true, timeoutMs: 2000 })
    expect(s2.lastError).toBeTruthy()
  })

  it('only accepts https endpoints (http only on this PC)', () => {
    process.env['MSP_TELEMETRY_ENDPOINT'] = 'http://telemetry.example.com/collect'
    expect(telemetryEndpoint()).toBeNull()
    process.env['MSP_TELEMETRY_ENDPOINT'] = 'https://telemetry.example.com/collect'
    expect(telemetryEndpoint()?.host).toBe('telemetry.example.com')
  })
})
