import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'

const tmp = mkdtempSync(join(tmpdir(), 'msp-import-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import type { ImportOptions } from '@shared/contacts'
import { getDb, openDatabase } from '../src/main/db/database'
import { guessMapping, mappingProblems, normaliseRow, parseDate, parseStatus, splitFullName } from '../src/main/contacts/import/mapping'
import { detectEncoding, readPreview } from '../src/main/contacts/import/parse'
import { previewImport, runImport } from '../src/main/contacts/import/run'
import { addSuppression, createContact, listContacts, listGroups } from '../src/main/contacts/repository'

beforeEach(() => openDatabase(':memory:'))

const file = (name: string, content: string | Buffer) => {
  const p = join(tmp, name)
  writeFileSync(p, content)
  return p
}

const opts = (o: Partial<ImportOptions> = {}): ImportOptions => ({
  mapping: [],
  duplicateMode: 'skip',
  defaultStatus: 'subscribed',
  consentSource: 'Website signup form',
  consentDate: '2026-01-15',
  dateFormat: 'dmy',
  groupId: null,
  newGroupName: '',
  permissionConfirmed: true,
  ...o
})

async function importFile(path: string, o: Partial<ImportOptions> = {}) {
  const p = await previewImport(path)
  return runImport(p.token, opts({ mapping: p.suggestedMapping, ...o }), () => undefined)
}

describe('mapping helpers', () => {
  it('guesses common headers', () => {
    expect(guessMapping(['E-mail Address', 'First Name', 'Surname', 'Organisation', 'Mobile', 'Country', 'Opt-in', 'Notes'])).toEqual([
      'email', 'first_name', 'last_name', 'company', 'phone', 'country', 'subscription_status', 'ignore'
    ])
    expect(guessMapping(['Name', 'Email'])).toEqual(['full_name', 'email'])
  })
  it('flags mapping problems', () => {
    expect(mappingProblems(['first_name'])[0]).toMatch(/email/)
    expect(mappingProblems(['email', 'email'])[0]).toMatch(/More than one/)
    expect(mappingProblems(['email', 'full_name', 'first_name'])[0]).toMatch(/Full name/)
  })
  it('parses statuses and dates', () => {
    expect(parseStatus('Yes')).toBe('subscribed')
    expect(parseStatus('opt-out')).toBe('unsubscribed')
    expect(parseStatus('whatever')).toBeNull()
    expect(parseDate('2025-03-04', 'mdy')).toBe('2025-03-04')
    expect(parseDate('04/03/2025', 'dmy')).toBe('2025-03-04')
    expect(parseDate('04/03/2025', 'mdy')).toBe('2025-04-03')
    expect(parseDate('31/02/2025', 'dmy')).toBeNull()
    expect(parseDate('1/2/25', 'dmy')).toBe('2025-02-01')
  })
  it('splits names and normalises rows', () => {
    expect(splitFullName('Mary Ann  Smith')).toEqual({ first: 'Mary Ann', last: 'Smith' })
    const r = normaliseRow([' <Bob@Example.COM> ', 'Bob Jones'], ['email', 'full_name'], { dateFormat: 'dmy' })
    expect(r).toMatchObject({ ok: true, contact: { email: 'bob@example.com', firstName: 'Bob', lastName: 'Jones' } })
    expect(normaliseRow(['not an email'], ['email'], { dateFormat: 'dmy' })).toMatchObject({ ok: false })
    expect(normaliseRow(['', ' '], ['email', 'first_name'], { dateFormat: 'dmy' })).toEqual({ ok: 'empty' })
  })
})

describe('file parsing', () => {
  it('reads UTF-8 with BOM, semicolons and quoted commas', async () => {
    const p = file('semi.csv', '﻿Email;Name;Company\r\na@example.com;"Zoë, Jr";"Acme; Ltd"\r\n')
    const pv = await readPreview(p)
    expect(pv.headers).toEqual(['Email', 'Name', 'Company'])
    expect(pv.sampleRows[0]).toEqual(['a@example.com', 'Zoë, Jr', 'Acme; Ltd'])
  })
  it('reads Windows-1252 (Latin-1) files', async () => {
    const p = file('latin1.csv', Buffer.from('Email,First name\na@example.com,Ren\xe9\n', 'latin1'))
    expect(detectEncoding(p)).toBe('latin1')
    expect((await readPreview(p)).sampleRows[0][1]).toBe('René')
  })
  it('reads Excel "Unicode text" (UTF-16 LE, tab separated)', async () => {
    const p = file('u16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Email\tName\r\nb@example.com\tJosé\r\n', 'utf16le')]))
    expect(detectEncoding(p)).toBe('utf16le')
    const pv = await readPreview(p)
    expect(pv.headers).toEqual(['Email', 'Name'])
    expect(pv.sampleRows[0]).toEqual(['b@example.com', 'José'])
  })
  it('names blank and repeated headers', async () => {
    const pv = await readPreview(file('h.csv', 'Email,,Email\nx@example.com,1,2\n'))
    expect(pv.headers).toEqual(['Email', 'Column 2', 'Email (2)'])
  })
  it('reads XLSX: dates, rich text, hyperlinks, formulas, numbers', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Contacts')
    ws.addRow(['Email', 'First name', 'Consent date', 'Company', 'Phone'])
    ws.addRow([{ text: 'link@example.com', hyperlink: 'mailto:link@example.com' }, { richText: [{ text: 'Ri' }, { text: 'ch' }] }, new Date(Date.UTC(2025, 2, 4)), { formula: '"Ac"&"me"', result: 'Acme' }, 447700900123])
    ws.addRow([])
    ws.addRow(['second@example.com', 'Sam', '05/06/2024', 'Beta', ''])
    const p = join(tmp, 'contacts.xlsx')
    await wb.xlsx.writeFile(p)
    const pv = await readPreview(p)
    expect(pv.kind).toBe('xlsx')
    expect(pv.sampleRows).toEqual([
      ['link@example.com', 'Rich', '2025-03-04', 'Acme', '447700900123'],
      ['second@example.com', 'Sam', '05/06/2024', 'Beta', '']
    ])
  })
  it('rejects .xls and corrupt .xlsx with a clear message', async () => {
    await expect(readPreview(file('old.xls', 'x'))).rejects.toThrow(/save it as \.xlsx/)
    await expect(readPreview(file('bad.xlsx', 'not a zip'))).rejects.toThrow(/not a valid \.xlsx/)
  })
})

describe('runImport', () => {
  it('imports, validates, de-duplicates within the file and records consent', async () => {
    const p = file(
      'basic.csv',
      'Email,First Name,Last Name,Company\n' +
        'one@example.com,One,A,Acme\n' +
        'bad-email,Two,B,\n' +
        'ONE@example.com,Dup,C,\n' +
        ',,,\n' +
        ',No,Email,\n' +
        'two@example.com,Two,B,Beta\n'
    )
    const s = await importFile(p, { newGroupName: 'Spring list' })
    expect(s).toMatchObject({ totalRows: 5, created: 2, invalid: 2, duplicatesInFile: 1, emptyRows: 1, addedToGroup: 2 })
    expect(s.issues.map((i) => i.row)).toEqual([3, 4, 6]) // blank row 5 still counts toward numbering
    const all = listContacts({ sort: 'email' }).rows
    expect(all.map((c) => c.email)).toEqual(['one@example.com', 'two@example.com'])
    expect(all[0]).toMatchObject({ firstName: 'One', subscriptionStatus: 'subscribed', consentSource: 'Website signup form', consentDate: '2026-01-15' })
    expect(listGroups()[0]).toMatchObject({ name: 'Spring list', members: 2, sendable: 2 })
  })

  it('duplicate modes: skip, fill_empty, update', async () => {
    createContact({ email: 'x@example.com', firstName: 'Old', lastName: '', company: 'KeepCo', phone: '', country: '', customFields: {}, subscriptionStatus: 'subscribed', consentSource: 'Manual', consentDate: '', groupIds: [] })
    const p = file('dup.csv', 'Email,First Name,Company,Country\nx@example.com,New,NewCo,UK\n')
    expect((await importFile(p, { duplicateMode: 'skip' })).skippedExisting).toBe(1)
    expect(listContacts().rows[0]).toMatchObject({ firstName: 'Old', company: 'KeepCo', country: null })
    expect((await importFile(p, { duplicateMode: 'fill_empty' })).updated).toBe(1)
    expect(listContacts().rows[0]).toMatchObject({ firstName: 'Old', company: 'KeepCo', country: 'UK' })
    await importFile(p, { duplicateMode: 'update' })
    expect(listContacts().rows[0]).toMatchObject({ firstName: 'New', company: 'NewCo', country: 'UK', consentSource: 'Manual' })
  })

  it('never re-subscribes suppressed or opted-out addresses', async () => {
    addSuppression(['gone@example.com'], 'unsubscribed', 'test')
    createContact({ email: 'out@example.com', firstName: '', lastName: '', company: '', phone: '', country: '', customFields: {}, subscriptionStatus: 'unsubscribed', consentSource: '', consentDate: '', groupIds: [] })
    const p = file('optout.csv', 'Email,Status\ngone@example.com,yes\nout@example.com,subscribed\nnew@example.com,no\n')
    const s = await importFile(p, { duplicateMode: 'update' })
    expect(s.suppressed).toBe(2)
    const byEmail = Object.fromEntries(listContacts().rows.map((c) => [c.email, c]))
    expect(byEmail['gone@example.com'].subscriptionStatus).toBe('unsubscribed')
    expect(byEmail['out@example.com'].subscriptionStatus).toBe('unsubscribed')
    expect(byEmail['new@example.com']).toMatchObject({ subscriptionStatus: 'unsubscribed', suppressed: 'unsubscribed' })
    expect(listContacts({ status: 'sendable' }).total).toBe(0)
  })

  it('stores custom fields and refuses to run without permission confirmation', async () => {
    const p = file('custom.csv', 'Email,Plan,Notes\nc@example.com,Gold,hello\n')
    const pv = await previewImport(p)
    await expect(runImport(pv.token, opts({ mapping: ['email', 'custom:plan', 'ignore'], permissionConfirmed: false }), () => undefined)).rejects.toThrow(/permission/)
    await runImport(pv.token, opts({ mapping: ['email', 'custom:plan', 'ignore'] }), () => undefined)
    expect(listContacts().rows[0].customFields).toEqual({ plan: 'Gold' })
    expect(getDb().prepare('SELECT key FROM custom_field_defs').all()).toEqual([{ key: 'plan' }])
  })

  it('imports 100,000 rows in batches with progress', async () => {
    const lines = ['Email,First name,Company']
    for (let i = 0; i < 100_000; i++) lines.push(`person${i}@example.com,Name${i},Company ${i % 50}`)
    lines.push('person5@example.com,Dup,X') // one duplicate
    const p = file('big.csv', lines.join('\n'))
    let progressEvents = 0
    const pv = await previewImport(p)
    const t = Date.now()
    const s = await runImport(pv.token, opts({ mapping: pv.suggestedMapping }), () => progressEvents++)
    const ms = Date.now() - t
    expect(s).toMatchObject({ created: 100_000, duplicatesInFile: 1, invalid: 0 })
    expect(progressEvents).toBeGreaterThan(150)
    expect(listContacts({ search: 'name99999' }).total).toBe(1)
    console.log(`100k-row CSV import: ${ms} ms`)
    expect(ms).toBeLessThan(60_000)
  }, 120_000)
})
