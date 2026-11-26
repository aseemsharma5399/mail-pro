import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-soak-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import { emptyAccountInput } from '@shared/smtp'
import { getDb, openDatabase, closeDatabase } from '../../src/main/db/database'
import { setSecretCodec } from '../../src/main/smtp/secrets'
import { createAccount } from '../../src/main/smtp/accounts'
import { createGroup } from '../../src/main/contacts/repository'
import { createTemplate } from '../../src/main/templates/repository'
import { setAssetDir } from '../../src/main/templates/assets'
import { setSetting } from '../../src/main/services/settings'
import { createDraft, launch, updateDraft } from '../../src/main/campaigns/service'
import { SendingEngine } from '../../src/main/sending/engine'
import { queueCounts } from '../../src/main/sending/queue'
import { campaignReport, exportCampaignCsv, reportsOverview } from '../../src/main/reports/service'
import { usageAnalytics } from '../../src/main/reports/usage'
import { startTestSmtp, TEST_PASS, TEST_USER, type TestSmtp } from '../helpers/smtpServer'

setSecretCodec({ encrypt: (p) => 'e:' + Buffer.from(p).toString('base64'), decrypt: (s) => Buffer.from(s.slice(2), 'base64').toString() })
const err = (code: number, text: string) => Object.assign(new Error(text), { responseCode: code })
const timed = <T>(fn: () => T): [T, number] => {
  const t = performance.now()
  const r = fn()
  return [r, Math.round(performance.now() - t)]
}
const results: Record<string, unknown> = {}
afterAll(() => {
  const out = join(tmpdir(), 'msp-soak-results.json')
  writeFileSync(out, JSON.stringify(results, null, 2))
  console.log(`\nSOAK RESULTS (also in ${out}) ` + JSON.stringify(results, null, 2))
})

function bulkContacts(prefix: string, n: number, groupId: number) {
  const db = getDb()
  const ins = db.prepare(`INSERT INTO contacts (email, first_name, search_text, consent_source) VALUES (?, ?, ?, 'Form')`)
  const mem = db.prepare(`INSERT INTO contact_group_members (group_id, contact_id) VALUES (?, ?)`)
  db.exec('BEGIN')
  for (let i = 0; i < n; i++) {
    const e = `${prefix}${i}@x.test`
    const r = ins.run(e, `P${i}`, e)
    mem.run(groupId, Number(r.lastInsertRowid))
  }
  db.exec('COMMIT')
}

function campaignFor(groupId: number, accountIds: number[], name: string) {
  const t = createTemplate({ name: `T ${name}`, editorType: 'html', subject: '', preheader: '', mjml: null, projectJson: null, html: '<p>Hi {{first_name}}</p><a href="{{unsubscribe_url}}">u</a>' })
  const d = updateDraft(createDraft(name).id, { groupId, templateId: t.id, subject: 'Hello {{first_name}}', senderName: 'Acme', strategy: 'round_robin', config: { accountIds, senderMode: 'account' }, ratePerHour: null })
  return d.id
}

describe('soak: 5,000-recipient campaign with faults', () => {
  let smtp: TestSmtp
  const N = 5000
  const idx = (a: string) => Number(/^s(\d+)@/.exec(a)?.[1] ?? -1)
  const greyed = new Set<string>()
  beforeAll(async () => {
    smtp = await startTestSmtp({
      users: { 'b@example.test': 'pw-b', 'c@example.test': 'pw-c' },
      // About 2% of messages from account c are throttled (421), which rests that account.
      onMailFrom: (user) => (user === 'c@example.test' && Math.random() < 0.02 ? err(421, '4.7.0 Rate limit exceeded, try later') : null),
      onRcpt: (a) => {
        const i = idx(a)
        if (i % 200 === 13) return err(550, '5.1.1 Recipient address rejected: user unknown') // 25 hard bounces
        if (i % 50 === 7 && !greyed.has(a)) {
          greyed.add(a) // 100 greylisted once, accepted on retry
          return err(451, '4.7.1 Greylisted, please try again')
        }
        return null
      },
      dropAfterData: (to) => to.some((a) => idx(a) % 1000 === 500) // 5 connections dropped after the message
    })
    openDatabase(join(tmp, 'soak.db'))
    setAssetDir(join(tmp, 'assets'))
    setSetting('maxConcurrentSends', 5)
  })
  afterAll(() => {
    smtp.close()
    closeDatabase()
  })

  it('delivers every recipient at most once and the reports reconcile', async () => {
    const acc = (u: string, p: string) => createAccount({ ...emptyAccountInput('custom'), name: u, senderName: 'Acme', senderEmail: u, host: '127.0.0.1', port: smtp.port, username: u, password: p, allowSelfSigned: true }).id
    const ids = [acc(TEST_USER, TEST_PASS), acc('b@example.test', 'pw-b'), acc('c@example.test', 'pw-c')]
    const g = createGroup('Soak')
    bulkContacts('s', N, g.id)
    const [c, launchMs] = timed(() => launch(campaignFor(g.id, ids, 'Soak')))
    const engine = new SendingEngine({ tickMs: 20, retryDelaysMs: [50, 100], maxAttempts: 3, cooldownMs: 1500, unreachableCooldownMs: 1500 })
    const heap0 = process.memoryUsage().heapUsed
    const t0 = Date.now()
    let heapMax = heap0
    for (let i = 0; i < 2000; i++) {
      await engine.drain()
      heapMax = Math.max(heapMax, process.memoryUsage().heapUsed)
      const q = queueCounts()
      if (q.pending + q.retryable + q.processing === 0) break
      await new Promise((r) => setTimeout(r, 100)) // waiting for retries or a rested account
    }
    await engine.stop()
    const sendMs = Date.now() - t0

    const per = new Map<string, number>()
    for (const m of smtp.messages) for (const a of m.to) per.set(a, (per.get(a) ?? 0) + 1)
    const duplicates = [...per.entries()].filter(([, v]) => v > 1)
    const r = campaignReport(c.id)
    const q = queueCounts()
    const byAccount = Object.fromEntries(r.accounts.map((a) => [a.name, a.accepted]))
    results.soak = {
      recipients: N,
      launchMs,
      sendSeconds: Math.round(sendMs / 1000),
      perSecond: Math.round((r.accepted / sendMs) * 1000),
      serverReceived: smtp.messages.length,
      duplicates: duplicates.length,
      report: { accepted: r.accepted, failed: r.failed, bounced: r.bounced, needsReview: r.needsReview, remaining: r.remaining, status: r.status, attempts: r.totalAttempts },
      byAccount,
      errors: r.errors.map((e) => `${e.code}:${e.count}`),
      heapGrowthMB: Math.round((heapMax - heap0) / 1048576),
      dbSizeMB: Math.round(statSync(join(tmp, 'soak.db')).size / 1048576)
    }
    expect(duplicates).toEqual([])
    expect(r.remaining).toBe(0)
    expect(r.status).toBe('completed')
    expect(r.bounced).toBe(25)
    expect(r.needsReview).toBe(5)
    expect(r.accepted + r.failed + r.needsReview).toBe(N)
    expect(r.failed).toBe(25)
    // Every accepted message reached the server exactly once.
    const delivered = [...per.keys()].filter((a) => idx(a) % 1000 !== 500).length
    expect(delivered).toBe(r.accepted)
    expect(q.processing).toBe(0)
  })
})

describe('large data: 100,000 recipients', () => {
  it('launches, reports and exports within reasonable time', async () => {
    openDatabase(join(tmp, 'large.db'))
    const acc = createAccount({ ...emptyAccountInput('custom'), name: 'L', senderName: 'Acme', senderEmail: 'l@example.test', host: '127.0.0.1', port: 2525, username: 'l', password: 'p' }).id
    const g = createGroup('Large')
    const [, insertMs] = timed(() => bulkContacts('l', 100_000, g.id))
    const [c, launchMs] = timed(() => launch(campaignFor(g.id, [acc], 'Large')))
    // Simulate half of it sent, so the reports have real rows to count.
    const [, simMs] = timed(() => {
      const db = getDb()
      db.exec('BEGIN')
      db.prepare(`UPDATE send_queue SET status = 'accepted', smtp_account_id = ? WHERE campaign_id = ? AND id % 2 = 0`).run(acc, c.id)
      db.prepare(
        `INSERT INTO send_history (queue_id, campaign_id, smtp_account_id, recipient_email, result, created_at)
         SELECT id, campaign_id, ?, recipient_email, 'accepted', datetime('now', '-' || (id % 600) || ' seconds') FROM send_queue WHERE campaign_id = ? AND status = 'accepted'`
      ).run(acc, c.id)
      db.exec('COMMIT')
    })
    const [, overviewMs] = timed(() => reportsOverview())
    const [rep, reportMs] = timed(() => campaignReport(c.id))
    const [, usageMs] = timed(() => usageAnalytics(365))
    const t = performance.now()
    const rows = await exportCampaignCsv(c.id, join(tmp, 'large.csv'))
    const exportMs = Math.round(performance.now() - t)
    results.large = { insertMs, launchMs, simMs, overviewMs, reportMs, usageMs, exportMs, rows, csvMB: Math.round(statSync(join(tmp, 'large.csv')).size / 1048576) }
    expect(rep.recipients).toBe(100_000)
    expect(rep.accepted).toBe(50_000)
    expect(rows).toBe(100_000)
    expect(launchMs).toBeLessThan(30_000)
    expect(overviewMs + reportMs + usageMs).toBeLessThan(10_000)
    closeDatabase()
  })
})
