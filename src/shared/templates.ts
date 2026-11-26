// Template types, personalisation (merge tags) and template checks.
// Pure TypeScript: used by the main process, the renderer and tests.

export type EditorType = 'designer' | 'html'

export interface TemplateSummary {
  id: number
  name: string
  editorType: EditorType
  subject: string | null
  thumbnail: string | null
  sizeBytes: number
  createdAt: string
  updatedAt: string
  usedByCampaigns: number
}

export interface Template extends TemplateSummary {
  html: string
  mjml: string | null
  projectJson: string | null
  preheader: string | null
}

export interface TemplateSaveInput {
  name: string
  editorType: EditorType
  subject: string
  preheader: string
  html: string
  mjml: string | null
  projectJson: string | null
}

export interface TemplateAsset {
  id: number
  url: string // msp-asset://img/<file>
  originalName: string
  mime: string
  sizeBytes: number
}

export const ASSET_SCHEME = 'msp-asset'
export const ASSET_PREFIX = `${ASSET_SCHEME}://img/`

// ---- Merge tags ---------------------------------------------------------------

export interface MergeField {
  key: string
  label: string
  sample: string
}

export const CONTACT_FIELDS: MergeField[] = [
  { key: 'first_name', label: 'First name', sample: 'Alex' },
  { key: 'last_name', label: 'Last name', sample: 'Morgan' },
  { key: 'full_name', label: 'Full name', sample: 'Alex Morgan' },
  { key: 'email', label: 'Email', sample: 'alex.morgan@example.com' },
  { key: 'company', label: 'Company', sample: 'Example Ltd' },
  { key: 'phone', label: 'Phone', sample: '+44 20 7946 0000' },
  { key: 'country', label: 'Country', sample: 'United Kingdom' }
]

export const SYSTEM_FIELDS: MergeField[] = [
  { key: 'unsubscribe_url', label: 'Unsubscribe link', sample: '#unsubscribe' },
  { key: 'sender_name', label: 'Sender name', sample: 'Your Company' },
  { key: 'sender_email', label: 'Sender email', sample: 'news@example.com' },
  { key: 'current_year', label: 'Current year', sample: String(new Date().getFullYear()) },
  { key: 'company_address', label: 'Company postal address', sample: '1 Example Street, London' }
]

/** {{ key }} or {{ key | fallback }} */
export const MERGE_TAG_RE = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/g

export type MergeValues = Record<string, string | null | undefined>

const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => HTML_ESC[c])

function stripQuotes(s: string): string {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1)
  return t
}

/**
 * Replaces merge tags. Empty or missing values use the fallback (or nothing).
 * In 'html' mode values are HTML-escaped, so contact data can never inject markup.
 * The fallback text written in the template is decoded first (MJML/editors may
 * have entity-encoded it) and then escaped like a value.
 */
export function renderMergeTags(input: string, values: MergeValues, mode: 'html' | 'text'): string {
  return input.replace(MERGE_TAG_RE, (_m, key: string, fallback?: string) => {
    const raw = values[key.toLowerCase()]
    let out = raw !== null && raw !== undefined && String(raw).trim() !== '' ? String(raw) : stripQuotes(decodeEntities(fallback ?? ''))
    if (mode === 'html') out = escapeHtml(out)
    return out
  })
}

function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

export interface ContactLike {
  email: string
  firstName?: string | null
  lastName?: string | null
  company?: string | null
  phone?: string | null
  country?: string | null
  customFields?: Record<string, string>
}

export function contactMergeValues(c: ContactLike, extra: MergeValues = {}): MergeValues {
  const full = [c.firstName, c.lastName].filter(Boolean).join(' ')
  return {
    ...Object.fromEntries(Object.entries(c.customFields ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    first_name: c.firstName,
    last_name: c.lastName,
    full_name: full,
    email: c.email,
    company: c.company,
    phone: c.phone,
    country: c.country,
    current_year: String(new Date().getFullYear()),
    ...extra
  }
}

export function sampleMergeValues(): MergeValues {
  return Object.fromEntries([...CONTACT_FIELDS, ...SYSTEM_FIELDS].map((f) => [f.key, f.sample]))
}

export function findMergeTags(input: string): string[] {
  const keys = new Set<string>()
  for (const m of input.matchAll(MERGE_TAG_RE)) keys.add(m[1].toLowerCase())
  return [...keys]
}

/**
 * Adds the preheader (inbox preview text) as a hidden element at the top of
 * the body. Padding stops clients from pulling in following body text.
 */
export function insertPreheader(html: string, preheader: string | null | undefined): string {
  const text = (preheader ?? '').trim()
  if (!text) return html
  const block =
    `<div style="display:none;font-size:1px;color:#ffffff;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">` +
    `${escapeHtml(text)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>`
  const m = /<body\b[^>]*>/i.exec(html)
  if (!m) return block + html
  const at = m.index + m[0].length
  return html.slice(0, at) + block + html.slice(at)
}

/** Final email HTML for a contact: preheader + personalisation. */
export function renderEmail(html: string, preheader: string | null | undefined, values: MergeValues): string {
  return renderMergeTags(insertPreheader(html, renderMergeTags(preheader ?? '', values, 'text')), values, 'html')
}

// ---- Template checks ------------------------------------------------------------

export interface TemplateIssue {
  level: 'error' | 'warning'
  message: string
}

/** Gmail clips messages whose HTML is larger than about 102 KB. */
export const GMAIL_CLIP_BYTES = 102 * 1024

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length
}

export function checkTemplate(html: string, subject: string, customFieldKeys: string[] = []): TemplateIssue[] {
  const issues: TemplateIssue[] = []
  if (!html.trim()) issues.push({ level: 'error', message: 'The template is empty.' })
  if (!/\{\{\s*unsubscribe_url\s*(\|[^}]*)?\}\}/i.test(html)) {
    issues.push({ level: 'error', message: 'Add an unsubscribe link ({{unsubscribe_url}}). Marketing email must let people opt out.' })
  }
  const known = new Set([...CONTACT_FIELDS, ...SYSTEM_FIELDS].map((f) => f.key).concat(customFieldKeys.map((k) => k.toLowerCase())))
  const unknown = [...findMergeTags(html), ...findMergeTags(subject)].filter((k) => !known.has(k))
  if (unknown.length) {
    issues.push({ level: 'warning', message: `Unknown personalisation field${unknown.length > 1 ? 's' : ''}: ${[...new Set(unknown)].join(', ')}. ${unknown.length > 1 ? 'They' : 'It'} will be replaced with the fallback or left empty.` })
  }
  const size = byteLength(html)
  if (size > GMAIL_CLIP_BYTES) {
    issues.push({ level: 'warning', message: `The HTML is ${Math.round(size / 1024)} KB. Gmail clips messages larger than about 102 KB.` })
  }
  if (/<img\b[^>]*\ssrc=["']http:\/\//i.test(html)) {
    issues.push({ level: 'warning', message: 'Some images use http:// links. Many email clients block insecure images; use https://.' })
  }
  const imgs = html.match(/<img\b[^>]*>/gi) ?? []
  const noAlt = imgs.filter((t) => !/\salt=["'][^"']+["']/i.test(t)).length
  if (noAlt) issues.push({ level: 'warning', message: `${noAlt} image${noAlt > 1 ? 's have' : ' has'} no alt text. Alt text shows when images are blocked.` })
  if (!subject.trim()) issues.push({ level: 'warning', message: 'No default subject line yet. You can also set it when creating a campaign.' })
  return issues
}
