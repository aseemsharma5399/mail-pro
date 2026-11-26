import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'msp-camp-'))
vi.mock('electron', () => ({ app: { getPath: () => tmp } }))

import { emptyAccountInput } from '@shared/smtp'
import { getDb, openDatabase } from '../src/main/db/database'
import { setSecretCodec } from '../src/main/smtp/secrets'
import { createAccount } from '../src/main/smtp/accounts'
import { addSuppression, createContact, createGroup } from '../src/main/contacts/repository'
import { createTemplate, updateTemplate } from '../src/main/templates/repository'
import { saveAsset, setAssetDir } from '../src/main/templates/assets'
import { setSetting } from '../src/main/services/settings'
import { htmlToText } from '../src/main/campaigns/text'
import { buildMessage, headerSafe, unsubscribeFor } from '../src/main/campaigns/message'
import {
  audienceFor,
  cancel,
  createDraft,
  deleteCampaign,
  duplicateCampaign,
  estimateCapacity,
  getCampaign,
  launch,
  pause,
  resume,
  review,
  sendCampaignTest,
  updateDraft
} from '../src/main/campaigns/service'
import { startTestSmtp, TEST_PASS, TEST_USER, type TestSmtp } from './helpers/smtpServer'

setSecretCodec({ encrypt: (p) => 'e:' + Buffer.from(p).toString('base64'), decrypt: (s) => Buffer.from(s.slice(2), 'base64').toString() })
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'))
const settings = { unsubscribeMethod: 'mailto' as const, unsubscribeEmail: '', unsubscribeUrl: '', companyAddress: '1 High St' }

let smtp: TestSmtp
beforeAll(async () => {
  smtp = await startTestSmtp()
})
afterAll(() => smtp.close())
beforeEach(() => {
  openDatabase(':memory:')
  setAssetDir(join(tmp, 'assets'))
})

describe('htmlToText', () => {
  it('keeps readable text, link targets and alt text; drops head, hidden preheader and comments', () => {
    const t = htmlToText(
      `<html><head><style>p{}</style><title>x</title></head><body><div style="display:none;max-height:0">PREHEADER</div>
       <!--[if mso]><table><![endif]--><h1>Hello&nbsp;Ana</h1><p>Line one<br>Line two</p>
       <p><a href="https://example.com/x?a=1&amp;b=2">Read more</a> · <a href="https://example.com">https://example.com</a></p>
       <img src="cid:x" alt="Logo"><ul><li>One</li><li>Two</li></ul><p>&copy; 2026 &amp; co</p></body></html>`
    )
    expect(t).not.toMatch(/PREHEADER|mso|p\{\}/)
    expect(t).toMatch(/^Hello Ana\n\nLine one\nLine two/)
    expect(t).toContain('Read more (https://example.com/x?a=1&b=2)')
    expect(t).toContain('· https://example.com')
    expect(t).toContain('Logo')
    expect(t).toContain('• One')
    expect(t).toContain('© 2026 & co')
  })
})

describe('buildMessage', () => {
  const content = {
    campaignId: 7,
    subject: 'Hi {{first_name|there}}\r\nBcc: evil@x.com',
    preheader: 'For {{company|you}}',
    html: '<html><body><p>Hello {{first_name|friend}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a> {{company_address}}</body></html>',
    senderName: 'Acme\nNews',
    fromEmail: 'news@acme.test',
    replyTo: ''
  }
  it('personalises, escapes, blocks header injection and adds List-Unsubscribe (mailto)', () => {
    const { mail } = buildMessage(content, { id: 3, email: 'ana@x.test', firstName: '<b>Ana</b>', lastName: 'Silva' }, settings)
    expect(mail.subject).toBe('Hi <b>Ana</b> Bcc: evil@x.com') // one line, no header break
    expect(mail.from).toEqual({ name: 'Acme News', address: 'news@acme.test' })
    expect(mail.to).toEqual({ name: '<b>Ana</b> Silva', address: 'ana@x.test' })
    expect(String(mail.html)).toContain('Hello &lt;b&gt;Ana&lt;/b&gt;')
    expect(String(mail.html)).toContain('href="mailto:news@acme.test?subject=Unsubscribe&amp;body=')
    expect(String(mail.html)).toContain('1 High St')
    expect(String(mail.html)).toMatch(/display:none[^>]*>For you/)
    expect(mail.text).toContain('Hello <b>Ana</b>')
    expect(mail.text).not.toContain('For you')
    expect(mail.headers).toEqual({ 'List-Unsubscribe': expect.stringMatching(/^<mailto:news@acme\.test\?subject=Unsubscribe/) })
  })
  it('uses an https unsubscribe page with one-click, falling back to mailto in the header', () => {
    const u = unsubscribeFor({ email: 'a+b@x.test', id: 9 }, { ...settings, unsubscribeMethod: 'url', unsubscribeUrl: 'https://acme.test/u?e={{email}}&c={{campaign_id}}' }, 7, 'news@acme.test')
    expect(u.link).toBe('https://acme.test/u?e=a%2Bb%40x.test&c=7')
    expect(u.header).toMatch(/^<https:\/\/acme\.test\/u\?e=a%2Bb%40x\.test&c=7>, <mailto:/)
    expect(u.oneClick).toBe(true)
    expect(unsubscribeFor({ email: 'a@x.test' }, { ...settings, unsubscribeMethod: 'url', unsubscribeUrl: 'http://acme.test/u' }, 1, 'n@x').oneClick).toBe(false)
  })
  it('attaches local images inline by CID', () => {
    const a = saveAsset('logo.png', PNG)
    const { mail } = buildMessage({ ...content, html: `<img src="${a.url}" alt="Logo">{{unsubscribe_url}}` }, { email: 'a@x.test' }, settings)
    expect(String(mail.html)).toMatch(/src="cid:[a-f0-9]{32}@mailstudiopro"/)
    expect(mail.attachments).toHaveLength(1)
    expect(headerSafe('a\r\nb')).toBe('a b')
  })
})

function setup() {
  const acc = createAccount({ ...emptyAccountInput('custom'), name: 'Local', senderName: 'Acme', senderEmail: TEST_USER, host: '127.0.0.1', port: smtp.port, username: TEST_USER, password: TEST_PASS, allowSelfSigned: true, hourlyLimit: 50, dailyLimit: 200 })
  const g = createGroup('Newsletter')
  const base = { lastName: '', company: '', phone: '', country: '', customFields: {}, consentSource: 'Form', consentDate: '', groupIds: [g.id] }
  createContact({ ...base, email: 'ana@x.test', firstName: 'Ana', subscriptionStatus: 'subscribed' })
  createContact({ ...base, email: 'bo@x.test', firstName: 'Bo', subscriptionStatus: 'subscribed' })
  createContact({ ...base, email: 'cy@x.test', firstName: 'Cy', subscriptionStatus: 'pending' })
  createContact({ ...base, email: 'di@x.test', firstName: 'Di', subscriptionStatus: 'unsubscribed' })
  createContact({ ...base, email: 'ed@x.test', firstName: 'Ed', subscriptionStatus: 'subscribed' })
  addSuppression(['ed@x.test'], 'bounced', 'test')
  const asset = saveAsset('logo.png', PNG)
  const t = createTemplate({ name: 'T', editorType: 'html', subject: 'Hello {{first_name|there}}', preheader: 'Pre', mjml: null, projectJson: null,
    html: `<html><body><img src="${asset.url}" alt="Logo"><p>Hi {{first_name|there}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a></body></html>` })
  return { acc, g, t }
}

describe('campaign lifecycle', () => {
  it('counts the audience and its exclusions', () => {
    const { g } = setup()
    expect(audienceFor(g.id)).toEqual({ groupId: g.id, members: 5, sendable: 2, excluded: { unsubscribed: 1, bounced: 1, complained: 0, pending: 1, suppressed: 0 } })
  })

  it('creates drafts with defaults and lists launch problems until complete', () => {
    const { acc, g, t } = setup()
    setSetting('defaultTemplateId', t.id)
    const c = createDraft('Spring')
    expect(c).toMatchObject({ status: 'draft', templateId: t.id, subject: 'Hello {{first_name|there}}', senderEmail: TEST_USER, strategy: 'single' })
    expect(c.config.accountIds).toEqual([acc.id])
    expect(review(c.id).problems.join()).toMatch(/Choose who receives/)
    updateDraft(c.id, { groupId: g.id })
    const r = review(c.id)
    expect(r.problems).toEqual([])
    expect(r.warnings.join()).toMatch(/No test email/)
    expect(r.audience?.sendable).toBe(2)
    expect(() => updateDraft(c.id, { ratePerHour: 0 })).toThrow(/rate/)
  })

  it('sends a real test email through the selected account', async () => {
    const { g, t } = setup()
    const c = updateDraft(createDraft('Spring').id, { groupId: g.id, templateId: t.id, subject: 'Hello {{first_name|there}}' })
    const before = smtp.messages.length
    const res = await sendCampaignTest(c.id, 'ana@x.test')
    expect(res.ok).toBe(true)
    // Undo quoted-printable soft breaks and header folding before matching.
    const raw = smtp.messages[before].raw.replace(/=\r\n/g, '').replace(/\r\n[ \t]+/g, ' ')
    expect(raw).toMatch(/Subject: \[TEST\] Hello Ana/)
    expect(raw).toMatch(/List-Unsubscribe: <mailto:sender@example\.test\?subject=Unsubscribe/)
    expect(raw).toMatch(/Content-Type: multipart\/alternative|multipart\/related/)
    expect(raw).toMatch(/Content-Type: text\/plain/)
    expect(raw).toMatch(/Content-ID: <[a-f0-9]{32}@mailstudiopro>/)
    expect(getCampaign(c.id).testRecipient).toBe('ana@x.test')
    await expect(sendCampaignTest(c.id, 'nope')).rejects.toThrow(/valid email/)
  })

  it('launch snapshots content and only queues sendable contacts; later edits do not change it', () => {
    const { g, t } = setup()
    const c = updateDraft(createDraft('Spring').id, { groupId: g.id, templateId: t.id })
    const l = launch(c.id)
    expect(l).toMatchObject({ status: 'scheduled', totalRecipients: 2, excludedRecipients: 3 })
    expect(l.progress.pending).toBe(2)
    const q = getDb().prepare('SELECT recipient_email FROM send_queue WHERE campaign_id = ? ORDER BY recipient_email').all(c.id)
    expect(q).toEqual([{ recipient_email: 'ana@x.test' }, { recipient_email: 'bo@x.test' }])
    updateTemplate(t.id, { name: 'T', editorType: 'html', subject: 'x', preheader: '', mjml: null, projectJson: null, html: '<p>changed</p>' })
    const snap = getDb().prepare('SELECT html_snapshot FROM campaigns WHERE id = ?').get(c.id) as { html_snapshot: string }
    expect(snap.html_snapshot).toContain('Hi {{first_name|there}}')
    expect(() => updateDraft(c.id, { name: 'x' })).toThrow(/cannot be edited/)
    expect(() => launch(c.id)).toThrow()
  })

  it('pause, resume, cancel and delete follow the allowed transitions', () => {
    const { g, t } = setup()
    const c = updateDraft(createDraft('Spring').id, { groupId: g.id, templateId: t.id })
    expect(() => pause(c.id)).toThrow(/draft campaign cannot be paused/)
    launch(c.id)
    expect(pause(c.id).status).toBe('paused')
    expect(resume(c.id).status).toBe('scheduled')
    expect(() => deleteCampaign(c.id)).toThrow(/cannot be deleted/)
    const x = cancel(c.id)
    expect(x.status).toBe('cancelled')
    expect(x.progress).toMatchObject({ pending: 0, cancelled: 2 })
    const d = duplicateCampaign(c.id)
    expect(d).toMatchObject({ status: 'draft', name: 'Spring (copy)', groupId: g.id, templateId: t.id })
    deleteCampaign(c.id)
    expect(() => getCampaign(c.id)).toThrow(/not found/)
  })

  it('refuses schedules in the past and estimates capacity', () => {
    const { g, t } = setup()
    const c = updateDraft(createDraft('Spring').id, { groupId: g.id, templateId: t.id, scheduledAt: new Date(Date.now() - 3600_000).toISOString() })
    expect(review(c.id).problems.join()).toMatch(/in the past/)
    const acc = [{ id: 1, name: 'a', senderEmail: 'a', status: 'active', hourlyLimit: 100, dailyLimit: 500, weight: 1, usedToday: 100 },
      { id: 2, name: 'b', senderEmail: 'b', status: 'active', hourlyLimit: 50, dailyLimit: 300, weight: 1, usedToday: 0 }]
    expect(estimateCapacity(1000, 120, acc)).toEqual({ effectivePerHour: 120, remainingToday: 700, estimatedHours: 1000 / 120, spansMultipleDays: true })
    expect(estimateCapacity(100, null, acc).effectivePerHour).toBe(150)
    expect(estimateCapacity(100, null, [{ ...acc[0], hourlyLimit: null, dailyLimit: null }])).toMatchObject({ effectivePerHour: null, remainingToday: null })
  })
})
