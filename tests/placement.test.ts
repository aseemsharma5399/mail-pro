import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-placement-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import type { Strategy } from '@shared/campaigns'
import { emptyAccountInput } from '@shared/smtp'
import { emptySeedInput } from '@shared/inbox'
import { getDb, openDatabase } from '../src/main/db/database'
import { setSecretCodec } from '../src/main/smtp/secrets'
import { createAccount } from '../src/main/smtp/accounts'
import { createContact, createGroup } from '../src/main/contacts/repository'
import { createTemplate } from '../src/main/templates/repository'
import { setAssetDir } from '../src/main/templates/assets'
import { setSetting } from '../src/main/services/settings'
import { createDraft, getCampaign, launch, updateDraft } from '../src/main/campaigns/service'
import { SendingEngine } from '../src/main/sending/engine'
import { createSeed, imapConfigForSeed } from '../src/main/inbox/seeds'
import { testSeedConnection } from '../src/main/inbox/imap'
import { campaignPlacement, evaluateAll, openAlerts, PlacementTester, placementByAccount, resolveAlert } from '../src/main/inbox/placement'
import { getAccount } from '../src/main/smtp/accounts'
import { campaignReport } from '../src/main/reports/service'
import { startTestSmtp, TEST_PASS, TEST_USER, type TestSmtp } from './helpers/smtpServer'
import { startTestImap, type TestImap } from './helpers/imapServer'

setSecretCodec({ encrypt: (p) => 'e:' + Buffer.from(p).toString('base64'), decrypt: (s) => Buffer.from(s.slice(2), 'base64').toString() })

let smtp: TestSmtp
let imap: TestImap
beforeAll(async () => {
  smtp = await startTestSmtp({ users: { 'b@example.test': 'pw-b' } })
  imap = await startTestImap()
})
afterAll(async () => {
  smtp.close()
  await imap.close()
})

let engine: SendingEngine
let tester: PlacementTester
beforeEach(() => {
  openDatabase(':memory:')
  setAssetDir(join(tmp, 'assets'))
  smtp.messages.length = 0
  imap.reset()
  engine = new SendingEngine({ tickMs: 20 })
  tester = new PlacementTester({ checkDelaysMs: [0, 0, 0] })
})
afterEach(() => engine.stop())

const account = (user: string, pass: string) =>
  createAccount({ ...emptyAccountInput('custom'), name: user, senderName: 'Acme', senderEmail: user, host: '127.0.0.1', port: smtp.port, username: user, password: pass, allowSelfSigned: true })
const seed = (email: string, provider: 'gmail' | 'yahoo' = 'gmail', password = 'seedpass') =>
  createSeed({ ...emptySeedInput(provider), name: email, email, imapHost: '127.0.0.1', imapPort: imap.port, imapSecurity: 'none', username: email, password })

function campaign(n: number, accountIds: number[], strategy: Strategy, inboxTest = true) {
  const g = createGroup(`G${Math.random()}`)
  for (let i = 0; i < n; i++) {
    createContact({ email: `r${i}.${g.id}@x.test`, firstName: `R${i}`, lastName: '', company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Form', consentDate: '', groupIds: [g.id] })
  }
  const t = createTemplate({ name: 'T', editorType: 'html', subject: '', preheader: '', mjml: null, projectJson: null, html: '<p>Hi {{first_name}}</p><a href="{{unsubscribe_url}}">u</a>' })
  const d = updateDraft(createDraft('Placement').id, { groupId: g.id, templateId: t.id, subject: 'Hello {{first_name}}', senderName: 'Acme', strategy, config: { accountIds, senderMode: 'account' }, ratePerHour: null, inboxTest })
  return launch(d.id)
}

/** "Delivers" the test copies the way a provider would: by sender, into Inbox, Junk or nowhere. */
function deliverSeedCopies(rule: (from: string, to: string) => 'INBOX' | 'Junk' | 'Updates' | null) {
  for (const m of smtp.messages) {
    const to = m.to.find((a) => a.endsWith('@seed.test'))
    if (!to) continue
    const folder = rule(m.user, to)
    if (folder) imap.deliver(folder, m.raw)
  }
}

/** Delivers only the test copies that arrived since the last call. */
let delivered = 0
function deliverNew(folder: 'INBOX' | 'Junk' | null) {
  const fresh = smtp.messages.slice(delivered)
  delivered = smtp.messages.length
  for (const m of fresh) if (folder && m.to.some((a) => a.endsWith('@seed.test'))) imap.deliver(folder, m.raw)
}

/** Pretend the account sent `n` more real emails in this campaign (repeat rounds count real sends). */
function fakeSends(campaignId: number, accountId: number, n: number) {
  const ins = getDb().prepare(`INSERT INTO send_history (campaign_id, smtp_account_id, recipient_email, result) VALUES (?, ?, 'x@x.test', 'accepted')`)
  for (let i = 0; i < n; i++) ins.run(campaignId, accountId)
}

describe('repeat inbox tests during a campaign', () => {
  beforeEach(() => {
    delivered = 0
  })

  it('tests again after every N emails per account and shows the rate dropping', async () => {
    setSetting('inboxRetestEvery', 100)
    const a = account(TEST_USER, TEST_PASS)
    seed('one@seed.test')
    seed('two@seed.test', 'yahoo')
    const c = campaign(1, [a.id], 'single')
    await engine.drain()
    getDb().prepare(`UPDATE campaigns SET status = 'running' WHERE id = ?`).run(c.id) // a long campaign still sending

    await tester.tick() // round 1 (at the first email) sent
    deliverNew('INBOX')
    fakeSends(c.id, a.id, 120) // 121 sent: round 2 is due
    await tester.tick() // round 1 checked; round 2 queued and sent
    deliverNew('Junk') // the provider started filtering this account
    await tester.tick() // round 2 checked; round 3 not due yet (needs 200)
    fakeSends(c.id, a.id, 100) // 221 sent
    await tester.tick() // round 3 queued and sent
    deliverNew('Junk')
    await tester.tick()

    const p = campaignPlacement(c.id)
    expect(p.retestEvery).toBe(100)
    expect(p.rounds.map((r) => [r.round, r.accounts[0].afterSent, r.counts.inboxRate])).toEqual([
      [1, 1, 1],
      [2, 121, 0],
      [3, 221, 0]
    ])
    expect(p.counts).toMatchObject({ inbox: 2, spam: 4, measured: 6 })
    // Exactly 2 test mailboxes x 3 rounds were sent, no more.
    expect(smtp.messages.filter((m) => m.to.some((t) => t.endsWith('@seed.test')))).toHaveLength(6)
  })

  it('does not repeat after the campaign finished, or when repeats are off', async () => {
    setSetting('inboxRetestEvery', 100)
    const a = account(TEST_USER, TEST_PASS)
    seed('one@seed.test')
    const done = campaign(1, [a.id], 'single')
    await engine.drain()
    await tester.tick()
    fakeSends(done.id, a.id, 500)
    await tester.tick()
    expect(campaignPlacement(done.id).rounds).toHaveLength(1) // completed: no more rounds

    setSetting('inboxRetestEvery', 0)
    const off = campaign(1, [a.id], 'single')
    await engine.drain()
    getDb().prepare(`UPDATE campaigns SET status = 'running' WHERE id = ?`).run(off.id)
    await tester.tick()
    fakeSends(off.id, a.id, 500)
    await tester.tick()
    expect(campaignPlacement(off.id)).toMatchObject({ retestEvery: 0 })
    expect(campaignPlacement(off.id).rounds).toHaveLength(1)
  })

  it('never builds a backlog: the next round waits until the previous one was sent', async () => {
    setSetting('inboxRetestEvery', 100)
    const a = account(TEST_USER, TEST_PASS)
    seed('one@seed.test')
    const c = campaign(1, [a.id], 'single')
    await engine.drain()
    getDb().prepare(`UPDATE campaigns SET status = 'running' WHERE id = ?`).run(c.id)
    await tester.tick()
    setSetting('sendingPaused', true) // nothing can be sent
    fakeSends(c.id, a.id, 1000) // 10 rounds would be due
    for (let i = 0; i < 5; i++) await tester.tick()
    const rounds = campaignPlacement(c.id).rounds
    expect(rounds.map((r) => r.round)).toEqual([1, 2]) // one waiting round, not ten
    setSetting('sendingPaused', false)
  })

  it('rejects a repeat interval below 100 emails', () => {
    expect(() => setSetting('inboxRetestEvery', 50)).toThrow(/100–100,000/)
  })
})

/** Records a finished inbox test round for an account: `inbox` of 3 copies in the inbox, the rest in spam. */
function round(campaignId: number, accountId: number, n: number, inbox: number) {
  const ins = getDb().prepare(
    `INSERT INTO placement_checks (campaign_id, seed_email, smtp_account_id, status, round, after_sent, sent_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
  )
  for (let i = 0; i < 3; i++) ins.run(campaignId, `s${i}@seed.test`, accountId, i < inbox ? 'inbox' : 'spam', n, (n - 1) * 2000)
}
function fakeFailures(campaignId: number, accountId: number, n: number) {
  const ins = getDb().prepare(`INSERT INTO send_history (campaign_id, smtp_account_id, recipient_email, result, smtp_response) VALUES (?, ?, 'x@x.test', 'failed', '554 5.7.1 Message rejected as spam')`)
  for (let i = 0; i < n; i++) ins.run(campaignId, accountId)
}
const accountIdsOf = (id: number) => getCampaign(id).config.accountIds

describe('account alerts: continuously in spam or failing', () => {
  async function running(accountIds: number[], action: 'alert' | 'remove_account') {
    const c = campaign(2, accountIds, 'round_robin')
    getDb().prepare(`UPDATE campaigns SET status = 'running', inbox_spam_action = ? WHERE id = ?`).run(action, c.id)
    return c.id
  }

  it('alerts only after 2 tests in a row in spam, once per streak, and the user decides', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const b = account('b@example.test', 'pw-b')
    const id = await running([a.id, b.id], 'alert')
    round(id, b.id, 1, 3) // inbox
    round(id, b.id, 2, 0) // spam once: no alert yet
    expect(evaluateAll()).toBe(0)
    round(id, b.id, 3, 1) // spam again (1 of 3): continuously in spam
    expect(evaluateAll()).toBe(1)
    expect(evaluateAll()).toBe(0) // same streak: no second alert
    const [alert] = openAlerts()
    expect(alert).toMatchObject({ kind: 'alert', reason: 'spam', accountName: 'b@example.test' })
    expect(alert.summary).toMatch(/2 inbox tests in a row \(0 of 3, then 1 of 3/)
    expect(accountIdsOf(id)).toEqual([a.id, b.id]) // nothing changed by itself

    resolveAlert(id, b.id, 'stop')
    expect(accountIdsOf(id)).toEqual([a.id])
    expect(openAlerts()).toHaveLength(0)
    expect(getCampaign(id).status).toBe('running')
  })

  it('"keep sending" closes the alert; a new streak alerts again', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const id = await running([a.id], 'alert')
    round(id, a.id, 1, 0)
    round(id, a.id, 2, 0)
    evaluateAll()
    resolveAlert(id, a.id, 'keep')
    expect(openAlerts()).toHaveLength(0)
    round(id, a.id, 3, 3) // recovered
    round(id, a.id, 4, 0)
    round(id, a.id, 5, 0) // in spam again
    expect(evaluateAll()).toBe(1)
    expect(openAlerts()).toHaveLength(1)
  })

  it('"disable everywhere" disables the SMTP account', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const b = account('b@example.test', 'pw-b')
    const id = await running([a.id, b.id], 'alert')
    round(id, b.id, 1, 0)
    round(id, b.id, 2, 0)
    evaluateAll()
    resolveAlert(id, b.id, 'disable')
    expect(getAccount(b.id).status).toBe('disabled')
    expect(openAlerts()).toHaveLength(0)
  })

  it('alerts after 100 failed attempts in a row, not 99, and one success resets it', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const id = await running([a.id], 'alert')
    fakeFailures(id, a.id, 99)
    expect(evaluateAll()).toBe(0)
    fakeSends(id, a.id, 1) // one accepted breaks the streak
    fakeFailures(id, a.id, 99)
    expect(evaluateAll()).toBe(0)
    fakeFailures(id, a.id, 1) // 100 in a row
    expect(evaluateAll()).toBe(1)
    const [alert] = openAlerts()
    expect(alert).toMatchObject({ reason: 'failures' })
    expect(alert.summary).toMatch(/100 sending attempts in a row failed \(latest: 554 5\.7\.1/)
  })

  it('"stop using it automatically" takes the account out of this campaign only', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const b = account('b@example.test', 'pw-b')
    const id = await running([a.id, b.id], 'remove_account')
    const other = await running([a.id, b.id], 'alert')
    fakeFailures(id, b.id, 100)
    evaluateAll()
    expect(accountIdsOf(id)).toEqual([a.id])
    expect(accountIdsOf(other)).toEqual([a.id, b.id]) // other campaigns are not affected
    expect(getAccount(b.id).status).toBe('active')
    expect(campaignPlacement(id).actions.map((x) => x.kind)).toEqual(['removed'])
  })

  it('pauses the campaign instead of removing its last account', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const id = await running([a.id], 'remove_account')
    round(id, a.id, 1, 0)
    round(id, a.id, 2, 0)
    evaluateAll()
    const c = getCampaign(id)
    expect(c.status).toBe('paused')
    expect(c.config.accountIds).toEqual([a.id])
    expect(c.statusNote).toMatch(/only account left/)
    expect(campaignPlacement(id).actions.map((x) => x.kind)).toEqual(['paused_campaign'])
  })
})

describe('alerts after a campaign finished', () => {
  it('still alerts when the spam verdict arrives after the campaign completed (no automatic removal then)', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const c = campaign(1, [a.id], 'single')
    await engine.drain()
    getDb().prepare(`UPDATE campaigns SET inbox_spam_action = 'remove_account' WHERE id = ?`).run(c.id)
    expect(getCampaign(c.id).status).toBe('completed')
    round(c.id, a.id, 1, 0)
    round(c.id, a.id, 2, 0)
    expect(evaluateAll()).toBe(1)
    const [alert] = openAlerts()
    expect(alert).toMatchObject({ kind: 'alert', campaignActive: false })
    resolveAlert(c.id, a.id, 'keep') // "Dismiss"
    expect(openAlerts()).toHaveLength(0)
  })
})

describe('inbox placement testing', () => {
  it('measures inbox, spam and not-delivered per account from real IMAP lookups', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const b = account('b@example.test', 'pw-b')
    seed('one@seed.test')
    seed('two@seed.test', 'yahoo')
    const c = campaign(4, [a.id, b.id], 'round_robin')
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM placement_checks WHERE campaign_id = ?').get(c.id)).toEqual({ n: 4 })

    await engine.drain()
    await tester.tick() // sends the 4 test copies (both accounts have sent real email)
    const copies = smtp.messages.filter((m) => m.to.some((t) => t.endsWith('@seed.test')))
    expect(copies).toHaveLength(4)
    expect(copies.every((m) => /Message-ID: <[^>]+\.inbox-test@example\.test>/i.test(m.raw))).toBe(true)

    // Account a lands in the inbox; b goes to spam at one@ and is dropped at two@.
    deliverSeedCopies((from, to) => (from === TEST_USER ? 'INBOX' : to.startsWith('one@') ? 'Junk' : null))
    for (let i = 0; i < 3; i++) await tester.tick()

    const p = campaignPlacement(c.id)
    expect(p.counts).toMatchObject({ inbox: 2, spam: 1, notFound: 1, pending: 0, measured: 4, inboxRate: 0.5 })
    const byName = Object.fromEntries(p.byAccount.map((x) => [x.name, x.counts.inboxRate]))
    expect(byName).toEqual({ [TEST_USER]: 1, 'b@example.test': 0 })
    expect(p.checks.find((x) => x.accountName === 'b@example.test' && x.seedEmail === 'one@seed.test')).toMatchObject({ status: 'spam', folder: 'Junk' })
    expect(campaignReport(c.id).accepted).toBe(4) // test copies are not campaign recipients

    // Test copies count toward the account's limits, like test emails.
    const events = getDb().prepare(`SELECT COUNT(*) AS n FROM smtp_account_events WHERE kind = 'test_email' AND success = 1`).get() as { n: number }
    expect(events.n).toBe(4)
    expect(placementByAccount('2000-01-01 00:00:00').map((x) => x.counts.measured)).toEqual([2, 2])
  })

  it('counts a filtered folder as "other", not inbox or spam', async () => {
    const a = account(TEST_USER, TEST_PASS)
    seed('one@seed.test')
    const c = campaign(1, [a.id], 'single')
    await engine.drain()
    await tester.tick()
    deliverSeedCopies(() => 'Updates')
    await tester.tick()
    expect(campaignPlacement(c.id).checks[0]).toMatchObject({ status: 'other', folder: 'Updates' })
  })

  it('only tests accounts that actually sent: an unused backup account costs nothing', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const backup = account('b@example.test', 'pw-b')
    seed('one@seed.test')
    const c = campaign(3, [a.id, backup.id], 'manual') // manual: a sends everything, backup never needed
    await engine.drain()
    await tester.tick()
    expect(getCampaign(c.id).status).toBe('completed')
    const p = campaignPlacement(c.id)
    expect(p.checks.map((x) => x.accountName)).toEqual([TEST_USER])
    expect(smtp.messages.filter((m) => m.user === 'b@example.test')).toHaveLength(0)
  })

  it('waits while sending is paused and when the campaign opted out', async () => {
    const a = account(TEST_USER, TEST_PASS)
    seed('one@seed.test')
    const off = campaign(1, [a.id], 'single', false)
    expect(campaignPlacement(off.id).checks).toHaveLength(0)
    const c = campaign(1, [a.id], 'single')
    await engine.drain()
    setSetting('sendingPaused', true)
    await tester.tick()
    expect(campaignPlacement(c.id).checks[0].status).toBe('queued')
    setSetting('sendingPaused', false)
    await tester.tick()
    expect(campaignPlacement(c.id).checks[0].status).toBe('sent')
  })

  it('reports a mailbox that cannot be checked separately, outside the rate', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const s = seed('one@seed.test')
    getDb().prepare('UPDATE seed_mailboxes SET imap_port = 1 WHERE id = ?').run(s.id) // unreachable
    const c = campaign(1, [a.id], 'single')
    await engine.drain()
    for (let i = 0; i < 4; i++) await tester.tick()
    const p = campaignPlacement(c.id)
    expect(p.counts).toMatchObject({ errors: 1, measured: 0, inboxRate: null })
    expect(p.checks[0].status).toBe('check_failed')
  })

  it('connection test finds the spam folder and explains a wrong password', async () => {
    const s = seed('one@seed.test')
    const ok = await testSeedConnection(imapConfigForSeed(s.id))
    expect(ok).toMatchObject({ ok: true, spamFolder: 'Junk' })
    const bad = await testSeedConnection({ ...imapConfigForSeed(s.id), password: 'wrong' })
    expect(bad.ok).toBe(false)
    expect(bad.message).toMatch(/Login failed/)
  })
})
