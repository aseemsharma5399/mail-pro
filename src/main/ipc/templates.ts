import { BrowserWindow, dialog } from 'electron'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { TemplateSaveInput } from '@shared/templates'
import { recordEvent } from '../services/analytics'
import { UserError } from '../userError'
import { embedAssetsAsDataUris, listAssets, saveAsset } from '../templates/assets'
import {
  createTemplate,
  deleteTemplate,
  duplicateTemplate,
  getTemplate,
  listTemplates,
  renameTemplate,
  setThumbnail,
  updateTemplate
} from '../templates/repository'
import { renderThumbnail } from '../templates/thumbnail'
import { createLogger } from '../logger'

type Handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => void

const log = createLogger('templates')
const asId = (v: unknown): number => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1) throw new UserError('Invalid template id')
  return n
}
const parent = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]

function notifyChanged(id: number) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('templates:changed', id)
}

/** Thumbnail rendering runs after the save returns, so saving stays instant. */
function refreshThumbnail(id: number, html: string) {
  renderThumbnail(html)
    .then((png) => {
      setThumbnail(id, png)
      notifyChanged(id)
    })
    .catch((err) => log.warn('Thumbnail failed', err))
}

export function registerTemplatesIpc(handle: Handle): void {
  handle('templates:list', () => listTemplates())
  handle('templates:get', (id: number) => getTemplate(asId(id)))
  handle('templates:create', (input: TemplateSaveInput) => {
    const t = createTemplate(input)
    refreshThumbnail(t.id, t.html)
    recordEvent('template_saved', { editor: t.editorType })
    return t
  })
  handle('templates:update', (id: number, input: TemplateSaveInput) => {
    const t = updateTemplate(asId(id), input)
    refreshThumbnail(t.id, t.html)
    recordEvent('template_saved', { editor: t.editorType })
    return t
  })
  handle('templates:rename', (id: number, name: string) => renameTemplate(asId(id), String(name ?? '')))
  handle('templates:duplicate', (id: number) => duplicateTemplate(asId(id)))
  handle('templates:delete', (id: number) => deleteTemplate(asId(id)))

  handle('assets:list', () => listAssets())
  handle('assets:save', (name: string, data: Uint8Array) => saveAsset(String(name ?? 'image'), data))

  handle('templates:pickImport', async () => {
    const win = parent()
    const opts = {
      title: 'Import a template',
      properties: ['openFile'] as 'openFile'[],
      filters: [{ name: 'Email templates', extensions: ['html', 'htm', 'mjml'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    const path = r.filePaths[0]
    if (statSync(path).size > 5 * 1024 * 1024) throw new UserError('That file is larger than 5 MB.')
    const ext = extname(path).toLowerCase()
    return {
      fileName: basename(path, ext),
      kind: ext === '.mjml' ? ('mjml' as const) : ('html' as const),
      content: readFileSync(path, 'utf8').replace(/^﻿/, '')
    }
  })

  handle('templates:export', async (id: number) => {
    const t = getTemplate(asId(id))
    const win = parent()
    const safe = t.name.replace(/[<>:"/\\|?*]+/g, '').trim() || 'template'
    const opts = { title: 'Export HTML', defaultPath: `${safe}.html`, filters: [{ name: 'HTML', extensions: ['html'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    // Local images are embedded so the exported file works on its own.
    writeFileSync(r.filePath, embedAssetsAsDataUris(t.html), 'utf8')
    return { path: r.filePath }
  })
}
