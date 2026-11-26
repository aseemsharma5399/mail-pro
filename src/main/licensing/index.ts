import { randomUUID } from 'node:crypto'
import type { LicenseStatus } from '@shared/types'
import { getInternal, setInternal } from '../services/settings'
import { createLogger } from '../logger'
import { DevelopmentLicenseProvider } from './developmentProvider'
import type { LicensedFeature, LicenseProvider } from './types'

/**
 * LicenseService — the single integration point for licensing.
 *
 * Rules (see docs/LICENSING.md):
 *  - Campaign, SMTP, contact and template code must NOT import this module.
 *    Gating happens at the IPC / UI boundary via isFeatureAllowed().
 *  - SMTP accounts and campaign data are never tied to, encrypted with, or
 *    deleted because of licence state.
 *  - No licence keys are hard-coded anywhere.
 *
 * Licensing is OFF: LICENSING_ENFORCED is false and the development provider is
 * used. Turning on mandatory activation later means adding an online provider
 * and flipping this flag (ideally from a build-time variable).
 */
const LICENSING_ENFORCED = false

const log = createLogger('licensing')
let provider: LicenseProvider = new DevelopmentLicenseProvider()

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

export function setLicenseProvider(next: LicenseProvider): void {
  provider = next
  log.info(`Licence provider set to ${next.name}`)
}

export function getLicenseStatus(): LicenseStatus {
  const status = provider.getStatus(getInstallationId())
  return { ...status, enforced: LICENSING_ENFORCED }
}

export async function activateLicense(key: string): Promise<LicenseStatus> {
  if (typeof key !== 'string' || key.trim().length === 0) throw new Error('Enter a licence key')
  return provider.activate(key.trim(), getInstallationId())
}

export async function deactivateLicense(): Promise<LicenseStatus> {
  return provider.deactivate(getInstallationId())
}

export async function verifyLicense(): Promise<LicenseStatus> {
  try {
    return await provider.verify(getInstallationId())
  } catch (err) {
    // Network problems must never lock the user out; fall back to cached status.
    log.warn('Licence verification failed; using cached status', err)
    return getLicenseStatus()
  }
}

/** Feature gate for the IPC/UI layer. Always true while licensing is not enforced. */
export function isFeatureAllowed(_feature: LicensedFeature): boolean {
  if (!LICENSING_ENFORCED) return true
  return getLicenseStatus().state === 'valid'
}
