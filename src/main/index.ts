import { app, BrowserWindow, dialog, net, powerSaveBlocker, protocol, safeStorage } from 'electron'
import { startTelemetry } from './telemetry'
import { PlacementTester, getPlacementTester, setPlacementTester } from './inbox/placement'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { closeDatabase, initDatabase } from './db/database'
import { registerIpc } from './ipc'
import { logger } from './logger'
import { recordEvent } from './services/analytics'
import { getSetting } from './services/settings'
import { getInstallationId, initLicensing, stopLicensing } from './licensing'
import { createMainWindow } from './window'
import { runScreenshotHook } from './testing/screenshots'
import { setSecretCodec } from './smtp/secrets'
import { safeStorageCodec } from './smtp/safeStorageCodec'
import { resolveAssetPath, setAssetDir } from './templates/assets'
import { ASSET_SCHEME } from '@shared/templates'
import { SendingEngine, setEngine, getEngine } from './sending/engine'
import { notifyQueueChanged, setQueueListener } from './sending/notify'
import { getDb } from './db/database'

app.setAppUserModelId('com.mailstudiopro.app')

// Testing: MSP_USER_DATA points the app at a throwaway profile instead of %APPDATA%.
if (process.env['MSP_USER_DATA']) app.setPath('userData', process.env['MSP_USER_DATA'])
// Testing: screenshots must repaint even when the window is covered by other windows.
if (process.env['MSP_SCREENSHOT_DIR']) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

// Local template images are served as msp-asset://img/<file> (must be registered before ready).
protocol.registerSchemesAsPrivileged([
  { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
])

process.on('uncaughtException', (err) => logger.error('Uncaught exception', err))
process.on('unhandledRejection', (reason) => logger.error('Unhandled rejection', reason))

let mainWindow: BrowserWindow | null = null

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    const started = Date.now()
    try {
      initDatabase()
    } catch (err) {
      logger.error('Failed to open database', err)
      dialog.showErrorBox(
        'Mail Studio Pro',
        `The local database could not be opened.\n\n${err instanceof Error ? err.message : String(err)}`
      )
      app.quit()
      return
    }

    setSecretCodec(safeStorageCodec)
    // Create Windows secure-storage's key at startup. Chromium saves it to "Local State" about
    // 10 s after it is first created; doing it now means it is on disk long before the first
    // SMTP password is saved, so a crash or power cut can never make saved passwords unreadable.
    if (safeStorage.isEncryptionAvailable()) safeStorage.encryptString('msp-key-warmup')
    setAssetDir(join(app.getPath('userData'), 'assets'))
    protocol.handle(ASSET_SCHEME, (req) => {
      const url = new URL(req.url)
      const file = url.hostname === 'img' ? resolveAssetPath(decodeURIComponent(url.pathname.slice(1))) : null
      if (!file) return new Response('Not found', { status: 404 })
      return net.fetch(pathToFileURL(file).toString())
    })
    registerIpc()
    getInstallationId()
    // Licence-key sign-in (installed builds): the UI is told whenever the lock state changes.
    initLicensing(() => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('license:changed')
    })

    mainWindow = createMainWindow(getSetting('theme'))
    mainWindow.on('closed', () => (mainWindow = null))
    mainWindow.once('ready-to-show', () =>
      recordEvent('app_launch', { version: app.getVersion(), startupMs: Date.now() - started })
    )
    logger.info(`Mail Studio Pro ${app.getVersion()} started`)

    startEngine()
    // Inbox placement tests: send test copies to the seed mailboxes and check where they land.
    // Test-only: MSP_E2E_PLACEMENT_FAST checks every 2 s instead of waiting up to an hour.
    const fast = !!process.env['MSP_E2E_PLACEMENT_FAST']
    const placement = new PlacementTester(fast ? { tickMs: 1000, checkDelaysMs: [2000, 2000, 2000] } : {})
    setPlacementTester(placement)
    placement.start()
    startTelemetry(app.getVersion()) // does nothing unless the user opted in and a server is configured
    runScreenshotHook(mainWindow)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow(getSetting('theme'))
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  // Let messages that are mid-send finish before the app closes (at most 20 s).
  let quitting = false
  app.on('before-quit', (e) => {
    getPlacementTester()?.stop()
    stopLicensing()
    const engine = getEngine()
    if (quitting || !engine) return
    e.preventDefault()
    quitting = true
    Promise.race([engine.stop(), new Promise((r) => setTimeout(r, 20_000))]).finally(() => app.quit())
  })

  app.on('will-quit', () => {
    recordEvent('app_quit')
    closeDatabase()
  })
}

let blockerId: number | null = null

/** Keeps Windows from suspending the app while campaigns are sending. */
function updatePowerBlocker(active: boolean) {
  if (active && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension')
  if (!active && blockerId !== null) {
    powerSaveBlocker.stop(blockerId)
    blockerId = null
  }
}

function startEngine() {
  setQueueListener(() => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('queue:changed')
    const engine = getEngine()
    const running = Number((getDb().prepare(`SELECT COUNT(*) AS n FROM campaigns WHERE status = 'running'`).get() as { n: number }).n)
    updatePowerBlocker(!!engine && (engine.isBusy() || running > 0))
    crashHookForTests()
  })
  const engine = new SendingEngine({ onChange: notifyQueueChanged })
  setEngine(engine)
  engine.start()
}

/** Test-only (MSP_E2E_CRASH_AFTER=N): kill the process abruptly once N messages are accepted. */
function crashHookForTests() {
  const n = Number(process.env['MSP_E2E_CRASH_AFTER'] ?? 0)
  if (!n) return
  const accepted = Number((getDb().prepare(`SELECT COUNT(*) AS n FROM send_queue WHERE status = 'accepted'`).get() as { n: number }).n)
  if (accepted >= n) {
    logger.warn(`MSP_E2E_CRASH_AFTER reached (${accepted}); terminating abruptly`)
    process.kill(process.pid, 'SIGKILL')
  }
}
