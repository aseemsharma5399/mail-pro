import type { AppSettings } from '@shared/types'
import { getDb } from '../db/database'

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  defaultSenderName: '',
  defaultSenderEmail: '',
  defaultStrategy: 'round_robin',
  defaultRatePerHour: 60,
  defaultTemplateId: 0,
  unsubscribeMethod: 'mailto',
  unsubscribeEmail: '',
  unsubscribeUrl: '',
  companyAddress: '',
  sendingPaused: false,
  maxConcurrentSends: 2,
  inboxRetestEvery: 2000,
  cloudTelemetryEnabled: false, // opt-in only
  localAnalyticsEnabled: true
}

type Key = keyof AppSettings

export function getAllSettings(): AppSettings {
  const rows = getDb().prepare('SELECT key, value FROM settings').all() as {
    key: string
    value: string
  }[]
  const result: AppSettings = { ...DEFAULT_SETTINGS }
  for (const row of rows) {
    if (row.key in DEFAULT_SETTINGS) {
      try {
        ;(result as unknown as Record<string, unknown>)[row.key] = JSON.parse(row.value)
      } catch {
        // Ignore malformed values and keep the default.
      }
    }
  }
  return result
}

export function getSetting<K extends Key>(key: K): AppSettings[K] {
  return getAllSettings()[key]
}

export function setSetting<K extends Key>(key: K, value: AppSettings[K]): AppSettings {
  if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${String(key)}`)
  const expected = typeof DEFAULT_SETTINGS[key]
  if (typeof value !== expected) {
    throw new Error(`Setting ${String(key)} must be of type ${expected}`)
  }
  if (key === 'inboxRetestEvery') {
    const n = value as number
    if (!Number.isInteger(n) || (n !== 0 && (n < 100 || n > 100_000))) throw new Error('Repeat the inbox test every 100–100,000 emails, or 0 for only at the start.')
  }
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
    )
    .run(key, JSON.stringify(value))
  return getAllSettings()
}

/** Raw key/value storage for internal modules (e.g. licensing, installation id). */
export function getInternal(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(`_${key}`) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setInternal(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
    )
    .run(`_${key}`, value)
}
