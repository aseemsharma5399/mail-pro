import type { LicenseStatus } from '@shared/types'
import type { LicenseProvider } from './types'

/** Default provider while licensing is disabled. Always valid; never contacts a server. */
export class DevelopmentLicenseProvider implements LicenseProvider {
  readonly name = 'Development (no licence server)'

  getStatus(installationId: string): LicenseStatus {
    return {
      mode: 'development',
      enforced: false,
      state: 'valid',
      providerName: this.name,
      installationId,
      licenseKeyMasked: null,
      type: null,
      term: null,
      expiresAt: null,
      maxDevices: null,
      lastVerifiedAt: null,
      message: 'Licensing is disabled in this build. All features are available.',
      locked: false,
      lockReason: null,
      label: null,
      endDate: null,
      sessionExpiresAt: null,
      offline: false,
      sendingAllowed: true,
      pcName: ''
    }
  }

  async activate(_licenseKey: string, installationId: string): Promise<LicenseStatus> {
    return this.getStatus(installationId)
  }

  async deactivate(installationId: string): Promise<LicenseStatus> {
    return this.getStatus(installationId)
  }

  async verify(installationId: string): Promise<LicenseStatus> {
    return this.getStatus(installationId)
  }
}
