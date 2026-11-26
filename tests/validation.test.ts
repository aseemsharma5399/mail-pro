import { describe, expect, it } from 'vitest'
import { emptyAccountInput, isValidEmail, isValidHost, validateAccountInput, PROVIDER_PRESETS } from '@shared/smtp'

const valid = () => ({
  ...emptyAccountInput('gmail'),
  name: 'Sales',
  senderName: 'Acme Sales',
  senderEmail: 'sales@example.com',
  username: 'sales@example.com',
  password: 'abcd efgh ijkl mnop'
})

describe('email and host validation', () => {
  it('accepts normal addresses and rejects malformed ones', () => {
    expect(isValidEmail('a.b+tag@example.co.uk')).toBe(true)
    for (const bad of ['', 'plain', 'a@b', 'a@@b.com', 'a b@c.com', '<a@b.com>']) expect(isValidEmail(bad)).toBe(false)
  })
  it('accepts hostnames and IPv4, rejects junk', () => {
    expect(isValidHost('smtp.gmail.com')).toBe(true)
    expect(isValidHost('127.0.0.1')).toBe(true)
    for (const bad of ['', 'smtp..com', '-bad.com', '999.1.1.1', 'has space.com']) expect(isValidHost(bad)).toBe(false)
  })
})

describe('provider presets', () => {
  it('match the documented servers', () => {
    expect(PROVIDER_PRESETS.gmail).toMatchObject({ host: 'smtp.gmail.com', port: 587, encryption: 'starttls' })
    expect(PROVIDER_PRESETS.outlook).toMatchObject({ host: 'smtp-mail.outlook.com', port: 587, encryption: 'starttls' })
    expect(PROVIDER_PRESETS.icloud).toMatchObject({ host: 'smtp.mail.me.com', port: 587, encryption: 'starttls' })
  })
  it('iCloud only offers app-specific passwords; Gmail does not offer a plain password', () => {
    expect(PROVIDER_PRESETS.icloud.authMethods).toEqual(['app_password'])
    expect(PROVIDER_PRESETS.gmail.authMethods).not.toContain('password')
  })
})

describe('validateAccountInput', () => {
  it('passes a complete account', () => {
    expect(validateAccountInput(valid())).toEqual({})
  })
  it('flags missing and invalid fields', () => {
    const e = validateAccountInput({ ...valid(), name: '', senderEmail: 'nope', port: 70000, password: '' })
    expect(Object.keys(e).sort()).toEqual(['name', 'password', 'port', 'senderEmail'])
  })
  it('allows a blank password when editing an account with a stored secret', () => {
    expect(validateAccountInput({ ...valid(), password: '' }, { isUpdate: true, hasStoredSecret: true })).toEqual({})
  })
  it('rejects unsupported auth methods for a provider', () => {
    expect(validateAccountInput({ ...valid(), provider: 'icloud', authMethod: 'password' }).authMethod).toBeTruthy()
  })
  it('requires OAuth2 fields', () => {
    const e = validateAccountInput({ ...valid(), authMethod: 'oauth2', password: '', oauthTokenUrl: 'http://x' })
    expect(Object.keys(e).sort()).toEqual(['oauthClientId', 'oauthClientSecret', 'oauthRefreshToken', 'oauthTokenUrl'])
  })
  it('checks limits and weight', () => {
    expect(validateAccountInput({ ...valid(), hourlyLimit: 0 }).hourlyLimit).toBeTruthy()
    expect(validateAccountInput({ ...valid(), hourlyLimit: 50, dailyLimit: 10 }).hourlyLimit).toMatch(/exceed/)
    expect(validateAccountInput({ ...valid(), hourlyLimit: null, dailyLimit: 10 })).toEqual({})
    expect(validateAccountInput({ ...valid(), weight: 0 }).weight).toBeTruthy()
  })
  it('only allows self-signed certificates for custom servers', () => {
    expect(validateAccountInput({ ...valid(), allowSelfSigned: true }).allowSelfSigned).toBeTruthy()
  })
})
