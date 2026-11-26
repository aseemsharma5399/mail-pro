// SMTP account types, provider presets and validation shared by main and renderer.

export type SmtpProvider = 'gmail' | 'outlook' | 'icloud' | 'custom'
export type SmtpEncryption = 'starttls' | 'ssl' | 'none'
export type SmtpAuthMethod = 'password' | 'app_password' | 'oauth2'
export type SmtpAccountStatus = 'active' | 'disabled' | 'paused' | 'error'

/** What the renderer sees. Secrets never leave the main process. */
export interface SmtpAccount {
  id: number
  name: string
  provider: SmtpProvider
  senderName: string
  senderEmail: string
  replyTo: string | null
  host: string
  port: number
  encryption: SmtpEncryption
  username: string
  authMethod: SmtpAuthMethod
  hasSecret: boolean
  oauthClientId: string | null
  oauthTokenUrl: string | null
  allowSelfSigned: boolean
  hourlyLimit: number | null
  dailyLimit: number | null
  weight: number
  status: SmtpAccountStatus
  lastError: string | null
  lastErrorAt: string | null
  lastTestedAt: string | null
  lastTestOk: boolean | null
  createdAt: string
  updatedAt: string
  usage: { lastHour: number; today: number }
}

/** Form payload. Blank secret fields on update mean "keep the stored value". */
export interface SmtpAccountInput {
  name: string
  provider: SmtpProvider
  senderName: string
  senderEmail: string
  replyTo: string
  host: string
  port: number
  encryption: SmtpEncryption
  username: string
  authMethod: SmtpAuthMethod
  password: string
  oauthClientId: string
  oauthClientSecret: string
  oauthRefreshToken: string
  oauthTokenUrl: string
  allowSelfSigned: boolean
  hourlyLimit: number | null
  dailyLimit: number | null
  weight: number
}

export type SmtpErrorCategory =
  | 'auth'
  | 'connection'
  | 'tls'
  | 'timeout'
  | 'rate_limit'
  | 'rejected'
  | 'config'
  | 'unknown'

export interface SmtpTestResult {
  ok: boolean
  category?: SmtpErrorCategory
  message: string
  hint?: string
  responseCode?: number
  durationMs: number
  messageId?: string
  /** Present when the input failed validation before connecting. */
  fieldErrors?: Record<string, string>
}

export type SmtpSaveResult =
  | { ok: true; account: SmtpAccount }
  | { ok: false; errors: Record<string, string> }

export interface SmtpAccountEvent {
  id: number
  kind: 'connection_test' | 'test_email' | 'error' | 'status_change'
  success: boolean
  message: string
  createdAt: string
}

export interface SmtpHistoryRow {
  id: number
  source: 'campaign' | 'test_email'
  recipient: string
  result: string
  detail: string | null
  createdAt: string
}

export interface SmtpAccountDetails {
  account: SmtpAccount
  stats: { accepted: number; failed: number; bounced: number; testEmails: number; lastHour: number; today: number }
  recentErrors: SmtpAccountEvent[]
  events: SmtpAccountEvent[]
  history: SmtpHistoryRow[]
}

// ---- Provider presets & guidance -------------------------------------------

export interface ProviderPreset {
  id: SmtpProvider
  label: string
  host: string
  port: number
  encryption: SmtpEncryption
  authMethods: SmtpAuthMethod[]
  defaultAuth: SmtpAuthMethod
  oauthTokenUrl?: string
  /** Shown above the form. Plain statements, no invented quotas. */
  guidance: string[]
  limitsNote: string
}

export const PROVIDER_PRESETS: Record<SmtpProvider, ProviderPreset> = {
  gmail: {
    id: 'gmail',
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 587,
    encryption: 'starttls',
    authMethods: ['app_password', 'oauth2'],
    defaultAuth: 'app_password',
    oauthTokenUrl: 'https://oauth2.googleapis.com/token',
    guidance: [
      'Your normal Google password will not work. Google blocks password sign-in for SMTP.',
      'Personal Gmail: turn on 2-Step Verification, then create an App Password in your Google Account under Security → App passwords, and paste the 16-character code here.',
      'Google Workspace: your administrator may have disabled App Passwords. In that case use OAuth2.',
      'Username is your full Gmail or Workspace address.'
    ],
    limitsNote:
      'Google publishes sending limits for Gmail and Workspace in its help centre, and they change over time. Set limits at or below what your account type allows.'
  },
  outlook: {
    id: 'outlook',
    label: 'Outlook / Microsoft',
    host: 'smtp-mail.outlook.com',
    port: 587,
    encryption: 'starttls',
    authMethods: ['oauth2', 'app_password', 'password'],
    defaultAuth: 'oauth2',
    oauthTokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    guidance: [
      'Microsoft is retiring basic (password) authentication for SMTP. Many Outlook.com accounts now require OAuth2, and password sign-in is rejected.',
      'If your account still accepts an app password (Microsoft account → Security → Advanced security options), you can try it, but expect it to stop working.',
      'Microsoft 365 work accounts: SMTP AUTH must be enabled for the mailbox by an administrator. The host is usually smtp.office365.com.',
      'Username is your full email address.'
    ],
    limitsNote:
      'Microsoft enforces per-account recipient and message limits and may block accounts that send bulk mail. Check the current limits for your account type and configure yours below them.'
  },
  icloud: {
    id: 'icloud',
    label: 'iCloud Mail',
    host: 'smtp.mail.me.com',
    port: 587,
    encryption: 'starttls',
    authMethods: ['app_password'],
    defaultAuth: 'app_password',
    guidance: [
      'iCloud requires an app-specific password. Your Apple Account password will not work.',
      'Two-factor authentication must be on. Create the password at account.apple.com → Sign-In and Security → App-Specific Passwords.',
      'Username is your full iCloud address (@icloud.com, @me.com or @mac.com).',
      'Sender email must be your iCloud address, or a custom-domain address set up in iCloud+.'
    ],
    limitsNote:
      'Apple applies sending limits to iCloud Mail and documents them in its support articles. Configure limits at or below Apple’s current values.'
  },
  custom: {
    id: 'custom',
    label: 'Custom SMTP',
    host: '',
    port: 587,
    encryption: 'starttls',
    authMethods: ['password', 'app_password', 'oauth2'],
    defaultAuth: 'password',
    guidance: [
      'Use the SMTP details from your email provider or server administrator.',
      'Port 587 normally uses STARTTLS. Port 465 uses SSL/TLS from the start.',
      'Only allow self-signed certificates for servers you control, such as a local test server.'
    ],
    limitsNote: 'Ask your provider for its sending limits and terms for bulk or marketing email.'
  }
}

export const AUTH_LABELS: Record<SmtpAuthMethod, string> = {
  password: 'Password',
  app_password: 'App-specific password',
  oauth2: 'OAuth2 (refresh token)'
}

export const ENCRYPTION_LABELS: Record<SmtpEncryption, string> = {
  starttls: 'STARTTLS',
  ssl: 'SSL/TLS',
  none: 'None (unencrypted)'
}

export function emptyAccountInput(provider: SmtpProvider = 'gmail'): SmtpAccountInput {
  const p = PROVIDER_PRESETS[provider]
  return {
    name: '',
    provider,
    senderName: '',
    senderEmail: '',
    replyTo: '',
    host: p.host,
    port: p.port,
    encryption: p.encryption,
    username: '',
    authMethod: p.defaultAuth,
    password: '',
    oauthClientId: '',
    oauthClientSecret: '',
    oauthRefreshToken: '',
    oauthTokenUrl: p.oauthTokenUrl ?? '',
    allowSelfSigned: false,
    hourlyLimit: null,
    dailyLimit: null,
    weight: 1
  }
}

// ---- Validation -------------------------------------------------------------

const EMAIL_RE = /^[^\s@"<>()[\]\\,;:]+@[^\s@"<>()[\]\\,;:]+\.[^\s@"<>()[\]\\,;:]{2,}$/

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value.trim())
}

const HOST_RE = /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

export function isValidHost(value: string): boolean {
  const v = value.trim()
  const ip = IPV4_RE.exec(v)
  if (ip) return ip.slice(1).every((n) => Number(n) <= 255)
  return HOST_RE.test(v)
}

export type FieldErrors = Partial<Record<keyof SmtpAccountInput, string>>

/**
 * Validates a form payload. `isUpdate` + `hasStoredSecret` allow secret fields to
 * be left blank when editing an account whose secret is already stored.
 */
export function validateAccountInput(
  input: SmtpAccountInput,
  opts: { isUpdate: boolean; hasStoredSecret: boolean } = { isUpdate: false, hasStoredSecret: false }
): FieldErrors {
  const e: FieldErrors = {}
  const keepSecret = opts.isUpdate && opts.hasStoredSecret

  if (!input.name.trim()) e.name = 'Give the account a name'
  else if (input.name.length > 80) e.name = 'Keep the name under 80 characters'
  if (!input.senderName.trim()) e.senderName = 'Enter the name recipients will see'
  if (!isValidEmail(input.senderEmail)) e.senderEmail = 'Enter a valid email address'
  if (input.replyTo.trim() && !isValidEmail(input.replyTo)) e.replyTo = 'Enter a valid email address or leave blank'
  if (!isValidHost(input.host)) e.host = 'Enter a valid hostname, e.g. smtp.example.com'
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) e.port = 'Port must be 1–65535'
  if (!input.username.trim()) e.username = 'Enter the SMTP username (usually your email address)'

  if (!PROVIDER_PRESETS[input.provider]?.authMethods.includes(input.authMethod)) {
    e.authMethod = 'This sign-in method is not supported for this provider'
  }
  if (input.authMethod === 'oauth2') {
    if (!input.oauthClientId.trim()) e.oauthClientId = 'Enter the OAuth client ID'
    if (!keepSecret && !input.oauthClientSecret.trim()) e.oauthClientSecret = 'Enter the OAuth client secret'
    if (!keepSecret && !input.oauthRefreshToken.trim()) e.oauthRefreshToken = 'Enter the OAuth refresh token'
    if (!/^https:\/\/\S+$/.test(input.oauthTokenUrl.trim())) e.oauthTokenUrl = 'Enter the HTTPS token endpoint'
  } else if (!keepSecret && !input.password) {
    e.password = input.authMethod === 'app_password' ? 'Enter the app-specific password' : 'Enter the password'
  }

  const checkLimit = (v: number | null) => v === null || (Number.isInteger(v) && v >= 1 && v <= 1_000_000)
  if (!checkLimit(input.hourlyLimit)) e.hourlyLimit = 'Whole number from 1, or leave blank'
  if (!checkLimit(input.dailyLimit)) e.dailyLimit = 'Whole number from 1, or leave blank'
  if (e.hourlyLimit === undefined && e.dailyLimit === undefined && input.hourlyLimit && input.dailyLimit) {
    if (input.hourlyLimit > input.dailyLimit) e.hourlyLimit = 'Hourly limit cannot exceed the daily limit'
  }
  if (!Number.isInteger(input.weight) || input.weight < 1 || input.weight > 100) e.weight = 'Weight must be 1–100'
  if (input.allowSelfSigned && input.provider !== 'custom') e.allowSelfSigned = 'Only available for custom servers'
  return e
}
