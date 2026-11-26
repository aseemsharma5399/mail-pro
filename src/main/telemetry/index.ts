import { randomUUID } from 'node:crypto'
import { release } from 'node:os'
import type { TelemetryStatus } from '@shared/reports'
import { getDb } from '../db/database'
import { getInternal, getSetting, setInternal } from '../services/settings'
import { createLogger } from '../logger'

// Optional anonymous cloud telemetry. OFF by default; the user opts in under Settings.
//
// What is sent: app/OS version, counts of feature use, volume *ranges*, and error
// categories. Never: SMTP passwords or usernames, email addresses, contact data,
// email content, subjects, template or campaign names, or file names.
//
// No collection server exists yet. TELEMETRY_ENDPOINT is empty in this build, so
// nothing is ever transmitted, even when the user turns it on. A developer can point
// it at a test server with the MSP_TELEMETRY_ENDPOINT environment variable.
// The anonymous id is random and unrelated to the licensing installation id.

const TELEMETRY_ENDPOINT = ''
const INTERVAL_MS = 24 * 3600_000
const CHECK_EVERY_MS = 6 * 3600_000
const log = createLogger('telemetry')

export function telemetryEndpoint(): URL | null {
  const raw = process.env['MSP_TELEMETRY_ENDPOINT'] || TELEMETRY_ENDPOINT
  if (!raw) return null
  try {
    const u = new URL(raw)
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
    if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u
  } catch {
    // fall through
  }
  log.warn('Ignoring telemetry endpoint: must be https (or http on localhost)')
  return null
}

export function anonymousId(): string {
  let id = getInternal('telemetry_id')
  if (!id) {
    id = randomUUID()
    setInternal('telemetry_id', id)
  }
  return id
}

export function resetAnonymousId(): string {
  const id = randomUUID()
  setInternal('telemetry_id', id)
  return id
}

/** Order-of-magnitude bucket, so exact volumes are never shared. */
export function bucket(n: number): string {
  if (n <= 0) return '0'
  if (n <= 100) return '1-100'
  if (n <= 1000) return '101-1k'
  if (n <= 10_000) return '1k-10k'
  if (n <= 100_000) return '10k-100k'
  return '100k+'
}

export interface TelemetryPayload {
  schema: 1
  anonymousId: string
  reportDate: string
  periodDays: number
  app: { version: string; electron: string }
  os: { platform: string; release: string; arch: string }
  usage: { launches: number; crashes: number; appErrors: number; pageViews: Record<string, number> }
  features: {
    smtpAccountsByProvider: Record<string, number>
    rotationStrategies: Record<string, number>
    templatesByEditor: Record<string, number>
    campaignsLaunched: number
    campaignsCompleted: number
    contactImports: number
  }
  volume: { contacts: string; emailsAccepted: string; emailsFailed: string }
  errors: { sendingByCategory: Record<string, number> }
}

const PAGE_IDS = /^[a-z-]{1,40}$/
const CODE = /^[a-z_]{1,30}$/

/** Builds the exact payload that would be sent. Shown to the user under Settings → Preview. */
export function buildPayload(appVersion: string, now = new Date()): TelemetryPayload {
  const db = getDb()
  const last = getInternal('telemetry_last_sent')
  const sinceMs = last ? Date.parse(last) : now.getTime() - 30 * 86400_000
  const since = new Date(sinceMs).toISOString().slice(0, 19).replace('T', ' ')
  const map = (rows: { k: unknown; n: unknown }[], allow: RegExp) =>
    Object.fromEntries(rows.filter((r) => typeof r.k === 'string' && allow.test(r.k)).map((r) => [r.k as string, Number(r.n)]))
  const n = (sql: string, ...p: string[]) => Number((db.prepare(sql).get(...p) as { n: number }).n ?? 0)
  const ev = (event: string) => n(`SELECT COUNT(*) AS n FROM analytics_events WHERE event = ? AND created_at >= ?`, event, since)
  const rows = (sql: string, ...p: string[]) => db.prepare(sql).all(...p) as { k: unknown; n: unknown }[]
  return {
    schema: 1,
    anonymousId: anonymousId(),
    reportDate: now.toISOString().slice(0, 10),
    periodDays: Math.max(1, Math.round((now.getTime() - sinceMs) / 86400_000)),
    app: { version: appVersion, electron: process.versions.electron ?? 'n/a' },
    os: { platform: process.platform, release: release(), arch: process.arch },
    usage: {
      launches: ev('app_launch'),
      crashes: ev('renderer_crash'),
      appErrors: ev('error'),
      pageViews: map(rows(`SELECT json_extract(data, '$.page') AS k, COUNT(*) AS n FROM analytics_events WHERE event = 'page_view' AND created_at >= ? GROUP BY k`, since), PAGE_IDS)
    },
    features: {
      smtpAccountsByProvider: map(rows(`SELECT provider AS k, COUNT(*) AS n FROM smtp_accounts GROUP BY provider`), CODE),
      rotationStrategies: map(rows(`SELECT strategy AS k, COUNT(*) AS n FROM campaigns WHERE launched_at >= ? GROUP BY strategy`, since), CODE),
      templatesByEditor: map(rows(`SELECT editor_type AS k, COUNT(*) AS n FROM templates GROUP BY editor_type`), CODE),
      campaignsLaunched: n(`SELECT COUNT(*) AS n FROM campaigns WHERE launched_at >= ?`, since),
      campaignsCompleted: n(`SELECT COUNT(*) AS n FROM campaigns WHERE status = 'completed' AND completed_at >= ?`, since),
      contactImports: n(`SELECT COUNT(*) AS n FROM contact_imports WHERE created_at >= ?`, since)
    },
    volume: {
      contacts: bucket(n(`SELECT COUNT(*) AS n FROM contacts`)),
      emailsAccepted: bucket(n(`SELECT COUNT(*) AS n FROM send_history WHERE result = 'accepted' AND created_at >= ?`, since)),
      emailsFailed: bucket(n(`SELECT COUNT(*) AS n FROM send_history WHERE result = 'failed' AND created_at >= ?`, since))
    },
    errors: {
      sendingByCategory: map(rows(`SELECT COALESCE(error_code, 'unknown') AS k, COUNT(*) AS n FROM send_history WHERE result = 'failed' AND created_at >= ? GROUP BY k`, since), CODE)
    }
  }
}

export function telemetryStatus(): TelemetryStatus {
  const u = telemetryEndpoint()
  return {
    enabled: getSetting('cloudTelemetryEnabled'),
    configured: u != null,
    endpointHost: u?.host ?? null,
    lastSentAt: getInternal('telemetry_last_sent'),
    lastError: getInternal('telemetry_last_error') || null,
    anonymousId: anonymousId()
  }
}

/** Sends one report if enabled and configured. Never throws; failures are recorded and retried at the next check. */
export async function sendReport(appVersion: string, opts: { force?: boolean; timeoutMs?: number } = {}): Promise<TelemetryStatus> {
  const u = telemetryEndpoint()
  if (!getSetting('cloudTelemetryEnabled') || !u) return telemetryStatus()
  const last = getInternal('telemetry_last_sent')
  if (!opts.force && last && Date.now() - Date.parse(last) < INTERVAL_MS) return telemetryStatus()
  const payload = buildPayload(appVersion)
  try {
    const res = await fetch(u, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000)
    })
    if (!res.ok) throw new Error(`Server answered ${res.status}`)
    setInternal('telemetry_last_sent', new Date().toISOString())
    setInternal('telemetry_last_error', '')
    log.info(`Anonymous usage report sent to ${u.host}`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setInternal('telemetry_last_error', msg.slice(0, 200))
    log.warn(`Anonymous usage report not sent: ${msg}`)
  }
  return telemetryStatus()
}

let timer: NodeJS.Timeout | null = null

/** Checks a minute after start and then every 6 hours; sends at most once a day. */
export function startTelemetry(appVersion: string): void {
  if (timer) return
  const check = () => void sendReport(appVersion)
  timer = setTimeout(function loop() {
    check()
    timer = setTimeout(loop, CHECK_EVERY_MS)
    timer.unref?.()
  }, 60_000)
  timer.unref?.()
}

export function stopTelemetry(): void {
  if (timer) clearTimeout(timer)
  timer = null
}
