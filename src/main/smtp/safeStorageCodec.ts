import { safeStorage } from 'electron'
import type { SecretCodec } from './secrets'

export const safeStorageCodec: SecretCodec = {
  encrypt(plain) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows secure storage is unavailable, so the password cannot be saved securely.')
    }
    return safeStorage.encryptString(plain).toString('base64')
  },
  decrypt(stored) {
    return safeStorage.decryptString(Buffer.from(stored, 'base64'))
  }
}
