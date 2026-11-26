import { BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import type { ResolvedTheme, ThemeSetting } from '@shared/types'
import { createLogger } from './logger'
import { recordEvent } from './services/analytics'

const log = createLogger('window')

const TITLEBAR = {
  dark: { color: '#0d1016', symbolColor: '#c9d1e0', height: 40 },
  light: { color: '#f5f6fa', symbolColor: '#3b4252', height: 40 }
} as const

export function applyThemeSource(theme: ThemeSetting): void {
  nativeTheme.themeSource = theme
}

export function applyTitleBarTheme(win: BrowserWindow, theme: ResolvedTheme): void {
  try {
    win.setTitleBarOverlay(TITLEBAR[theme])
    win.setBackgroundColor(TITLEBAR[theme].color)
  } catch {
    // setTitleBarOverlay is unavailable on some platforms.
  }
}

export function createMainWindow(theme: ThemeSetting): BrowserWindow {
  applyThemeSource(theme)
  const resolved: ResolvedTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'

  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'Mail Studio Pro',
    backgroundColor: TITLEBAR[resolved].color,
    titleBarStyle: 'hidden',
    titleBarOverlay: TITLEBAR[resolved],
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())

  // Open external links in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault()
  })

  win.webContents.on('render-process-gone', (_e, details) => {
    log.error('Renderer process gone', details)
    recordEvent('renderer_crash', { reason: details.reason })
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.reload()
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}
