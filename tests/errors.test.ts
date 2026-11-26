import { describe, expect, it } from 'vitest'
import { classifySmtpError } from '../src/main/smtp/errors'

const err = (o: Record<string, unknown>) => Object.assign(new Error(String(o.message ?? 'x')), o)

describe('classifySmtpError', () => {
  it('auth failures pause the account and are not retried', () => {
    const c = classifySmtpError(err({ code: 'EAUTH', responseCode: 535, response: '535 5.7.8 bad credentials' }))
    expect(c).toMatchObject({ category: 'auth', retryable: false, pauseAccount: true })
  })
  it('explains the Gmail app-password requirement', () => {
    const c = classifySmtpError(
      err({ code: 'EAUTH', responseCode: 534, response: '534-5.7.9 Application-specific password required' })
    )
    expect(c.hint).toMatch(/app-specific password/)
  })
  it('explains disabled basic auth for Microsoft', () => {
    const c = classifySmtpError(
      err({ code: 'EAUTH', responseCode: 535, response: '535 5.7.139 Authentication unsuccessful, basic authentication is disabled' })
    )
    expect(c.hint).toMatch(/OAuth2/)
  })
  it('connection problems are retryable and do not pause', () => {
    expect(classifySmtpError(err({ code: 'ECONNREFUSED' }))).toMatchObject({
      category: 'connection',
      retryable: true,
      pauseAccount: false
    })
    expect(classifySmtpError(err({ code: 'ENOTFOUND' })).hint).toMatch(/hostname/)
  })
  it('timeouts', () => {
    expect(classifySmtpError(err({ code: 'ETIMEDOUT' })).category).toBe('timeout')
  })
  it('gives a port hint for an encryption mismatch', () => {
    const c = classifySmtpError(err({ code: 'ESOCKET', message: 'ssl3_get_record:wrong version number' }))
    expect(c.category).toBe('tls')
    expect(c.hint).toMatch(/465/)
  })
  it('provider throttling is retryable but pauses the account', () => {
    const c = classifySmtpError(err({ responseCode: 421, response: '421 4.7.0 Try again later, rate limit exceeded' }))
    expect(c).toMatchObject({ category: 'rate_limit', retryable: true, pauseAccount: true })
  })
  it('permanent rejections are not retried', () => {
    expect(classifySmtpError(err({ responseCode: 550, response: '550 5.1.1 user unknown' }))).toMatchObject({
      category: 'rejected',
      retryable: false
    })
  })
  it('handles non-Error values', () => {
    expect(classifySmtpError('boom').category).toBe('unknown')
  })
})
