import { getDb } from '../db/database'
import { getSetting } from './settings'
import { createLogger } from '../logger'

const log = createLogger('analytics')

/**
 * Local usage analytics. Events are stored only in the local SQLite database.
 * `data` must never contain passwords, email content, recipient addresses or
 * contact data — counts, ids and durations only.
 */
export type AnalyticsEvent =
  | 'app_launch'
  | 'app_quit'
  | 'page_view'
  | 'campaign_created'
  | 'campaign_completed'
  | 'campaign_failed'
  | 'template_used'
  | 'database_backup'
  | 'contacts_imported'
  | 'template_saved'
  | 'campaign_launched'
  | 'send_error'
  | 'renderer_crash'
  | 'error'

export function recordEvent(event: AnalyticsEvent, data?: Record<string, string | number | boolean>): void {
  try {
    if (!getSetting('localAnalyticsEnabled')) return
    getDb()
      .prepare('INSERT INTO analytics_events (event, data) VALUES (?, ?)')
      .run(event, data ? JSON.stringify(data) : null)
  } catch (err) {
    log.warn(`Failed to record event ${event}`, err)
  }
}
