import { app } from 'electron'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { migrations } from './migrations'
import { createLogger } from '../logger'
import { applyPendingRestore } from './restore'

// Uses SQLite built into Electron's Node runtime (node:sqlite), so the app
// ships with no native modules to compile or rebuild.

const log = createLogger('db')
let db: DatabaseSync | null = null
let dbPath = ''

export function getDatabasePath(): string {
  return dbPath
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error('Database has not been initialised')
  return db
}

export function getSchemaVersion(): number {
  const row = getDb().prepare('PRAGMA user_version').get() as { user_version: number }
  return row.user_version
}

export function getDatabaseSize(): number {
  try {
    return statSync(dbPath).size
  } catch {
    return 0
  }
}

/** Runs fn inside a transaction; rolls back on any thrown error. */
export function transaction<T>(fn: () => T): T {
  const d = getDb()
  d.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    d.exec('COMMIT')
    return result
  } catch (err) {
    d.exec('ROLLBACK')
    throw err
  }
}

export function getDataDir(): string {
  return join(app.getPath('userData'), 'data')
}

export function initDatabase(): void {
  const dataDir = getDataDir()
  mkdirSync(dataDir, { recursive: true })
  const file = join(dataDir, 'mailstudio.db')
  // A restore chosen in Settings is applied here, before the database is opened.
  applyPendingRestore(dataDir, file, join(app.getPath('userData'), 'assets'))
  openDatabase(file)
}

/** Opens (and migrates) a database file. ':memory:' is supported for tests. */
export function openDatabase(path: string): void {
  dbPath = path
  const isNew = path === ':memory:' || !existsSync(path)

  db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA synchronous = NORMAL')

  const integrity = db.prepare('PRAGMA quick_check').get() as { quick_check: string }
  if (integrity.quick_check !== 'ok') {
    log.error('Database integrity check failed', integrity)
  }

  migrate(isNew)
  log.info(`Database ready at ${dbPath} (schema v${getSchemaVersion()})`)
}

function migrate(isNew: boolean): void {
  const current = getSchemaVersion()
  const pending = migrations.filter((m) => m.version > current)
  if (pending.length === 0) return

  // Keep a copy of an existing database before changing its schema.
  if (!isNew) {
    const backup = `${dbPath}.pre-v${pending[0].version}.bak`
    try {
      getDb().exec('PRAGMA wal_checkpoint(TRUNCATE)')
      copyFileSync(dbPath, backup)
      log.info(`Pre-migration backup written to ${backup}`)
    } catch (err) {
      log.warn('Could not write pre-migration backup', err)
    }
  }

  for (const m of pending) {
    transaction(() => {
      getDb().exec(m.sql)
      getDb().exec(`PRAGMA user_version = ${m.version}`)
    })
    log.info(`Applied migration v${m.version}: ${m.name}`)
  }
}

/** Writes a consistent snapshot of the live database to targetPath. */
export function backupDatabase(targetPath: string): number {
  const escaped = targetPath.replace(/'/g, "''")
  getDb().exec(`VACUUM INTO '${escaped}'`)
  return statSync(targetPath).size
}

export function closeDatabase(): void {
  if (!db) return
  try {
    db.exec('PRAGMA optimize')
    db.close()
  } catch (err) {
    log.warn('Error closing database', err)
  }
  db = null
}
