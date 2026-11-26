import { app, BrowserWindow, dialog } from 'electron'
import { campaignReport, exportCampaignCsv, exportSummaryCsv, reportsOverview } from '../reports/service'
import { clearUsageEvents, usageAnalytics } from '../reports/usage'
import { buildPayload, resetAnonymousId, sendReport, telemetryStatus } from '../telemetry'
import { UserError } from '../userError'

type Handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => void

const asId = (v: unknown): number => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1) throw new UserError('Invalid campaign id')
  return n
}
const safeName = (s: string) => s.replace(/[\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'campaign'

async function chooseCsv(title: string, defaultPath: string): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const opts = { title, defaultPath, filters: [{ name: 'CSV', extensions: ['csv'] }] }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  return r.canceled || !r.filePath ? null : r.filePath
}

export function registerReportsIpc(handle: Handle): void {
  handle('reports:overview', () => reportsOverview())
  handle('reports:campaign', (id: number) => campaignReport(asId(id)))
  handle('reports:exportCampaign', async (id: number) => {
    const r = campaignReport(asId(id))
    const path = await chooseCsv('Export campaign report', `${safeName(r.name)}-recipients.csv`)
    if (!path) return null
    return { path, rows: await exportCampaignCsv(r.id, path) }
  })
  handle('reports:exportSummary', async () => {
    const path = await chooseCsv('Export campaign summary', `campaigns-summary-${new Date().toISOString().slice(0, 10)}.csv`)
    if (!path) return null
    return { path, rows: await exportSummaryCsv(path) }
  })

  handle('usage:get', (rangeDays: number) => usageAnalytics(Number(rangeDays)))
  handle('usage:clear', () => ({ deleted: clearUsageEvents() }))

  handle('telemetry:status', () => telemetryStatus())
  handle('telemetry:preview', () => buildPayload(app.getVersion()))
  handle('telemetry:resetId', () => {
    resetAnonymousId()
    return telemetryStatus()
  })
  handle('telemetry:sendNow', () => sendReport(app.getVersion(), { force: true }))
}
