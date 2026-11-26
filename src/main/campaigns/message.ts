import type Mail from 'nodemailer/lib/mailer'
import { contactMergeValues, renderEmail, renderMergeTags, type ContactLike, type MergeValues } from '@shared/templates'
import { inlineAssetsForSending } from '../templates/assets'
import { htmlToText } from './text'

// Builds the exact message one contact receives. Pure apart from reading local
// image files for CID attachments, so it is shared by test emails (phase 5) and
// the sending queue (phase 6).

export interface SendSettings {
  unsubscribeMethod: 'mailto' | 'url'
  unsubscribeEmail: string
  unsubscribeUrl: string
  companyAddress: string
}

export interface CampaignContent {
  campaignId: number
  subject: string
  preheader: string
  html: string
  senderName: string
  /** Address used in From. */
  fromEmail: string
  replyTo: string
}

/** Removes CR/LF and control characters so values cannot inject extra headers. */
export const headerSafe = (s: string) => s.replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ').trim()

export interface Unsubscribe {
  /** What {{unsubscribe_url}} becomes in the body. */
  link: string
  /** List-Unsubscribe header value. */
  header: string
  /** RFC 8058 one-click: only for https URLs (your page must accept POST). */
  oneClick: boolean
}

export function unsubscribeFor(contact: { email: string; id?: number | null }, s: SendSettings, campaignId: number, fromEmail: string): Unsubscribe {
  const to = (s.unsubscribeEmail || fromEmail).trim()
  const mailto = `mailto:${to}?subject=${encodeURIComponent('Unsubscribe')}&body=${encodeURIComponent(`Please unsubscribe ${contact.email} (campaign ${campaignId}).`)}`
  if (s.unsubscribeMethod === 'url' && /^https?:\/\//i.test(s.unsubscribeUrl.trim())) {
    const url = s.unsubscribeUrl
      .trim()
      .replace(/\{\{\s*email\s*\}\}/gi, encodeURIComponent(contact.email))
      .replace(/\{\{\s*contact_id\s*\}\}/gi, String(contact.id ?? ''))
      .replace(/\{\{\s*campaign_id\s*\}\}/gi, String(campaignId))
    return { link: url, header: `<${url}>, <${mailto}>`, oneClick: url.toLowerCase().startsWith('https://') }
  }
  return { link: mailto, header: `<${mailto}>`, oneClick: false }
}

export interface BuiltMessage {
  mail: Mail.Options
  values: MergeValues
}

export function buildMessage(content: CampaignContent, contact: ContactLike & { id?: number | null }, s: SendSettings): BuiltMessage {
  const unsub = unsubscribeFor(contact, s, content.campaignId, content.fromEmail)
  const values = contactMergeValues(contact, {
    unsubscribe_url: unsub.link,
    sender_name: content.senderName,
    sender_email: content.fromEmail,
    company_address: s.companyAddress
  })
  const personalised = renderEmail(content.html, content.preheader, values)
  const { html, attachments } = inlineAssetsForSending(personalised)
  const textSource = renderMergeTags(content.html, values, 'html') // without the hidden preheader
  const name = headerSafe([contact.firstName, contact.lastName].filter(Boolean).join(' '))

  const headers: Record<string, string> = { 'List-Unsubscribe': unsub.header }
  if (unsub.oneClick) headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'

  return {
    values,
    mail: {
      from: { name: headerSafe(content.senderName), address: content.fromEmail },
      to: name ? { name, address: contact.email } : contact.email,
      replyTo: content.replyTo || undefined,
      subject: headerSafe(renderMergeTags(content.subject, values, 'text')).slice(0, 250),
      html,
      text: htmlToText(textSource),
      headers,
      attachments: attachments.map((a) => ({ filename: a.filename, path: a.path, cid: a.cid, contentDisposition: 'inline' as const }))
    }
  }
}
