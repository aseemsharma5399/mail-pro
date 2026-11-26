import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-test-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import { emptyAccountInput, type SmtpAccountInput } from '@shared/smtp'
import { getDb, openDatabase } from '../src/main/db/database'
import { setSecretCodec } from '../src/main/smtp/secrets'
import {
  configForAccount,
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
  listHistory,
  updateAccount,
  ValidationError
} from '../src/main/smtp/accounts'
import { getDetails, sendTest, setEnabled, testAccount } from '../src/main/smtp/service'
import { startTestSmtp, TEST_PASS, TEST_USER, type TestSmtp } from './helpers/smtpServer'

// Reversible fake codec; the real app uses Windows DPAPI via Electron safeStorage.
setSecretCodec({
  encrypt: (p) => 'enc:' + Buffer.from(p).toString('base64'),
  decrypt: (s) => Buffer.from(s.slice(4), 'base64').toString()
})

let smtp: TestSmtp
beforeAll(async () => {
  smtp = await startTestSmtp()
})
afterAll(async () => smtp.close())
beforeEach(() => openDatabase(':memory:'))

const local = (o: Partial<SmtpAccountInput> = {}): SmtpAccountInput => ({
  ...emptyAccountInput('custom'),
  name: 'Local test server',
  senderName: 'Acme',
  senderEmail: TEST_USER,
  host: '127.0.0.1',
  port: smtp.port,
  username: TEST_USER,
  password: TEST_PASS,
  allowSelfSigned: true,
  ...o
})

describe('SMTP account repository', () => {
  it('migrates to the latest schema', () => {
    const v = getDb().prepare('PRAGMA user_version').get() as { user_version: number }
    expect(v.user_version).toBeGreaterThanOrEqual(2)
  })

  it('creates, lists and never exposes or stores the plain password', () => {
    const a = createAccount(local())
    expect(a).toMatchObject({ name: 'Local test server', status: 'active', hasSecret: true, provider: 'custom' })
    expect(JSON.stringify(a)).not.toContain(TEST_PASS)
    const raw = getDb().prepare('SELECT * FROM smtp_accounts').get() as Record<string, unknown>
    expect(JSON.stringify(raw)).not.toContain(TEST_PASS)
    expect(listAccounts()).toHaveLength(1)
    expect(configForAccount(a.id).secret.password).toBe(TEST_PASS)
  })

  it('rejects invalid input with field errors', () => {
    try {
      createAccount(local({ senderEmail: 'bad', password: '' }))
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError)
      expect(Object.keys((e as ValidationError).fields).sort()).toEqual(['password', 'senderEmail'])
    }
  })

  it('keeps the stored password when an edit leaves it blank, replaces it when given', () => {
    const a = createAccount(local())
    updateAccount(a.id, local({ name: 'Renamed', password: '' }))
    expect(getAccount(a.id).name).toBe('Renamed')
    expect(configForAccount(a.id).secret.password).toBe(TEST_PASS)
    updateAccount(a.id, local({ password: 'new-secret' }))
    expect(configForAccount(a.id).secret.password).toBe('new-secret')
  })

  it('forces provider-safe values (no self-signed for Gmail)', () => {
    const a = createAccount({
      ...emptyAccountInput('gmail'),
      name: 'G',
      senderName: 'G',
      senderEmail: 'g@example.com',
      username: 'g@example.com',
      password: 'app-pass',
      allowSelfSigned: true
    })
    expect(a.allowSelfSigned).toBe(false)
    expect(a.host).toBe('smtp.gmail.com')
  })

  it('enables and disables with an audit event', () => {
    const a = createAccount(local())
    expect(setEnabled(a.id, false).status).toBe('disabled')
    expect(setEnabled(a.id, true).status).toBe('active')
    const events = getDetails(a.id).events.filter((e) => e.kind === 'status_change')
    expect(events).toHaveLength(2)
  })

  it('deleting an account keeps campaign history rows (account link becomes NULL)', () => {
    const a = createAccount(local())
    getDb().prepare("INSERT INTO campaigns (name) VALUES ('c')").run()
    getDb()
      .prepare("INSERT INTO send_history (campaign_id, smtp_account_id, recipient_email, result) VALUES (1, ?, 'x@example.test', 'accepted')")
      .run(a.id)
    deleteAccount(a.id)
    expect(listAccounts()).toHaveLength(0)
    const h = getDb().prepare('SELECT smtp_account_id FROM send_history').get() as { smtp_account_id: number | null }
    expect(h.smtp_account_id).toBeNull()
  })
})

describe('SMTP service against a local SMTP server', () => {
  it('connection test records the outcome', async () => {
    const a = createAccount(local())
    const ok = await testAccount(a.id)
    expect(ok.ok).toBe(true)
    expect(getAccount(a.id).lastTestOk).toBe(true)

    updateAccount(a.id, local({ password: 'wrong' }))
    const bad = await testAccount(a.id)
    expect(bad).toMatchObject({ ok: false, category: 'auth' })
    const acc = getAccount(a.id)
    expect(acc.lastTestOk).toBe(false)
    expect(acc.lastError).toMatch(/Authentication/)
    expect(getDetails(a.id).recentErrors.length).toBe(1)
  })

  it('sends a test email, records history and counts it toward usage', async () => {
    const a = createAccount(local({ dailyLimit: 2 }))
    const before = smtp.messages.length
    const r = await sendTest(a.id, 'me@example.test')
    expect(r.ok).toBe(true)
    expect(smtp.messages.length).toBe(before + 1)
    expect(getAccount(a.id).usage).toEqual({ lastHour: 1, today: 1 })
    const h = listHistory(a.id)
    expect(h[0]).toMatchObject({ source: 'test_email', recipient: 'me@example.test', result: 'accepted' })
    expect(getDetails(a.id).stats.testEmails).toBe(1)
  })

  it('respects the configured daily limit and disabled state', async () => {
    const a = createAccount(local({ dailyLimit: 1 }))
    await sendTest(a.id, 'me@example.test')
    await expect(sendTest(a.id, 'me@example.test')).rejects.toThrow(/daily limit/)
    const b = createAccount(local({ name: 'B' }))
    setEnabled(b.id, false)
    await expect(sendTest(b.id, 'me@example.test')).rejects.toThrow(/disabled/)
    await expect(sendTest(b.id, 'not-an-email')).rejects.toThrow(/valid recipient/)
  })
})
