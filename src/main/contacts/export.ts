import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import Papa from 'papaparse'
import type { ContactQuery } from '@shared/contacts'
import { listContacts, listFieldDefs, listGroups } from './repository'

/** Writes every contact matching the query to a UTF-8 CSV (with BOM so Excel reads accents). */
export async function exportContactsCsv(query: ContactQuery, path: string): Promise<number> {
  const defs = listFieldDefs()
  const groupNames = new Map(listGroups().map((g) => [g.id, g.name]))
  const out = createWriteStream(path, { encoding: 'utf8' })
  const write = async (s: string) => {
    if (!out.write(s)) await once(out, 'drain')
  }
  const header = [
    'Email',
    'First name',
    'Last name',
    'Company',
    'Phone',
    'Country',
    'Subscription status',
    'Suppressed',
    'Consent source',
    'Consent date',
    'Groups',
    'Created',
    ...defs.map((d) => d.label)
  ]
  await write('﻿' + Papa.unparse([header]) + '\r\n')
  let page = 1
  let written = 0
  for (;;) {
    const res = listContacts({ ...query, page, pageSize: 500, sort: query.sort ?? 'created_asc' })
    if (res.rows.length === 0) break
    const data = res.rows.map((c) => [
      c.email,
      c.firstName ?? '',
      c.lastName ?? '',
      c.company ?? '',
      c.phone ?? '',
      c.country ?? '',
      c.subscriptionStatus,
      c.suppressed ?? '',
      c.consentSource ?? '',
      c.consentDate ?? '',
      c.groupIds.map((g) => groupNames.get(g) ?? '').filter(Boolean).join('; '),
      c.createdAt,
      ...defs.map((d) => c.customFields[d.key] ?? '')
    ])
    await write(Papa.unparse(data, { header: false }) + '\r\n')
    written += data.length
    if (page * 500 >= res.total) break
    page++
  }
  out.end()
  await once(out, 'finish')
  return written
}
