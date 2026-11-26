import { createHash, createPublicKey, verify as verifySig, type KeyObject } from 'node:crypto'

// Licence-key login for Mail Studio Pro.
//
// - The licence key is the password: the user signs in with it, the licence server checks it
//   (active, not past its end date, locked to this PC) and returns a session signed with the
//   server's Ed25519 key. The app holds only the public key, so sessions cannot be forged or
//   extended by editing files. The key itself is never stored on the PC.
// - A session lasts until the app is closed, and at most 24 hours; then the app locks and asks for
//   the key again. Every app start begins signed out (also after a crash or a power cut).
// - If the server cannot be reached at sign-in, the key is checked against a local verifier
//   and the last good session is extended once, until 24 hours after it ended.
// - Every few minutes the app asks the server whether the key is still active. Deactivated,
//   expired or moved to another PC: the app locks at once and sending stops.
// - Locked only because the 24 hours ran out: campaigns keep sending in the background.

export interface GateStore {
  get(key: string): string | null
  set(key: string, value: string): void
}

export interface GateOptions {
  url: string
  publicKeyHex: string
  pcId: string
  pcName: string
  appVersion: string
  store: GateStore
  now?: () => number
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export type LockReason = 'sign_in' | 'session_ended' | 'deactivated' | 'expired' | 'other_pc'

export interface GateStatus {
  locked: boolean
  reason: LockReason | null
  /** Shown on the lock screen. */
  message: string
  label: string | null
  endDate: string | null
  /** When the current sign-in ends (ISO), or null. */
  sessionExpiresAt: string | null
  /** True when signed in offline on the last good session. */
  offline: boolean
  /** May campaigns keep sending (also while locked because the 24 hours ran out)? */
  sendingAllowed: boolean
}

interface SessionPayload {
  v: number
  lid: number
  pc: string
  iat: number
  exp: number
  end: string | null
  label: string
}

interface Block {
  status: 'deactivated' | 'expired' | 'other_pc'
  message: string
}

const K_SESSION = 'licence_session'
const K_VERIFIER = 'licence_verifier'
const K_BLOCK = 'licence_block'
const K_GRACE = 'licence_grace_until'
/** '1' = signed out because the app was closed / restarted (the last session is kept only for the offline allowance). */
const K_CLOSED = 'licence_closed'
const GRACE_MS = 24 * 3600_000

export class LicenceError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}

export function normalizeKey(key: string): string {
  let k = key.replace(/[\s-]+/g, '').toUpperCase()
  if (k.startsWith('MSP')) k = k.slice(3)
  return k
}

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

/** Ed25519 public key from 32 raw bytes (hex). */
export function publicKeyFromHex(hex: string): KeyObject {
  const raw = Buffer.from(hex, 'hex')
  if (raw.length !== 32) throw new Error('Licence public key must be 32 bytes')
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' })
}

export class LoginGate {
  private readonly now: () => number
  private readonly fetchImpl: typeof fetch
  private readonly key: KeyObject
  private listeners = new Set<() => void>()

  constructor(private readonly o: GateOptions) {
    this.now = o.now ?? Date.now
    this.fetchImpl = o.fetchImpl ?? fetch
    this.key = publicKeyFromHex(o.publicKeyHex)
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed() {
    for (const fn of this.listeners) fn()
  }

  private verifier(key: string): string {
    return createHash('sha256').update(`msp-local|${normalizeKey(key)}|${this.o.pcId}`).digest('hex')
  }

  /** The stored session, if it carries a valid server signature and belongs to this PC. Expiry is not checked. */
  private session(): { token: string; p: SessionPayload } | null {
    const token = this.o.store.get(K_SESSION)
    if (!token) return null
    const [body, sig] = token.split('.')
    if (!body || !sig) return null
    try {
      if (!verifySig(null, Buffer.from(body), this.key, b64urlDecode(sig))) return null
      const p = JSON.parse(b64urlDecode(body).toString('utf8')) as SessionPayload
      if (p.v !== 1 || p.pc !== this.o.pcId || typeof p.exp !== 'number') return null
      return { token, p }
    } catch {
      return null
    }
  }

  private block(): Block | null {
    try {
      const b = JSON.parse(this.o.store.get(K_BLOCK) ?? 'null') as Block | null
      return b && typeof b.status === 'string' ? b : null
    } catch {
      return null
    }
  }

  private pastEnd(end: string | null): boolean {
    if (!end) return false
    const d = new Date(this.now())
    const today = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
    return today > end
  }

  status(): GateStatus {
    const s = this.session()
    const b = this.block()
    const base = { label: s?.p.label ?? null, endDate: s?.p.end ?? null, offline: false }
    if (b) return { ...base, locked: true, reason: b.status, message: b.message, sessionExpiresAt: null, sendingAllowed: false }
    if (s && this.pastEnd(s.p.end)) {
      return { ...base, locked: true, reason: 'expired', message: `This licence key expired on ${s.p.end}. Contact your supplier to renew it.`, sessionExpiresAt: null, sendingAllowed: false }
    }
    if (!s) return { ...base, locked: true, reason: 'sign_in', message: 'Sign in with your licence key.', sessionExpiresAt: null, sendingAllowed: false }
    // Closed and reopened: sign in again; nothing is sent until then.
    if (this.o.store.get(K_CLOSED) === '1') return { ...base, locked: true, reason: 'sign_in', message: 'Sign in with your licence key.', sessionExpiresAt: null, sendingAllowed: false }
    const now = this.now()
    const grace = Number(this.o.store.get(K_GRACE) ?? 0)
    if (now < s.p.exp * 1000) {
      return { ...base, locked: false, reason: null, message: '', sessionExpiresAt: new Date(s.p.exp * 1000).toISOString(), sendingAllowed: true }
    }
    if (now < grace) {
      return { ...base, offline: true, locked: false, reason: null, message: '', sessionExpiresAt: new Date(grace).toISOString(), sendingAllowed: true }
    }
    return {
      ...base,
      locked: true,
      reason: 'session_ended',
      message: 'Your 24-hour sign-in has ended. Enter your licence key to continue. Campaigns keep sending in the background.',
      sessionExpiresAt: null,
      sendingAllowed: true
    }
  }

  private async post(path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await this.fetchImpl(this.o.url.replace(/\/+$/, '') + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': `MailStudioPro/${this.o.appVersion}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000)
    })
    let data: Record<string, unknown> = {}
    try {
      data = (await res.json()) as Record<string, unknown>
    } catch {
      // not JSON: handled as a server problem below
    }
    return { status: res.status, data }
  }

  /** Signs in with the licence key. Throws LicenceError with a message for the user. */
  async login(rawKey: string): Promise<GateStatus> {
    const key = rawKey.trim()
    if (normalizeKey(key).length !== 20) throw new LicenceError('invalid_key', 'A licence key looks like MSP-XXXXX-XXXXX-XXXXX-XXXXX. Check it and try again.')
    let res: { status: number; data: Record<string, unknown> }
    try {
      res = await this.post('/api/v1/login', { key, pc_id: this.o.pcId, pc_name: this.o.pcName, app_version: this.o.appVersion })
    } catch {
      return this.offlineLogin(key)
    }
    if (res.status >= 500 || (res.status === 200 && typeof res.data.session !== 'string')) return this.offlineLogin(key)
    if (res.status !== 200 || res.data.ok !== true) {
      const code = String(res.data.error ?? 'refused')
      const message = String(res.data.message ?? 'The licence server refused this key.')
      if (code === 'deactivated' || code === 'expired' || code === 'other_pc') {
        // A key that was valid here before is now refused: lock and stop sending.
        if (this.o.store.get(K_VERIFIER) === this.verifier(key)) this.setBlock({ status: code, message })
      }
      throw new LicenceError(code, message)
    }
    const token = String(res.data.session)
    this.o.store.set(K_SESSION, token)
    if (!this.session()) {
      this.o.store.set(K_SESSION, '')
      throw new LicenceError('bad_session', 'The licence server answered with an invalid signature. Make sure this app is the official build, or contact your supplier.')
    }
    this.o.store.set(K_VERIFIER, this.verifier(key))
    this.o.store.set(K_BLOCK, '')
    this.o.store.set(K_GRACE, '0')
    this.o.store.set(K_CLOSED, '0')
    this.changed()
    return this.status()
  }

  /**
   * Call once when the app starts: every start begins signed out, so closing the app (or a crash,
   * or a power cut) always means signing in again.
   */
  newAppSession(): void {
    if (this.o.store.get(K_SESSION)) this.o.store.set(K_CLOSED, '1')
    this.o.store.set(K_GRACE, '0')
  }

  /** Server unreachable: allow one extra 24 hours on the last good session, for the same key. */
  private offlineLogin(key: string): GateStatus {
    const s = this.session()
    const ok = s && !this.block() && this.o.store.get(K_VERIFIER) === this.verifier(key)
    const until = s ? s.p.exp * 1000 + GRACE_MS : 0
    if (!ok || this.now() >= until) {
      throw new LicenceError(
        'offline',
        s && ok
          ? 'The licence server cannot be reached and your offline allowance (24 hours after your last sign-in ended) is used up. Connect to the internet and try again.'
          : 'The licence server cannot be reached. Check your internet connection and try again.'
      )
    }
    this.o.store.set(K_GRACE, String(until))
    this.o.store.set(K_CLOSED, '0')
    this.changed()
    return this.status()
  }

  /**
   * Heartbeat: asks the server whether the key is still usable on this PC. Runs also while
   * locked after 24 hours, so a key deactivated overnight stops background sending.
   * Network problems change nothing.
   */
  async check(): Promise<GateStatus> {
    const s = this.session()
    if (!s || this.block()) return this.status()
    let res: { status: number; data: Record<string, unknown> }
    try {
      res = await this.post('/api/v1/check', { session: s.token })
    } catch {
      return this.status()
    }
    if (res.status === 200 && res.data.ok === false) {
      const st = String(res.data.status)
      if (st === 'deactivated' || st === 'expired' || st === 'other_pc') {
        this.setBlock({ status: st, message: lockMessage(st, String(res.data.message ?? '')) })
      }
    } else if (res.status === 401) {
      // The server no longer recognises the session (e.g. its keys changed): sign in again.
      this.o.store.set(K_SESSION, '')
      this.changed()
    }
    return this.status()
  }

  /** Locks now (the "Lock" button). The next sign-in needs the key and the server. */
  signOut(): GateStatus {
    this.o.store.set(K_SESSION, '')
    this.o.store.set(K_GRACE, '0')
    this.changed()
    return this.status()
  }

  private setBlock(b: Block) {
    this.o.store.set(K_BLOCK, JSON.stringify(b))
    this.o.store.set(K_SESSION, '')
    this.o.store.set(K_GRACE, '0')
    this.changed()
  }
}

function lockMessage(status: string, serverMessage: string): string {
  if (status === 'other_pc') return 'This licence key was moved to another PC, so this PC has been signed out. Contact your supplier.'
  if (status === 'expired') return serverMessage || 'This licence key has expired. Contact your supplier to renew it.'
  return 'This licence key has been deactivated. Contact your supplier.'
}
