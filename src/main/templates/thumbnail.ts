import { BrowserWindow } from 'electron'
import { renderMergeTags, sampleMergeValues } from '@shared/templates'
import { createLogger } from '../logger'

const log = createLogger('thumbnail')
let queue: Promise<unknown> = Promise.resolve()

/**
 * Renders the email in a hidden, script-free window and returns a 300px-wide
 * PNG data URL of the top of the email. Calls are serialised.
 */
export function renderThumbnail(html: string): Promise<string | null> {
  const job = queue.then(() => doRender(html))
  queue = job.catch(() => undefined)
  return job
}

async function doRender(html: string): Promise<string | null> {
  const win = new BrowserWindow({
    show: false,
    width: 640,
    height: 820,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, offscreen: true }
  })
  try {
    const page = renderMergeTags(html, sampleMergeValues(), 'html')
    // Block navigation away from the data URL (links in the email).
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    await win.loadURL('data:text/html;charset=utf-8;base64,' + Buffer.from(page, 'utf8').toString('base64'))
    await new Promise((r) => setTimeout(r, 400)) // let images decode
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: 640, height: 820 })
    return image.resize({ width: 300, quality: 'good' }).toDataURL()
  } catch (err) {
    log.warn('Thumbnail render failed', err)
    return null
  } finally {
    win.destroy()
  }
}
