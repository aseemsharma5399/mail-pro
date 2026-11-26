import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { hostname } from 'node:os'
import type { LicenseStatus } from '@shared/types'
import { getInternal, setInternal } from '../services/settings'
import { createLogger } from '../logger'
import { setSendingGate } from '../sending/engine'
import { DevelopmentLicenseProvider } from './developmentProvider'
import { LicenceError, LoginGate, type GateStatus } from './loginGate'
import type { LicensedFeature, LicenseProvider } from './types'

/**
 * LicenseService: the single integration point for licensing (see docs/LICENSING.md).
 *
 * Installed builds (app.isPackaged) require signing in with a licence key issued from
 * https://licence.truefatburn.site (see ./loginGate.ts). Development runs are not locked
 * unless MSP_LICENSING=on. Campaign, SMTP, contact and template code never import this
 * module: locking happens at the IPC boundary and through the engine's sending gate, and
 * user data is never tied to, encrypted with or deleted because of licence state.
 */

/** The licence server and its Ed25519 public key (the private key exists only on the server). */
const LICENCE_URL = 'https://licence.truefatburn.site'
const LICENCE_PUBLIC_KEY = '845fd28fd50df1a324d0dd6f135e51dacf361b64f7033405cc2d5e9858179775'

const CHECK_EVERY_MS = 5 * 60_000

const log = createLogger('licensing')
let provider: LicenseProvider = new DevelopmentLicenseProvider()
let gate: LoginGate | null = null
let timer: NodeJS.Timeout | null = null
let pcName = ''

/** Licensing is enforced in installed builds; in development only with MSP_LICENSING=on. */
export function isEnforced(): boolean {
  return app?.isPackaged === true || process.env['MSP_LICENSING'] === 'on'
}

function serverConfig(): { url: string; publicKey: string } {
  // Overrides exist for development and tests only; an installed build always uses the real server.
  if (!app?.isPackaged) {
    return { url: process.env['MSP_LICENCE_URL'] || LICENCE_URL, publicKey: process.env['MSP_LICENCE_PUBKEY'] || LICENCE_PUBLIC_KEY }
  }
  return { url: LICENCE_URL, publicKey: LICENCE_PUBLIC_KEY }
}

export function getInstallationId(): string {
  let id = getInternal('installation_id')
  if (!id) {
    // Random per-installation id. Not derived from hardware or personal data.
    id = randomUUID()
    setInternal('installation_id', id)
    log.info('Generated new installation id')
  }
  return id
}

/** Windows' own machine id; it differs between PCs, so copied app data does not carry a sign-in over. */
function machineGuid(): string {
  if (process.platform !== 'win32') return ''
  try {
    const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    return /MachineGuid\s+REG_SZ\s+([0-9a-f-]+)/i.exec(out)?.[1] ?? ''
  } catch {
    return ''
  }
}

/** This PC's identity for the licence server: a hash, so neither id is sent as is. */
export function getPcId(): string {
  return createHash('sha256').update(`msp-pc|${getInstallationId()}|${machineGuid()}`).digest('hex')
}

/** Starts the licence-key sign-in when enforced. Call once after the database is ready. */
export function initLicensing(onChange: () => void): void {
  if (!isEnforced()) return
  const cfg = serverConfig()
  pcName = hostname().slice(0, 120)
  // Until a key is accepted nothing is sent (enforced builds only).
  setSendingGate(() => gate?.status().sendingAllowed ?? false)
  if (!cfg.publicKey) {
    log.error('Licensing is enforced but no licence server public key is configured; the app stays locked.')
    return
  }
  gate = new LoginGate({
    url: cfg.url,
    publicKeyHex: cfg.publicKey,
    pcId: getPcId(),
    pcName,
    appVersion: app.getVersion(),
    store: { get: (k) => getInternal(k), set: (k, v) => setInternal(k, v) }
  })
  // Closing the app signs out: every start asks for the key again.
  gate.newAppSession()
  gate.onChange(onChange)
  const check = () => {
    void gate?.check().catch((err) => log.warn('Licence check failed', err))
  }
  check()
  timer = setInterval(check, CHECK_EVERY_MS)
  timer.unref?.()
  log.info(`Licence sign-in enabled (${cfg.url})`)
}

export function stopLicensing(): void {
  if (timer) clearInterval(timer)
  timer = null
}

export function setLicenseProvider(next: LicenseProvider): void {
  provider = next
  log.info(`Licence provider set to ${next.name}`)
}

function fromGate(s: GateStatus): LicenseStatus {
  return {
    mode: s.locked && s.reason === 'sign_in' ? 'unlicensed' : 'licensed',
    enforced: true,
    state: s.reason === 'deactivated' ? 'revoked' : s.reason === 'expired' ? 'expired' : s.reason === 'other_pc' ? 'device_limit_reached' : s.locked ? 'not_activated' : 'valid',
    providerName: 'Licence server (licence.truefatburn.site)',
    installationId: getInstallationId(),
    licenseKeyMasked: null,
    type: 'single_device',
    term: null,
    expiresAt: s.endDate,
    maxDevices: 1,
    lastVerifiedAt: null,
    message: s.message,
    locked: s.locked,
    lockReason: s.reason,
    label: s.label,
    endDate: s.endDate,
    sessionExpiresAt: s.sessionExpiresAt,
    offline: s.offline,
    sendingAllowed: s.sendingAllowed,
    pcName
  }
}

export function getLicenseStatus(): LicenseStatus {
  if (isEnforced()) {
    if (gate) return fromGate(gate.status())
    // Enforced but not configured: stay locked rather than open.
    return {
      ...provider.getStatus(getInstallationId()),
      mode: 'unlicensed',
      enforced: true,
      state: 'not_activated',
      locked: true,
      lockReason: 'sign_in',
      message: 'This build has no licence server configured. Contact your supplier.',
      sendingAllowed: false,
      pcName
    }
  }
  return { ...provider.getStatus(getInstallationId()), enforced: false }
}

/** Sign in with a licence key. Throws an Error with a message for the user. */
export async function signInWithKey(key: string): Promise<LicenseStatus> {
  if (!isEnforced()) return getLicenseStatus()
  if (!gate) throw new Error(getLicenseStatus().message)
  if (typeof key !== 'string' || !key.trim()) throw new Error('Enter your licence key.')
  try {
    return fromGate(await gate.login(key))
  } catch (err) {
    if (err instanceof LicenceError) throw new Error(err.message)
    throw err
  }
}

/** "Lock now": the next use needs the key and the licence server. */
export function signOut(): LicenseStatus {
  if (gate) gate.signOut()
  return getLicenseStatus()
}

/** True when the app may be used (always, when licensing is not enforced). */
export function isUnlocked(): boolean {
  return !isEnforced() || getLicenseStatus().locked === false
}

export async function activateLicense(key: string): Promise<LicenseStatus> {
  return signInWithKey(key)
}

export async function deactivateLicense(): Promise<LicenseStatus> {
  return signOut()
}

export async function verifyLicense(): Promise<LicenseStatus> {
  if (gate) {
    try {
      return fromGate(await gate.check())
    } catch (err) {
      log.warn('Licence check failed', err)
    }
  }
  return getLicenseStatus()
}

/** Feature gate for the IPC/UI layer. */
export function isFeatureAllowed(feature: LicensedFeature): boolean {
  if (!isEnforced()) return true
  const s = getLicenseStatus()
  return feature === 'send_campaigns' ? s.sendingAllowed && !s.locked : !s.locked
}
