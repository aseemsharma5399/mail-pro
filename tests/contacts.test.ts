import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-contacts-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import type { ContactInput } from '@shared/contacts'
import { getDb, openDatabase } from '../src/main/db/database'
import {
  addSuppression,
  bulkAction,
  ContactValidationError,
  contactStats,
  createContact,
  createGroup,
  deleteGroup,
  listContacts,
  listGroups,
  listSuppression,
  removeSuppression,
  updateContact,
  updateGroup
} from '../src/main/contacts/repository'
import { exportContactsCsv } from '../src/main/contacts/export'

beforeEach(() => openDatabase(':memory:'))

const input = (o: Partial<ContactInput> = {}): ContactInput => ({
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Silva',
  company: 'Acme',
  phone: '',
  country: 'Portugal',
  customFields: {},
  subscriptionStatus: 'subscribed',
  consentSource: 'Signup form',
  consentDate: '2026-02-01',
  groupIds: [],
  ...o
})

describe('contacts', () => {
  it('migrates to schema v3', () => {
    expect((getDb().prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(3)
  })

  it('creates with normalised email and rejects duplicates and bad input', () => {
    const c = createContact(input({ email: '  ANA@Example.com ' }))
    expect(c.email).toBe('ana@example.com')
    expect(() => createContact(input())).toThrow(ContactValidationError)
    try {
      createContact(input({ email: 'x', consentSource: '', consentDate: '2026-13-01' }))
    } catch (e) {
      expect(Object.keys((e as ContactValidationError).fields).sort()).toEqual(['consentDate', 'consentSource', 'email'])
    }
  })

  it('searches across name, email, company with multiple words; filters and sorts', () => {
    createContact(input())
    createContact(input({ email: 'bo@beta.io', firstName: 'Bo', lastName: 'Lind', company: 'Beta 100%', country: 'Sweden' }))
    createContact(input({ email: 'cy@gamma.io', firstName: 'Cy', lastName: 'Ng', company: '', subscriptionStatus: 'pending' }))
    expect(listContacts({ search: 'ana acme' }).total).toBe(1)
    expect(listContacts({ search: 'sweden' }).rows[0].email).toBe('bo@beta.io')
    expect(listContacts({ search: '100%' }).total).toBe(1) // LIKE wildcard escaped
    expect(listContacts({ search: '%' }).total).toBe(1)
    expect(listContacts({ status: 'pending' }).total).toBe(1)
    expect(listContacts({ status: 'sendable' }).total).toBe(2)
    expect(listContacts({ sort: 'name' }).rows.map((c) => c.lastName)).toEqual(['Lind', 'Ng', 'Silva'])
    const p = listContacts({ pageSize: 2, page: 2 })
    expect(p).toMatchObject({ total: 3, page: 2 })
    expect(p.rows).toHaveLength(1)
  })

  it('unsubscribing adds to the suppression list; re-subscribing removes it', () => {
    const c = createContact(input())
    updateContact(c.id, input({ subscriptionStatus: 'unsubscribed' }))
    expect(listSuppression().rows[0]).toMatchObject({ email: 'ana@example.com', reason: 'unsubscribed', hasContact: true })
    expect(listContacts({ status: 'suppressed' }).total).toBe(1)
    updateContact(c.id, input({ subscriptionStatus: 'subscribed' }))
    expect(listSuppression().total).toBe(0)
  })

  it('manual suppression marks matching contacts and handles invalid input', () => {
    createContact(input())
    const r = addSuppression(['ANA@example.com', 'ghost@example.com', 'nope', 'ghost@example.com'], 'manual', 'test')
    expect(r).toEqual({ added: 2, alreadyPresent: 0, invalid: ['nope'] })
    expect(listContacts().rows[0]).toMatchObject({ subscriptionStatus: 'unsubscribed', suppressed: 'manual' })
    expect(addSuppression(['ghost@example.com'], 'manual', 't').alreadyPresent).toBe(1)
    const ids = listSuppression().rows.map((s) => s.id)
    expect(removeSuppression(ids).removed).toBe(2)
    expect(listContacts().rows[0].subscriptionStatus).toBe('unsubscribed') // stays opted-out
  })

  it('groups: create, rename, membership, counts, delete keeping or removing contacts', () => {
    const g = createGroup('Newsletter')
    expect(() => createGroup('newsletter')).toThrow(/already exists/)
    const h = createGroup('VIP')
    const a = createContact(input({ groupIds: [g.id, h.id] }))
    const b = createContact(input({ email: 'b@example.com', groupIds: [g.id] }))
    createContact(input({ email: 'c@example.com', subscriptionStatus: 'unsubscribed', groupIds: [g.id] }))
    expect(listGroups().find((x) => x.id === g.id)).toMatchObject({ members: 3, sendable: 2 })
    expect(updateGroup(g.id, 'Monthly newsletter').name).toBe('Monthly newsletter')
    expect(listContacts({ groupId: h.id }).rows.map((c) => c.id)).toEqual([a.id])
    expect(bulkAction({ ids: [b.id] }, { kind: 'addToGroup', groupId: h.id }).affected).toBe(1)
    expect(bulkAction({ query: { groupId: h.id } }, { kind: 'removeFromGroup', groupId: h.id }).affected).toBe(2)
    expect(deleteGroup(h.id).deletedContacts).toBe(0)
    // a belongs to g too, so deleting g with contacts removes all 3 (none in other groups now)
    expect(deleteGroup(g.id, true).deletedContacts).toBe(3)
    expect(contactStats().total).toBe(0)
  })

  it('bulk unsubscribe and delete by query', () => {
    createContact(input())
    createContact(input({ email: 'b@example.com' }))
    expect(bulkAction({ query: { search: 'example' } }, { kind: 'unsubscribe' }).affected).toBe(2)
    expect(contactStats()).toMatchObject({ total: 2, unsubscribed: 2, suppressed: 2 })
    expect(bulkAction({ query: {} }, { kind: 'delete' }).affected).toBe(2)
  })

  it('exports matching contacts to CSV with custom fields and groups', async () => {
    const g = createGroup('Leads')
    createContact(input({ customFields: { Plan: 'Gold' }, groupIds: [g.id], firstName: 'Zoë, "Z"' }))
    const path = join(tmp, 'out.csv')
    expect(await exportContactsCsv({}, path)).toBe(1)
    const text = readFileSync(path, 'utf8')
    expect(text.charCodeAt(0)).toBe(0xfeff)
    expect(text).toContain('"Zoë, ""Z"""')
    expect(text).toMatch(/Plan/)
    expect(text).toMatch(/Gold/)
    expect(text).toMatch(/Leads/)
  })
})
