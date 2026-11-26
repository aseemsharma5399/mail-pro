import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-restore-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import { backupDatabase, closeDatabase, getDb, getSchemaVersion, openDatabase } from '../src/main/db/database'
import { migrations } from '../src/main/db/migrations'
import { applyPendingRestore, embedAssetsInBackup, inspectBackup, stageRestore, takeRestoreResult } from '../src/main/db/restore'
import { createContact, createGroup } from '../src/main/contacts/repository'
import { saveAsset, setAssetDir } from '../src/main/templates/assets'
import { createDraft } from '../src/main/campaigns/service'

const LATEST = migrations[migrations.length - 1].version
// A real 1x1 PNG.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a20000000049454e44ae426082', 'hex')

let n = 0
let dir: string, dataDir: string, assetDir: string, dbFile: string
beforeEach(() => {
  closeDatabase()
  dir = join(tmp, `case-${++n}`)
  dataDir = join(dir, 'data')
  assetDir = join(dir, 'assets')
  mkdirSync(dataDir, { recursive: true })
  dbFile = join(dataDir, 'mailstudio.db')
  setAssetDir(assetDir)
})

const contact = (email: string, groupIds: number[] = []) =>
  createContact({ email, firstName: 'A', lastName: '', company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Form', consentDate: '', groupIds })
const count = (table: string) => Number((getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)

/** A live database with 3 contacts, an image and a running campaign, backed up; then 2 more contacts added. */
function liveWithBackup() {
  openDatabase(dbFile)
  const g = createGroup('Customers')
  for (const e of ['a@x.test', 'b@x.test', 'c@x.test']) contact(e, [g.id])
  const asset = saveAsset('logo.png', PNG)
  const c = createDraft('Spring sale')
  getDb().prepare(`UPDATE campaigns SET status = 'running', started_at = CURRENT_TIMESTAMP WHERE id = ?`).run(c.id)
  const backup = join(dir, 'backup.db')
  backupDatabase(backup)
  expect(embedAssetsInBackup(backup, assetDir)).toBe(1)
  contact('d@x.test')
  contact('e@x.test')
  return { backup, asset }
}

describe('backup and restore', () => {
  it('a backup is one self-contained file with the database and the images', () => {
    const { backup } = liveWithBackup()
    const info = inspectBackup(backup)
    expect(info).toMatchObject({ schemaVersion: LATEST, needsUpgrade: false, contacts: 3, groups: 1, campaigns: 1, activeCampaigns: 1, images: 1 })
  })

  it('restores on the next start, keeps a safety copy, brings back images and pauses running campaigns', () => {
    const { backup, asset } = liveWithBackup()
    closeDatabase()
    const file = asset.url.split('/').pop()!
    rmSync(join(assetDir, file)) // e.g. a new PC

    stageRestore(backup, dataDir)
    const r = applyPendingRestore(dataDir, dbFile, assetDir)!
    expect(r).toMatchObject({ ok: true, images: 1, pausedCampaigns: 1 })
    expect(existsSync(join(dataDir, 'restore-pending.db'))).toBe(false)
    expect(existsSync(join(assetDir, file))).toBe(true)

    // The safety copy holds the data from before the restore (5 contacts).
    const safety = new DatabaseSync(r.safetyCopy!, { readOnly: true })
    expect((safety.prepare('SELECT COUNT(*) AS n FROM contacts').get() as { n: number }).n).toBe(5)
    safety.close()

    openDatabase(dbFile)
    expect(count('contacts')).toBe(3)
    const camp = getDb().prepare('SELECT status, status_note FROM campaigns').get() as { status: string; status_note: string }
    expect(camp.status).toBe('paused')
    expect(camp.status_note).toMatch(/restoring a backup/)
    expect(getDb().prepare(`SELECT name FROM sqlite_master WHERE name = '_backup_assets'`).get()).toBeUndefined()

    expect(takeRestoreResult(dataDir)?.ok).toBe(true)
    expect(takeRestoreResult(dataDir)).toBeNull() // shown once
  })

  it('does nothing when no restore is pending', () => {
    expect(applyPendingRestore(dataDir, dbFile, assetDir)).toBeNull()
  })

  it('upgrades a backup made by an older version', () => {
    const old = join(dir, 'old.db')
    const db = new DatabaseSync(old)
    db.exec(migrations[0].sql)
    db.exec(`INSERT INTO contacts (email) VALUES ('old@x.test')`)
    db.exec('PRAGMA user_version = 1')
    db.close()
    expect(inspectBackup(old)).toMatchObject({ schemaVersion: 1, needsUpgrade: true, contacts: 1 })
    stageRestore(old, dataDir)
    expect(applyPendingRestore(dataDir, dbFile, assetDir)?.ok).toBe(true)
    openDatabase(dbFile)
    expect(getSchemaVersion()).toBe(LATEST)
    expect(count('contacts')).toBe(1)
  })

  it('rejects files that are not backups, newer versions and damaged files', () => {
    const txt = join(dir, 'notes.db')
    writeFileSync(txt, 'hello, not a database at all')
    expect(() => inspectBackup(txt)).toThrow(/not a Mail Studio Pro backup/)

    const other = join(dir, 'other.db')
    const o = new DatabaseSync(other)
    o.exec('CREATE TABLE things (id INTEGER)')
    o.close()
    expect(() => inspectBackup(other)).toThrow(/expected tables are missing/)

    const newer = join(dir, 'newer.db')
    const nb = new DatabaseSync(newer)
    nb.exec(migrations.map((m) => m.sql).join('\n'))
    nb.exec(`PRAGMA user_version = ${LATEST + 5}`)
    nb.close()
    expect(() => inspectBackup(newer)).toThrow(/newer version/)

    expect(() => inspectBackup(join(dir, 'missing.db'))).toThrow(/does not exist/)
  })

  it('keeps the current data if the staged file turns out to be broken', () => {
    openDatabase(dbFile)
    contact('keep@x.test')
    closeDatabase()
    writeFileSync(join(dataDir, 'restore-pending.db'), Buffer.alloc(4096, 7))
    const r = applyPendingRestore(dataDir, dbFile, assetDir)!
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/current data was kept/)
    expect(existsSync(join(dataDir, 'restore-pending.db'))).toBe(false)
    openDatabase(dbFile)
    expect(count('contacts')).toBe(1)
  })

  it('keeps only the five newest safety copies', () => {
    for (let i = 0; i < 7; i++) writeFileSync(join(dataDir, `before-restore-2026-01-0${i + 1}-00-00-00.db`), 'x')
    const { backup } = liveWithBackup()
    closeDatabase()
    stageRestore(backup, dataDir)
    applyPendingRestore(dataDir, dbFile, assetDir)
    const copies = readdirSync(dataDir).filter((f) => f.startsWith('before-restore-'))
    expect(copies).toHaveLength(5)
    expect(copies).not.toContain('before-restore-2026-01-01-00-00-00.db')
  })
})
