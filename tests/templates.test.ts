import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-tpl-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import {
  checkTemplate,
  contactMergeValues,
  findMergeTags,
  renderMergeTags,
  type TemplateSaveInput
} from '@shared/templates'
import { getDb, openDatabase } from '../src/main/db/database'
import { sanitizeEmailHtml } from '../src/main/templates/sanitize'
import {
  embedAssetsAsDataUris,
  inlineAssetsForSending,
  listAssets,
  resolveAssetPath,
  saveAsset,
  setAssetDir,
  sniffImage
} from '../src/main/templates/assets'
import {
  createTemplate,
  deleteTemplate,
  duplicateTemplate,
  getTemplate,
  listTemplates,
  renameTemplate,
  updateTemplate
} from '../src/main/templates/repository'

beforeEach(() => {
  openDatabase(':memory:')
  setAssetDir(join(tmp, 'assets'))
})

// 1x1 transparent PNG
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'))

describe('personalisation', () => {
  const contact = { email: 'ana@example.com', firstName: 'Ana', lastName: '', company: null, customFields: { Plan: 'Gold' } }
  const values = contactMergeValues(contact, { unsubscribe_url: 'https://u.example/x?e=1&t=2' })

  it('replaces tags, uses fallbacks for empty values, and supports custom fields', () => {
    const out = renderMergeTags('Hi {{first_name}} {{ last_name | Friend }} from {{company|your team}} on {{plan}}', values, 'text')
    expect(out).toBe('Hi Ana Friend from your team on Gold')
  })
  it('accepts quoted fallbacks and entity-encoded fallbacks produced by editors', () => {
    expect(renderMergeTags('{{company|"Acme & Co"}}', values, 'text')).toBe('Acme & Co')
    expect(renderMergeTags('{{company|Acme &amp; Co}}', values, 'html')).toBe('Acme &amp; Co')
  })
  it('escapes contact data in HTML so it cannot inject markup', () => {
    const evil = contactMergeValues({ email: 'x@example.com', firstName: '<img src=x onerror=alert(1)>' })
    expect(renderMergeTags('<p>{{first_name}}</p>', evil, 'html')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>')
    expect(renderMergeTags('<a href="{{unsubscribe_url}}">', values, 'html')).toBe('<a href="https://u.example/x?e=1&amp;t=2">')
  })
  it('unknown tags become their fallback or empty; other braces are left alone', () => {
    expect(renderMergeTags('[{{nope}}][{{nope|x}}] {not a tag} {{ 1bad }}', values, 'text')).toBe('[][x] {not a tag} {{ 1bad }}')
  })
  it('lists tags used', () => {
    expect(findMergeTags('{{First_Name}} {{email|x}} {{first_name}}').sort()).toEqual(['email', 'first_name'])
  })
})

describe('checkTemplate', () => {
  it('requires an unsubscribe link', () => {
    expect(checkTemplate('<p>Hi</p>', 'S').some((i) => i.level === 'error' && /unsubscribe/.test(i.message))).toBe(true)
    expect(checkTemplate('<a href="{{unsubscribe_url}}">x</a>', 'S').filter((i) => i.level === 'error')).toEqual([])
  })
  it('warns about unknown tags, Gmail clipping, http images and missing alt', () => {
    const big = '<a href="{{unsubscribe_url}}">u</a>' + 'x'.repeat(110 * 1024)
    const msgs = (h: string, keys: string[] = []) => checkTemplate(h, 'S', keys).map((i) => i.message).join('\n')
    expect(msgs('{{unsubscribe_url}} {{shoe_size}}')).toMatch(/shoe_size/)
    expect(msgs('{{unsubscribe_url}} {{shoe_size}}', ['shoe_size'])).not.toMatch(/shoe_size/)
    expect(msgs(big)).toMatch(/Gmail clips/)
    expect(msgs('{{unsubscribe_url}}<img src="http://x/a.png" alt="a">')).toMatch(/https/)
    expect(msgs('{{unsubscribe_url}}<img src="https://x/a.png">')).toMatch(/alt text/)
  })
})

describe('sanitizeEmailHtml', () => {
  it('removes scripts, event handlers, javascript: URLs, iframes and meta refresh but keeps layout', () => {
    const dirty = `<html><head><meta http-equiv="refresh" content="0;url=x"><style>.a{color:red}</style><script>alert(1)</script></head>
      <body><table><tr><td class="a" onclick="x()" style="padding:4px"><a href="javascript:alert(1)">l</a>
      <img src="https://x/y.png" onerror='z()' alt="y"><iframe src="https://evil"></iframe><script src="e.js"/></td></tr></table></body></html>`
    const clean = sanitizeEmailHtml(dirty)
    expect(clean).not.toMatch(/script|onclick|onerror|javascript:|iframe|refresh/i)
    expect(clean).toMatch(/<style>\.a\{color:red\}<\/style>/)
    expect(clean).toMatch(/<td class="a" style="padding:4px">/)
    expect(clean).toMatch(/<img src="https:\/\/x\/y.png" alt="y">/)
  })
})

describe('template assets', () => {
  it('stores images by content hash and rejects non-images and SVG', () => {
    const a = saveAsset('logo.png', PNG)
    expect(a.url).toMatch(/^msp-asset:\/\/img\/[a-f0-9]{32}\.png$/)
    expect(saveAsset('again.png', PNG).id).toBe(a.id) // de-duplicated
    expect(listAssets()).toHaveLength(1)
    expect(() => saveAsset('x.svg', new TextEncoder().encode('<svg/>'))).toThrow(/PNG, JPEG/)
    expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(readdirSync(join(tmp, 'assets')).length).toBeGreaterThanOrEqual(1)
  })
  it('blocks path traversal', () => {
    expect(resolveAssetPath('../../etc/passwd')).toBeNull()
    expect(resolveAssetPath('..\\x.png')).toBeNull()
  })
  it('converts local images to CID attachments for sending and data URIs for export', () => {
    const a = saveAsset('logo.png', PNG)
    const html = `<img src="${a.url}"><img src="${a.url}"><img src="https://cdn.example/x.png">`
    const sent = inlineAssetsForSending(html)
    expect(sent.attachments).toHaveLength(1)
    expect(sent.html).toMatch(/src="cid:[a-f0-9]{32}@mailstudiopro"/)
    expect(sent.html).toContain('https://cdn.example/x.png')
    expect(embedAssetsAsDataUris(html)).toMatch(/src="data:image\/png;base64,iVBOR/)
  })
})

describe('template repository', () => {
  const input = (o: Partial<TemplateSaveInput> = {}): TemplateSaveInput => ({
    name: 'Newsletter',
    editorType: 'designer',
    subject: 'Hello {{first_name|there}}',
    preheader: 'News',
    html: '<p>Hi</p><script>x</script>',
    mjml: '<mjml><mj-body></mj-body></mjml>',
    projectJson: '{"pages":[]}',
    ...o
  })
  it('migrates to v4', () => {
    expect((getDb().prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(4)
  })
  it('creates (sanitised), updates, renames, duplicates with unique names, deletes', () => {
    const t = createTemplate(input())
    expect(t.html).toBe('<p>Hi</p>')
    expect(t.sizeBytes).toBe(9)
    expect(updateTemplate(t.id, input({ html: '<p>v2</p>' })).html).toBe('<p>v2</p>')
    expect(() => updateTemplate(t.id, input({ editorType: 'html' }))).toThrow(/cannot change/)
    expect(renameTemplate(t.id, 'Monthly').name).toBe('Monthly')
    expect(duplicateTemplate(t.id).name).toBe('Monthly (copy)')
    expect(duplicateTemplate(t.id).name).toBe('Monthly (copy 2)')
    expect(listTemplates()).toHaveLength(3)
    deleteTemplate(t.id)
    expect(() => getTemplate(t.id)).toThrow(/not found/)
  })
  it('validates names and design JSON', () => {
    expect(() => createTemplate(input({ name: '  ' }))).toThrow(/name/)
    expect(() => createTemplate(input({ projectJson: '{broken' }))).toThrow(/corrupted/)
  })
})
