import { DatabaseSync } from 'node:sqlite'
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { BackupInspection, RestoreOutcome } from '@shared/types'
import { migrations } from './migrations'
import { createLogger } from '../logger'
import { UserError } from '../userError'

// Backup and restore.
//
// A backup is one SQLite file made with VACUUM INTO (a consistent snapshot, even while
// sending), plus the designer's uploaded images copied into a `_backup_assets` table so
// a single file carries everything.
//
// Restoring never swaps the live database underneath the running app. The chosen file is
// checked, copied next to the database as `restore-pending.db`, and the app restarts.
// At the next start, before the database is opened, the current database is saved as
// `before-restore-<time>.db` and the backup takes its place. Campaigns that were running
// or scheduled in the backup are paused, because recipients sent after the backup was
// made would otherwise receive the email again.

const log = createLogger('restore')
const LATEST = migrations[migrations.length - 1].version
const REQUIRED_TABLES = ['settings', 'contacts', 'contact_groups', 'smtp_accounts', 'templates', 'campaigns', 'send_queue', 'send_history']
const PENDING = 'restore-pending.db'
const RESULT = 'restore-result.json'
const KEEP_SAFETY_COPIES = 5

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')

/** Copies image assets into the (already written) backup file so it is self-contained. */
export function embedAssetsInBackup(backupPath: string, assetDir: string): number {
  const db = new DatabaseSync(backupPath)
  try {
    const files = (db.prepare('SELECT file_name FROM template_assets').all() as { file_name: string }[]).map((r) => r.file_name)
    db.exec('CREATE TABLE IF NOT EXISTS _backup_assets (file_name TEXT PRIMARY KEY, data BLOB NOT NULL)')
    const ins = db.prepare('INSERT OR REPLACE INTO _backup_assets (file_name, data) VALUES (?, ?)')
    let n = 0
    db.exec('BEGIN')
    for (const f of files) {
      const p = join(assetDir, basename(f))
      if (!existsSync(p)) continue
      ins.run(basename(f), readFileSync(p))
      n++
    }
    db.exec('COMMIT')
    return n
  } finally {
    db.close()
  }
}

/** Checks that a file is a Mail Studio Pro database this version can open, and summarises it. */
export function inspectBackup(path: string): BackupInspection {
  if (!existsSync(path)) throw new UserError('The file does not exist.')
  const head = Buffer.alloc(16)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, head, 0, 16, 0)
  } finally {
    closeSync(fd)
  }
  if (head.toString('latin1') !== 'SQLite format 3\u0000') throw new UserError('This is not a Mail Studio Pro backup (not a SQLite database).')
  let db: DatabaseSync
  try {
    db = new DatabaseSync(path, { readOnly: true })
  } catch (err) {
    throw new UserError(`The backup could not be opened: ${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    const check = (db.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check
    if (check !== 'ok') throw new UserError(`The backup file is damaged (${check}).`)
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    const tables = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((t) => t.name))
    const missing = REQUIRED_TABLES.filter((t) => !tables.has(t))
    if (version < 1 || missing.length) throw new UserError('This is not a Mail Studio Pro backup (expected tables are missing).')
    if (version > LATEST) throw new UserError(`This backup was made by a newer version of Mail Studio Pro (schema v${version}; this version supports up to v${LATEST}). Update the app first.`)
    const n = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n ?? 0)
    const last = db.prepare(`SELECT MAX(t) AS t FROM (SELECT MAX(updated_at) AS t FROM contacts UNION ALL SELECT MAX(updated_at) FROM campaigns UNION ALL SELECT MAX(created_at) FROM send_history)`).get() as { t: string | null }
    return {
      path,
      fileName: basename(path),
      sizeBytes: statSync(path).size,
      schemaVersion: version,
      needsUpgrade: version < LATEST,
      contacts: n('SELECT COUNT(*) AS n FROM contacts'),
      groups: n('SELECT COUNT(*) AS n FROM contact_groups'),
      smtpAccounts: n('SELECT COUNT(*) AS n FROM smtp_accounts'),
      templates: n('SELECT COUNT(*) AS n FROM templates'),
      campaigns: n('SELECT COUNT(*) AS n FROM campaigns'),
      activeCampaigns: n(`SELECT COUNT(*) AS n FROM campaigns WHERE status IN ('running','scheduled')`),
      images: tables.has('_backup_assets') ? n('SELECT COUNT(*) AS n FROM _backup_assets') : 0,
      lastActivity: last.t
    }
  } finally {
    db.close()
  }
}

/** Validates the backup and places a private copy for the next start. */
export function stageRestore(sourcePath: string, dataDir: string): BackupInspection {
  const info = inspectBackup(sourcePath)
  mkdirSync(dataDir, { recursive: true })
  const pending = join(dataDir, PENDING)
  rmSync(pending, { force: true })
  copyFileSync(sourcePath, pending)
  // Re-check the copy, so a file that changed or was cut short is never applied.
  const again = inspectBackup(pending)
  if (again.contacts !== info.contacts || again.campaigns !== info.campaigns) {
    rmSync(pending, { force: true })
    throw new UserError('The backup changed while it was being copied. Try again.')
  }
  log.info(`Restore staged from ${sourcePath} (schema v${info.schemaVersion}, ${info.contacts} contacts)`)
  return info
}

export function cancelStagedRestore(dataDir: string): void {
  rmSync(join(dataDir, PENDING), { force: true })
}

/**
 * Runs at start-up, before the database is opened. Returns what happened, or null when
 * no restore was pending. On any failure the current database is left in place.
 */
export function applyPendingRestore(dataDir: string, dbFile: string, assetDir: string): RestoreOutcome | null {
  const pending = join(dataDir, PENDING)
  if (!existsSync(pending)) return null
  const outcome: RestoreOutcome = { ok: false, at: new Date().toISOString(), safetyCopy: null, images: 0, pausedCampaigns: 0, message: '' }
  try {
    inspectBackup(pending)
    // 1. Safety copy of the current data (includes anything still in the WAL file).
    if (existsSync(dbFile)) {
      const safety = join(dataDir, `before-restore-${stamp()}.db`)
      const cur = new DatabaseSync(dbFile)
      try {
        cur.exec(`VACUUM INTO '${safety.replace(/'/g, "''")}'`)
      } finally {
        cur.close()
      }
      outcome.safetyCopy = safety
    }
    // 2. Prepare the backup: extract images, pause what could cause duplicate sends.
    const b = new DatabaseSync(pending)
    try {
      const hasAssets = (b.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = '_backup_assets'`).get() as { n: number }).n > 0
      if (hasAssets) {
        mkdirSync(assetDir, { recursive: true })
        for (const row of b.prepare('SELECT file_name, data FROM _backup_assets').iterate() as Iterable<{ file_name: string; data: Uint8Array }>) {
          const target = join(assetDir, basename(row.file_name))
          if (!existsSync(target)) writeFileSync(target, row.data)
          outcome.images++
        }
        b.exec('DROP TABLE _backup_assets')
      }
      const note = 'Paused after restoring a backup. Recipients who were sent this email after the backup was made may receive it again; check the Sending Queue before resuming.'
      // Backups from before schema v6 have no status_note column; the note is added when one exists.
      const hasNote = (b.prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('campaigns') WHERE name = 'status_note'`).get() as { n: number }).n > 0
      outcome.pausedCampaigns = Number(
        (hasNote
          ? b.prepare(`UPDATE campaigns SET status = 'paused', status_note = ?, updated_at = CURRENT_TIMESTAMP WHERE status IN ('running','scheduled')`).run(note)
          : b.prepare(`UPDATE campaigns SET status = 'paused', updated_at = CURRENT_TIMESTAMP WHERE status IN ('running','scheduled')`).run()
        ).changes
      )
      if (hasAssets) b.exec('VACUUM')
    } finally {
      b.close()
    }
    // 3. Swap files. The old WAL/SHM belong to the old database and must go with it.
    for (const ext of ['-wal', '-shm']) rmSync(dbFile + ext, { force: true })
    rmSync(dbFile, { force: true })
    renameSync(pending, dbFile)
    pruneSafetyCopies(dataDir)
    outcome.ok = true
    outcome.message = 'Backup restored.'
    log.info(`Backup restored. Previous data saved to ${outcome.safetyCopy}`)
  } catch (err) {
    outcome.message = `The backup could not be restored, so your current data was kept. ${err instanceof Error ? err.message : String(err)}`
    log.error('Restore failed', err)
    rmSync(pending, { force: true })
  }
  writeFileSync(join(dataDir, RESULT), JSON.stringify(outcome))
  return outcome
}

/** The result of the last restore, shown once in Settings, then forgotten. */
export function takeRestoreResult(dataDir: string): RestoreOutcome | null {
  const p = join(dataDir, RESULT)
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as RestoreOutcome
  } catch {
    return null
  } finally {
    rmSync(p, { force: true })
  }
}

function pruneSafetyCopies(dataDir: string) {
  const copies = readdirSync(dataDir).filter((f) => /^before-restore-.*\.db$/.test(f)).sort()
  for (const f of copies.slice(0, Math.max(0, copies.length - KEEP_SAFETY_COPIES))) rmSync(join(dataDir, f), { force: true })
}
