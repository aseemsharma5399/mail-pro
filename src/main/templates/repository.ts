import type { EditorType, Template, TemplateSaveInput, TemplateSummary } from '@shared/templates'
import { byteLength } from '@shared/templates'
import { getDb } from '../db/database'
import { UserError } from '../userError'
import { sanitizeEmailHtml } from './sanitize'

const MAX_HTML_BYTES = 5 * 1024 * 1024
const MAX_PROJECT_BYTES = 20 * 1024 * 1024

interface Row {
  id: number
  name: string
  editor_type: EditorType
  subject: string | null
  thumbnail: string | null
  html: string
  mjml: string | null
  design_json: string | null
  preheader: string | null
  created_at: string
  updated_at: string
  used: number
  size: number
}

const SUMMARY_COLS = `t.id, t.name, t.editor_type, t.subject, t.thumbnail, t.created_at, t.updated_at, length(CAST(t.html AS BLOB)) AS size,
  (SELECT COUNT(*) FROM campaigns c WHERE c.template_id = t.id) AS used`

const toSummary = (r: Row): TemplateSummary => ({
  id: r.id,
  name: r.name,
  editorType: r.editor_type,
  subject: r.subject,
  thumbnail: r.thumbnail,
  sizeBytes: Number(r.size),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  usedByCampaigns: Number(r.used)
})

export function listTemplates(): TemplateSummary[] {
  const rows = getDb().prepare(`SELECT ${SUMMARY_COLS} FROM templates t ORDER BY t.updated_at DESC, t.id DESC`).all() as unknown as Row[]
  return rows.map(toSummary)
}

export function getTemplate(id: number): Template {
  const r = getDb().prepare(`SELECT ${SUMMARY_COLS}, t.html, t.mjml, t.design_json, t.preheader FROM templates t WHERE t.id = ?`).get(id) as Row | undefined
  if (!r) throw new UserError('Template not found. It may have been deleted.')
  return { ...toSummary(r), html: r.html, mjml: r.mjml, projectJson: r.design_json, preheader: r.preheader }
}

function clean(input: TemplateSaveInput): TemplateSaveInput {
  const name = input.name.trim()
  if (!name) throw new UserError('Give the template a name.')
  if (name.length > 120) throw new UserError('Template names must be 120 characters or fewer.')
  if (input.editorType !== 'designer' && input.editorType !== 'html') throw new UserError('Unknown template type.')
  if (byteLength(input.html) > MAX_HTML_BYTES) throw new UserError('The template HTML is larger than 5 MB.')
  if (input.projectJson && byteLength(input.projectJson) > MAX_PROJECT_BYTES) throw new UserError('The design is too large to save.')
  if (input.projectJson) {
    try {
      JSON.parse(input.projectJson)
    } catch {
      throw new UserError('The design data is corrupted and was not saved.')
    }
  }
  return {
    ...input,
    name,
    subject: input.subject.trim().slice(0, 300),
    preheader: input.preheader.trim().slice(0, 300),
    html: sanitizeEmailHtml(input.html)
  }
}

export function createTemplate(raw: TemplateSaveInput): Template {
  const t = clean(raw)
  const r = getDb()
    .prepare('INSERT INTO templates (name, editor_type, subject, preheader, html, mjml, design_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(t.name, t.editorType, t.subject || null, t.preheader || null, t.html, t.mjml, t.projectJson)
  return getTemplate(Number(r.lastInsertRowid))
}

export function updateTemplate(id: number, raw: TemplateSaveInput): Template {
  const before = getTemplate(id)
  const t = clean(raw)
  if (t.editorType !== before.editorType) throw new UserError('A template cannot change between designer and HTML editing.')
  getDb()
    .prepare(
      `UPDATE templates SET name = ?, subject = ?, preheader = ?, html = ?, mjml = ?, design_json = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`
    )
    .run(t.name, t.subject || null, t.preheader || null, t.html, t.mjml, t.projectJson, id)
  return getTemplate(id)
}

export function renameTemplate(id: number, name: string): TemplateSummary {
  const n = name.trim()
  if (!n) throw new UserError('Give the template a name.')
  if (n.length > 120) throw new UserError('Template names must be 120 characters or fewer.')
  getTemplate(id)
  getDb().prepare('UPDATE templates SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(n, id)
  return getTemplate(id)
}

function copyName(name: string): string {
  const base = name.replace(/ \(copy(?: \d+)?\)$/, '')
  const existing = new Set((getDb().prepare('SELECT name FROM templates').all() as { name: string }[]).map((r) => r.name))
  let candidate = `${base} (copy)`
  for (let i = 2; existing.has(candidate); i++) candidate = `${base} (copy ${i})`
  return candidate.slice(0, 120)
}

export function duplicateTemplate(id: number): Template {
  const t = getTemplate(id)
  const r = getDb()
    .prepare('INSERT INTO templates (name, editor_type, subject, preheader, html, mjml, design_json, thumbnail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(copyName(t.name), t.editorType, t.subject, t.preheader, t.html, t.mjml, t.projectJson, t.thumbnail)
  return getTemplate(Number(r.lastInsertRowid))
}

/** Deletes a template. Campaigns that used it keep their own copy of the content (phase 5) and lose only the link. */
export function deleteTemplate(id: number): void {
  getTemplate(id)
  getDb().prepare('DELETE FROM templates WHERE id = ?').run(id)
}

export function setThumbnail(id: number, dataUrl: string | null): void {
  getDb().prepare('UPDATE templates SET thumbnail = ? WHERE id = ?').run(dataUrl, id)
}
