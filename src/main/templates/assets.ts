import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { TemplateAsset } from '@shared/templates'
import { ASSET_PREFIX } from '@shared/templates'
import { getDb } from '../db/database'
import { UserError } from '../userError'

// Images used in templates are stored locally and referenced as
// msp-asset://img/<sha256>.<ext>. When an email is sent they are attached
// inline (CID), so the email needs no image hosting.

const MAX_BYTES = 5 * 1024 * 1024
const TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}

let assetDir = ''
export function setAssetDir(dir: string): void {
  assetDir = dir
  mkdirSync(dir, { recursive: true })
}
export function getAssetDir(): string {
  if (!assetDir) throw new Error('Asset directory not initialised')
  return assetDir
}

/** Detects the real image type from the file's first bytes (never trust the extension). */
export function sniffImage(bytes: Uint8Array): string | null {
  const b = bytes
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  return null
}

const toAsset = (r: { id: number; file_name: string; original_name: string; mime: string; size_bytes: number }): TemplateAsset => ({
  id: r.id,
  url: ASSET_PREFIX + r.file_name,
  originalName: r.original_name,
  mime: r.mime,
  sizeBytes: r.size_bytes
})

export function saveAsset(originalName: string, data: Uint8Array): TemplateAsset {
  if (!(data instanceof Uint8Array) || data.length === 0) throw new UserError('The image file is empty.')
  if (data.length > MAX_BYTES) throw new UserError('Images must be 5 MB or smaller. Large images also make emails slow to load.')
  const mime = sniffImage(data)
  if (!mime) throw new UserError('Use a PNG, JPEG, GIF or WebP image. (SVG is not supported by most email clients.)')
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 32)
  const fileName = `${hash}.${TYPES[mime]}`
  const path = join(getAssetDir(), fileName)
  if (!existsSync(path)) writeFileSync(path, data)
  getDb()
    .prepare('INSERT OR IGNORE INTO template_assets (file_name, original_name, mime, size_bytes) VALUES (?, ?, ?, ?)')
    .run(fileName, originalName.slice(0, 200) || fileName, mime, data.length)
  const row = getDb().prepare('SELECT * FROM template_assets WHERE file_name = ?').get(fileName) as Parameters<typeof toAsset>[0]
  return toAsset(row)
}

export function listAssets(): TemplateAsset[] {
  const rows = getDb().prepare('SELECT * FROM template_assets ORDER BY created_at DESC, id DESC').all() as Parameters<typeof toAsset>[0][]
  return rows.map(toAsset)
}

/** Maps an msp-asset URL path to a file inside the asset folder, or null if it is not one. */
export function resolveAssetPath(fileName: string): string | null {
  if (!/^[a-f0-9]{32}\.(png|jpg|gif|webp)$/.test(fileName)) return null
  const dir = resolve(getAssetDir())
  const full = resolve(dir, fileName)
  if (!full.startsWith(dir + sep)) return null
  return existsSync(full) ? full : null
}

const ASSET_URL_RE = /msp-asset:\/\/img\/([a-f0-9]{32}\.(?:png|jpg|gif|webp))/g

/** Replaces local asset URLs with data: URIs (for exporting a standalone HTML file). */
export function embedAssetsAsDataUris(html: string): string {
  return html.replace(ASSET_URL_RE, (m, file: string) => {
    const p = resolveAssetPath(file)
    if (!p) return m
    const mime = Object.entries(TYPES).find(([, ext]) => file.endsWith('.' + ext))?.[0] ?? 'application/octet-stream'
    return `data:${mime};base64,${readFileSync(p).toString('base64')}`
  })
}

export interface InlineAttachment {
  filename: string
  path: string
  cid: string
}

/** Replaces local asset URLs with cid: references and returns the inline attachments (used when sending). */
export function inlineAssetsForSending(html: string): { html: string; attachments: InlineAttachment[] } {
  const attachments = new Map<string, InlineAttachment>()
  const out = html.replace(ASSET_URL_RE, (m, file: string) => {
    const p = resolveAssetPath(file)
    if (!p) return m
    const cid = `${file.split('.')[0]}@mailstudiopro`
    attachments.set(file, { filename: file, path: p, cid })
    return `cid:${cid}`
  })
  return { html: out, attachments: [...attachments.values()] }
}
