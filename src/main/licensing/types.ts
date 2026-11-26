import type { LicenseStatus } from '@shared/types'

/**
 * Contract every licensing backend implements. The rest of the app only talks
 * to LicenseService (./index.ts), never to a provider directly.
 *
 * Planned providers:
 *  - DevelopmentLicenseProvider (today): always valid, no network.
 *  - OnlineLicenseProvider (future): calls the separate licensing server's
 *    activation / verification / deactivation API.
 */
export interface LicenseProvider {
  readonly name: string
  /** Current status, using cached data. Must not throw and must not block on the network. */
  getStatus(installationId: string): LicenseStatus
  /** Activates this installation with a key entered by the user. */
  activate(licenseKey: string, installationId: string): Promise<LicenseStatus>
  /** Releases this device's activation so the licence can move to another machine. */
  deactivate(installationId: string): Promise<LicenseStatus>
  /** Online re-verification (expiry, revocation). Called on startup and periodically. */
  verify(installationId: string): Promise<LicenseStatus>
}

/** Product capabilities a licence could gate later. Kept coarse on purpose. */
export type LicensedFeature = 'send_campaigns' | 'multiple_smtp_accounts' | 'template_designer'
