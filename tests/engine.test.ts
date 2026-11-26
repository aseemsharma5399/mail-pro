import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-engine-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import type { Strategy } from '@shared/campaigns'
import { emptyAccountInput } from '@shared/smtp'
import { getDb, openDatabase } from '../src/main/db/database'
import { setSecretCodec } from '../src/main/smtp/secrets'
import { createAccount, getAccount, setStatus } from '../src/main/smtp/accounts'
import { createContact, createGroup, updateContact, getContact } from '../src/main/contacts/repository'
import { createTemplate } from '../src/main/templates/repository'
import { setAssetDir } from '../src/main/templates/assets'
import { setSetting } from '../src/main/services/settings'
import { cancel, createDraft, getCampaign, launch, pause, resume, updateDraft } from '../src/main/campaigns/service'
import { newRotationState, pickAccount, type AccountState } from '../src/main/sending/allocator'
import { SendingEngine } from '../src/main/sending/engine'
import { classifySmtpError } from '../src/main/smtp/errors'
import { startTestSmtp, TEST_PASS, TEST_USER, type TestSmtp } from './helpers/smtpServer'

setSecretCodec({ encrypt: (p) => 'e:' + Buffer.from(p).toString('base64'), decrypt: (s) => Buffer.from(s.slice(2), 'base64').toString() })

// ---- Allocator (pure) --------------------------------------------------------------

const acct = (id: number, o: Partial<AccountState> = {}): AccountState => ({
  id, status: 'active', hourlyLimit: null, dailyLimit: null, weight: 1, lastHour: 0, today: 0, cooldownUntil: null, busy: false, ...o
})
const run = (strategy: Strategy, list: AccountState[], n: number) => {
  const map = new Map(list.map((a) => [a.id, a]))
  const st = newRotationState()
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const p = pickAccount(strategy, list.map((a) => a.id), map, st, 0)
    if (!p.ok) break
    out.push(p.accountId)
    const a = map.get(p.accountId)!
    a.lastHour++
    a.today++
  }
  return out
}

describe('allocator', () => {
  it('round robin alternates and skips unavailable accounts', () => {
    expect(run('round_robin', [acct(1), acct(2), acct(3)], 6)).toEqual([1, 2, 3, 1, 2, 3])
    expect(run('round_robin', [acct(1), acct(2, { status: 'paused' }), acct(3)], 4)).toEqual([1, 3, 1, 3])
  })
  it('weighted follows the weights, interleaved', () => {
    const out = run('weighted', [acct(1, { weight: 3 }), acct(2, { weight: 1 })], 8)
    expect(out.filter((x) => x === 1).length).toBe(6)
    expect(out.slice(0, 4).filter((x) => x === 2).length).toBe(1)
  })
  it('manual uses priority order and spills over at a limit', () => {
    expect(run('manual', [acct(1, { hourlyLimit: 3 }), acct(2)], 5)).toEqual([1, 1, 1, 2, 2])
  })
  it('single never uses another account; limits stop it', () => {
    expect(run('single', [acct(1, { dailyLimit: 2 }), acct(2)], 5)).toEqual([1, 1])
  })
  it('reports blocked (all inactive) vs wait (limits/cooldown)', () => {
    const map = new Map([[1, acct(1, { status: 'disabled' })], [2, acct(2, { status: 'paused' })]])
    expect(pickAccount('round_robin', [1, 2], map, newRotationState(), 0)).toMatchObject({ ok: false, kind: 'blocked' })
    const map2 = new Map([[1, acct(1, { cooldownUntil: 10 })], [2, acct(2, { hourlyLimit: 1, lastHour: 1 })]])
    expect(pickAccount('round_robin', [1, 2], map2, newRotationState(), 5)).toMatchObject({ ok: false, kind: 'wait', reasons: { 1: 'cooldown', 2: 'hourly_limit' } })
  })
})

describe('error classification for the engine', () => {
  it('detects ambiguous socket failures after DATA, but not before', () => {
    expect(classifySmtpError(Object.assign(new Error('x'), { code: 'ECONNRESET', command: 'DATA' })).ambiguous).toBe(true)
    expect(classifySmtpError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })).ambiguous).toBe(true)
    expect(classifySmtpError(Object.assign(new Error('x'), { code: 'ECONNECTION', command: 'CONN' })).ambiguous).toBe(false)
    expect(classifySmtpError(Object.assign(new Error('x'), { code: 'ETIMEDOUT', command: 'RCPT TO' })).ambiguous).toBe(false)
  })
  it('uses knowledge of whether the message data was fully sent', () => {
    const dropped = Object.assign(new Error('Connection closed unexpectedly'), { code: 'ECONNECTION', command: 'CONN' })
    expect(classifySmtpError(dropped, { dataSent: true }).ambiguous).toBe(true)
    expect(classifySmtpError(dropped, { dataSent: false }).ambiguous).toBe(false)
    expect(classifySmtpError({ responseCode: 554, response: '554 rejected' }, { dataSent: true }).ambiguous).toBe(false)
  })
  it('detects hard bounces and separates throttling from greylisting', () => {
    expect(classifySmtpError({ responseCode: 550, response: '550 5.1.1 user unknown' }).hardBounce).toBe(true)
    expect(classifySmtpError({ responseCode: 550, response: '550 5.7.1 message rejected as spam' }).hardBounce).toBe(false)
    expect(classifySmtpError({ responseCode: 421, response: '421 4.7.0 Try later' }).pauseAccount).toBe(true)
    expect(classifySmtpError({ responseCode: 451, response: '451 4.7.1 Greylisted, try again' }).pauseAccount).toBe(false)
  })
})

// ---- Engine against real local SMTP servers -----------------------------------------

let smtp: TestSmtp
const throttled = new Set<string>()
/** Users whose every 3rd MAIL FROM gets 421 (the server then closes the pooled connection). */
const flaky = new Map<string, number>()
const greyOnce = new Set<string>()
beforeAll(async () => {
  smtp = await startTestSmtp({
    users: { 'b@example.test': 'pw-b', 'c@example.test': 'pw-c' },
    rejectRecipient: 'nobody@x.test',
    onMailFrom: (user) => {
      const n = flaky.has(user) ? flaky.get(user)! + 1 : 0
      if (flaky.has(user)) flaky.set(user, n)
      return throttled.has(user) || (n > 0 && n % 3 === 0) ? Object.assign(new Error('4.7.0 Rate limit exceeded, try later'), { responseCode: 421 }) : null
    },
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
  throttled.clear()
  flaky.clear()
  greyOnce.clear()
  setSetting('maxConcurrentSends', 3)
  engine = new SendingEngine({ tickMs: 20, retryDelaysMs: [30], maxAttempts: 3, cooldownMs: 60_000 })
})
afterEach(() => engine.stop())

function account(user: string, pass: string, o: Record<string, unknown> = {}) {
  return createAccount({ ...emptyAccountInput('custom'), name: user, senderName: 'Acme', senderEmail: user, host: '127.0.0.1', port: smtp.port, username: user, password: pass, allowSelfSigned: true, ...o })
}

function campaign(emails: string[], accountIds: number[], strategy: Strategy, extra: Record<string, unknown> = {}) {
  const g = createGroup(`G${Math.random()}`)
  for (const e of emails) {
    createContact({ email: e, firstName: e.split('@')[0], lastName: '', company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Form', consentDate: '', groupIds: [g.id] })
  }
  const t = createTemplate({ name: 'T', editorType: 'html', subject: '', preheader: '', mjml: null, projectJson: null, html: '<p>Hi {{first_name}}</p><a href="{{unsubscribe_url}}">u</a>' })
  const c = updateDraft(createDraft('C').id, { groupId: g.id, templateId: t.id, subject: 'Hello {{first_name}}', senderName: 'Acme', strategy, config: { accountIds, senderMode: 'account' }, ratePerHour: null, ...extra })
  return launch(c.id)
}

const emails = (n: number, p = 'r') => Array.from({ length: n }, (_, i) => `${p}${i}@x.test`)
const sentTo = () => smtp.messages.flatMap((m) => m.to)
const byUser = () => smtp.messages.reduce<Record<string, number>>((acc, m) => ((acc[m.user] = (acc[m.user] ?? 0) + 1), acc), {})

describe('sending engine', () => {
  it('sends a campaign round robin across two accounts exactly once each, then completes', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const b = account('b@example.test', 'pw-b')
    const c = campaign(emails(10), [a.id, b.id], 'round_robin')
    await engine.drain()
    expect(sentTo().sort()).toEqual(emails(10).sort())
    expect(byUser()).toEqual({ [TEST_USER]: 5, 'b@example.test': 5 })
    const done = getCampaign(c.id)
    expect(done).toMatchObject({ status: 'completed', progress: { accepted: 10, pending: 0 } })
    const raw = smtp.messages[0].raw.replace(/\r\n[ \t]+/g, ' ')
    expect(raw).toMatch(/Subject: Hello r\d/)
    expect(raw).toMatch(/List-Unsubscribe: <mailto:/)
  })

  it('weighted allocation follows account weights', async () => {
    const a = account(TEST_USER, TEST_PASS, { weight: 3 })
    const b = account('b@example.test', 'pw-b', { weight: 1 })
    campaign(emails(8), [a.id, b.id], 'weighted')
    await engine.drain()
    expect(byUser()).toEqual({ [TEST_USER]: 6, 'b@example.test': 2 })
  })

  it('respects hourly limits: manual order spills to the next account; single waits', async () => {
    const a = account(TEST_USER, TEST_PASS, { hourlyLimit: 3 })
    const b = account('b@example.test', 'pw-b')
    campaign(emails(5), [a.id, b.id], 'manual')
    await engine.drain()
    expect(byUser()).toEqual({ [TEST_USER]: 3, 'b@example.test': 2 })

    smtp.messages.length = 0
    const c = campaign(emails(4, 's'), [b.id], 'single')
    updateContact // keep import used
    getDb().prepare('UPDATE smtp_accounts SET hourly_limit = 3 WHERE id = ?').run(b.id) // b already sent 2 this hour
    await engine.drain()
    expect(smtp.messages.length).toBe(1)
    const waiting = getCampaign(c.id)
    expect(waiting.status).toBe('running')
    expect(waiting.progress.pending).toBe(3)
    expect((getDb().prepare('SELECT status_note FROM campaigns WHERE id = ?').get(c.id) as { status_note: string }).status_note).toMatch(/hourly limits/)
  })

  it('pauses an account whose login fails and delivers everything through the other', async () => {
    const bad = account('c@example.test', 'WRONG')
    const good = account(TEST_USER, TEST_PASS)
    const c = campaign(emails(6), [bad.id, good.id], 'round_robin')
    await engine.drain()
    expect(getAccount(bad.id).status).toBe('paused')
    expect(sentTo().sort()).toEqual(emails(6).sort())
    expect(getCampaign(c.id).status).toBe('completed')
  })

  it('cools down a throttled account (421) and uses the other one', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const b = account('b@example.test', 'pw-b')
    throttled.add(TEST_USER)
    campaign(emails(5), [a.id, b.id], 'round_robin')
    await engine.drain()
    expect(byUser()).toEqual({ 'b@example.test': 5 })
    const cd = getDb().prepare('SELECT cooldown_until FROM smtp_accounts WHERE id = ?').get(a.id) as { cooldown_until: string }
    expect(Date.parse(cd.cooldown_until)).toBeGreaterThan(Date.now())
    expect(getAccount(a.id).status).toBe('active') // cooled down, not paused
  })

  it('a 421 that closes a pooled connection is throttling: no false "needs review", no duplicates', async () => {
    // Regression: nodemailer's pool used to re-send on the closed connection, replaying a consumed
    // stream, and the eagerly-read stream made the failure look like "message may have been delivered".
    const a = account(TEST_USER, TEST_PASS)
    const b = account('b@example.test', 'pw-b')
    flaky.set(TEST_USER, 0)
    const c = campaign(emails(12), [a.id, b.id], 'round_robin')
    for (let i = 0; i < 40; i++) {
      await engine.drain()
      if (getCampaign(c.id).status === 'completed') break
      await new Promise((r) => setTimeout(r, 30))
    }
    expect(sentTo().sort()).toEqual(emails(12).sort()) // each exactly once
    const review = getDb().prepare('SELECT COUNT(*) AS n FROM send_queue WHERE needs_review = 1').get() as { n: number }
    expect(review.n).toBe(0)
    const codes = getDb().prepare(`SELECT DISTINCT error_code AS c FROM send_history WHERE result = 'failed'`).all() as { c: string }[]
    expect(codes.map((x) => x.c)).toEqual(['throttled'])
  })

  it('records hard bounces, suppresses the address, and retries greylisted mail', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const c = campaign(['nobody@x.test', 'grey@x.test', 'ok@x.test'], [a.id], 'single')
    await engine.drain()
    await new Promise((r) => setTimeout(r, 60)) // greylist retry delay
    await engine.drain()
    const q = Object.fromEntries((getDb().prepare('SELECT recipient_email, status, attempts FROM send_queue').all() as { recipient_email: string; status: string; attempts: number }[]).map((r) => [r.recipient_email, r]))
    expect(q['nobody@x.test']).toMatchObject({ status: 'permanently_failed' })
    expect(q['grey@x.test']).toMatchObject({ status: 'accepted', attempts: 2 })
    expect(q['ok@x.test']).toMatchObject({ status: 'accepted' })
    const nobody = getDb().prepare("SELECT id FROM contacts WHERE email = 'nobody@x.test'").get() as { id: number }
    expect(getContact(nobody.id)).toMatchObject({ subscriptionStatus: 'bounced', suppressed: 'bounced' })
    expect((getDb().prepare("SELECT COUNT(*) AS n FROM send_history WHERE result = 'bounced'").get() as { n: number }).n).toBe(1)
    expect(getCampaign(c.id).status).toBe('completed')
  })

  it('never resends a message whose result was ambiguous (connection lost after DATA)', async () => {
    const a = account(TEST_USER, TEST_PASS)
    campaign(['drop@x.test', 'fine@x.test'], [a.id], 'single')
    await engine.drain()
    await new Promise((r) => setTimeout(r, 100))
    await engine.drain()
    expect(sentTo().filter((t) => t === 'drop@x.test').length).toBe(1) // the server has it exactly once
    const row = getDb().prepare("SELECT status, needs_review, last_error FROM send_queue WHERE recipient_email = 'drop@x.test'").get() as { status: string; needs_review: number; last_error: string }
    expect(row).toMatchObject({ status: 'failed', needs_review: 1 })
    expect(row.last_error).toMatch(/may have been delivered/)
    expect(sentTo()).toContain('fine@x.test')
  })

  it('recovers messages left processing by a crash as needs-review, without resending', () => {
    const a = account(TEST_USER, TEST_PASS)
    const c = campaign(emails(3), [a.id], 'single')
    getDb().prepare("UPDATE send_queue SET status = 'processing', attempts = 1 WHERE campaign_id = ? AND recipient_email = 'r0@x.test'").run(c.id)
    expect(new SendingEngine().recover()).toBe(1)
    expect(getDb().prepare("SELECT status, needs_review FROM send_queue WHERE recipient_email = 'r0@x.test'").get()).toEqual({ status: 'failed', needs_review: 1 })
  })

  it('skips contacts who unsubscribed after launch; pause, resume and cancel are honoured', async () => {
    const a = account(TEST_USER, TEST_PASS)
    const c = campaign(emails(6), [a.id], 'single')
    const r1 = getDb().prepare("SELECT id FROM contacts WHERE email = 'r1@x.test'").get() as { id: number }
    setStatus // keep import used
    getDb().prepare("UPDATE contacts SET subscription_status = 'unsubscribed' WHERE id = ?").run(r1.id)
    pause(c.id)
    await engine.drain()
    expect(smtp.messages.length).toBe(0)
    resume(c.id)
    await engine.drain()
    expect(sentTo()).not.toContain('r1@x.test')
    expect(getDb().prepare("SELECT status FROM send_queue WHERE recipient_email = 'r1@x.test'").get()).toEqual({ status: 'cancelled' })
    expect(getCampaign(c.id).status).toBe('completed')

    const c2 = campaign(emails(4, 'z'), [a.id], 'single')
    cancel(c2.id)
    await engine.drain()
    expect(sentTo().filter((t) => t.startsWith('z'))).toEqual([])
  })

  it('paces a campaign to its hourly rate', async () => {
    const a = account(TEST_USER, TEST_PASS)
    campaign(emails(3), [a.id], 'single', { ratePerHour: 60 }) // one per minute
    let clock = Date.now() + 1000
    const e = new SendingEngine({ now: () => clock })
    await e.drain()
    expect(smtp.messages.length).toBe(1)
    clock += 30_000
    await e.drain()
    expect(smtp.messages.length).toBe(1)
    clock += 31_000
    await e.drain()
    expect(smtp.messages.length).toBe(2)
    await e.stop()
  })

  it('respects the global pause switch', async () => {
    const a = account(TEST_USER, TEST_PASS)
    campaign(emails(2), [a.id], 'single')
    setSetting('sendingPaused', true)
    await engine.drain()
    expect(smtp.messages.length).toBe(0)
    setSetting('sendingPaused', false)
    await engine.drain()
    expect(smtp.messages.length).toBe(2)
  })
})
