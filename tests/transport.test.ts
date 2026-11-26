import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTransportOptions, sendTestEmail, verifyConnection, type TransportConfig } from '../src/main/smtp/transport'
import { startTestSmtp, TEST_PASS, TEST_USER, type TestSmtp } from './helpers/smtpServer'

let smtp: TestSmtp
let smtps: TestSmtp
beforeAll(async () => {
  smtp = await startTestSmtp({ rejectRecipient: 'nobody@example.test' })
  smtps = await startTestSmtp({ secure: true })
})
afterAll(async () => {
  await smtp.close()
  await smtps.close()
})

const cfg = (o: Partial<TransportConfig> = {}): TransportConfig => ({
  host: '127.0.0.1',
  port: smtp.port,
  encryption: 'starttls',
  username: TEST_USER,
  authMethod: 'password',
  allowSelfSigned: true,
  secret: { password: TEST_PASS },
  ...o
})

describe('buildTransportOptions', () => {
  it('maps encryption modes', () => {
    expect(buildTransportOptions(cfg())).toMatchObject({ secure: false, requireTLS: true, ignoreTLS: false })
    expect(buildTransportOptions(cfg({ encryption: 'ssl' }))).toMatchObject({ secure: true, requireTLS: false })
    expect(buildTransportOptions(cfg({ encryption: 'none' }))).toMatchObject({ secure: false, ignoreTLS: true })
  })
  it('verifies certificates unless self-signed is explicitly allowed', () => {
    expect(buildTransportOptions(cfg({ allowSelfSigned: false })).tls).toMatchObject({ rejectUnauthorized: true })
    expect(buildTransportOptions(cfg()).tls).toMatchObject({ rejectUnauthorized: false })
  })
  it('builds OAuth2 auth', () => {
    const o = buildTransportOptions(
      cfg({
        authMethod: 'oauth2',
        oauthClientId: 'cid',
        oauthTokenUrl: 'https://t',
        secret: { oauthClientSecret: 's', oauthRefreshToken: 'r' }
      })
    )
    expect(o.auth).toMatchObject({ type: 'OAuth2', user: TEST_USER, clientId: 'cid', clientSecret: 's', refreshToken: 'r', accessUrl: 'https://t' })
  })
})

describe('verifyConnection against a local SMTP server', () => {
  it('succeeds with STARTTLS and correct credentials', async () => {
    expect((await verifyConnection(cfg())).ok).toBe(true)
  })
  it('succeeds with implicit SSL/TLS', async () => {
    expect((await verifyConnection(cfg({ port: smtps.port, encryption: 'ssl' }))).ok).toBe(true)
  })
  it('reports a wrong password as an auth error', async () => {
    expect(await verifyConnection(cfg({ secret: { password: 'wrong' } }))).toMatchObject({ ok: false, category: 'auth' })
  })
  it('rejects a self-signed certificate unless allowed', async () => {
    expect(await verifyConnection(cfg({ allowSelfSigned: false }))).toMatchObject({ ok: false, category: 'tls' })
  })
  it('reports a closed port as a connection error', async () => {
    expect(await verifyConnection(cfg({ port: 1 }))).toMatchObject({ ok: false, category: 'connection' })
  })
})

describe('sendTestEmail', () => {
  it('delivers a test message with the right envelope and headers', async () => {
    const before = smtp.messages.length
    const r = await sendTestEmail(cfg(), {
      fromName: 'Acme Sales',
      fromEmail: TEST_USER,
      replyTo: 'reply@example.test',
      to: 'me@example.test',
      accountName: 'Local test'
    })
    expect(r.ok).toBe(true)
    expect(r.messageId).toBeTruthy()
    const m = smtp.messages[before]
    expect(m.from).toBe(TEST_USER)
    expect(m.to).toEqual(['me@example.test'])
    expect(m.raw).toMatch(/Subject: Mail Studio Pro test email/)
    expect(m.raw).toMatch(/Reply-To: reply@example.test/)
    expect(m.raw).toMatch(/From: Acme Sales <sender@example.test>/)
  })
  it('reports a rejected recipient as a failure', async () => {
    const r = await sendTestEmail(cfg(), { fromName: 'A', fromEmail: TEST_USER, to: 'nobody@example.test', accountName: 'x' })
    expect(r.ok).toBe(false)
    expect(r.category).toBe('rejected')
  })
})
