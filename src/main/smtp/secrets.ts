import type { SmtpSecret } from './transport'
import { UserError } from '../userError'

/**
 * Encrypts SMTP secrets at rest. In the app this is Electron safeStorage
 * (Windows DPAPI, tied to the Windows user). Tests inject a fake codec.
 */
export interface SecretCodec {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

let codec: SecretCodec | null = null

export function setSecretCodec(c: SecretCodec): void {
  codec = c
}

function getCodec(): SecretCodec {
  if (!codec) throw new Error('Secret storage is not initialised')
  return codec
}

export function encryptSecret(secret: SmtpSecret): string {
  return getCodec().encrypt(JSON.stringify(secret))
}

export function decryptSecret(stored: string | null): SmtpSecret {
  if (!stored) return {}
  try {
    return JSON.parse(getCodec().decrypt(stored)) as SmtpSecret
  } catch {
    throw new UserError(
      'The saved password for this account could not be decrypted. This happens if the database was copied from another Windows user or PC. Edit the account and enter the password again.'
    )
  }
}
