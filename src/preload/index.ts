import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppInfo,
  AppSettings,
  BackupInspection,
  BackupResult,
  RestoreOutcome,
  DashboardSummary,
  LicenseStatus,
  ResolvedTheme
} from '@shared/types'
import type {
  SmtpAccount,
  SmtpAccountDetails,
  SmtpAccountInput,
  SmtpSaveResult,
  SmtpTestResult
} from '@shared/smtp'
import type {
  BulkAction,
  Contact,
  ContactGroup,
  ContactInput,
  ContactPage,
  ContactQuery,
  ContactSelection,
  ContactStats,
  CustomFieldDef,
  ImportOptions,
  ImportPreview,
  ImportProgress,
  ImportSummary,
  SuppressionEntry,
  SuppressionReason
} from '@shared/contacts'

import type { Template, TemplateAsset, TemplateSaveInput, TemplateSummary } from '@shared/templates'
import type { AudienceSummary, Campaign, CampaignPatch, QueueRow, ReviewSummary } from '@shared/campaigns'
import type { EngineState, QueueCounts, QueueListItem, QueueQuery } from '@shared/queue'
import type { CampaignReport, ReportsOverview, TelemetryStatus, UsageAnalytics, UsageRange } from '@shared/reports'
import type { CampaignPlacement, PlacementAction, SeedMailbox, SeedMailboxInput, SeedTestResult } from '@shared/inbox'

type Saved<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> }

// The only surface the renderer can use to reach the main process.
const api = {
  app: {
    getInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:getInfo'),
    openFolder: (which: 'data' | 'logs'): Promise<void> => ipcRenderer.invoke('app:openFolder', which),
    trackPage: (page: string): Promise<void> => ipcRenderer.invoke('app:trackPage', page)
  },
  dashboard: {
    getSummary: (): Promise<DashboardSummary> => ipcRenderer.invoke('dashboard:getSummary')
  },
  settings: {
    getAll: (): Promise<AppSettings> => ipcRenderer.invoke('settings:getAll'),
    set: <K extends keyof AppSettings>(key: K, value: AppSettings[K]): Promise<AppSettings> =>
      ipcRenderer.invoke('settings:set', key, value)
  },
  window: {
    setTitleBarTheme: (theme: ResolvedTheme): Promise<void> =>
      ipcRenderer.invoke('window:setTitleBarTheme', theme)
  },
  db: {
    backup: (): Promise<BackupResult> => ipcRenderer.invoke('db:backup'),
    chooseRestore: (): Promise<BackupInspection | null> => ipcRenderer.invoke('db:chooseRestore'),
    restore: (path: string): Promise<BackupInspection> => ipcRenderer.invoke('db:restore', path),
    restoreResult: (): Promise<RestoreOutcome | null> => ipcRenderer.invoke('db:restoreResult')
  },
  smtp: {
    list: (): Promise<SmtpAccount[]> => ipcRenderer.invoke('smtp:list'),
    details: (id: number): Promise<SmtpAccountDetails> => ipcRenderer.invoke('smtp:details', id),
    create: (input: SmtpAccountInput): Promise<SmtpSaveResult> => ipcRenderer.invoke('smtp:create', input),
    update: (id: number, input: SmtpAccountInput): Promise<SmtpSaveResult> =>
      ipcRenderer.invoke('smtp:update', id, input),
    delete: (id: number): Promise<void> => ipcRenderer.invoke('smtp:delete', id),
    setEnabled: (id: number, enabled: boolean): Promise<SmtpAccount> =>
      ipcRenderer.invoke('smtp:setEnabled', id, enabled),
    test: (id: number): Promise<SmtpTestResult> => ipcRenderer.invoke('smtp:test', id),
    testUnsaved: (input: SmtpAccountInput, id?: number): Promise<SmtpTestResult> =>
      ipcRenderer.invoke('smtp:testUnsaved', input, id),
    sendTest: (id: number, to: string): Promise<SmtpTestResult> => ipcRenderer.invoke('smtp:sendTest', id, to)
  },
  contacts: {
    list: (q: ContactQuery): Promise<ContactPage> => ipcRenderer.invoke('contacts:list', q),
    get: (id: number): Promise<Contact> => ipcRenderer.invoke('contacts:get', id),
    stats: (): Promise<ContactStats> => ipcRenderer.invoke('contacts:stats'),
    create: (input: ContactInput): Promise<Saved<Contact>> => ipcRenderer.invoke('contacts:create', input),
    update: (id: number, input: ContactInput): Promise<Saved<Contact>> => ipcRenderer.invoke('contacts:update', id, input),
    bulk: (sel: ContactSelection, action: BulkAction): Promise<{ affected: number }> =>
      ipcRenderer.invoke('contacts:bulk', sel, action),
    export: (q: ContactQuery): Promise<{ path: string; rows: number } | null> => ipcRenderer.invoke('contacts:export', q)
  },
  groups: {
    list: (): Promise<ContactGroup[]> => ipcRenderer.invoke('groups:list'),
    create: (name: string, description: string): Promise<Saved<ContactGroup>> =>
      ipcRenderer.invoke('groups:create', name, description),
    update: (id: number, name: string, description: string): Promise<Saved<ContactGroup>> =>
      ipcRenderer.invoke('groups:update', id, name, description),
    delete: (id: number, deleteContacts: boolean): Promise<{ deletedContacts: number }> =>
      ipcRenderer.invoke('groups:delete', id, deleteContacts)
  },
  fields: {
    list: (): Promise<CustomFieldDef[]> => ipcRenderer.invoke('fields:list'),
    create: (label: string): Promise<CustomFieldDef> => ipcRenderer.invoke('fields:create', label)
  },
  suppression: {
    list: (search: string, page: number): Promise<{ rows: SuppressionEntry[]; total: number }> =>
      ipcRenderer.invoke('suppression:list', search, page),
    add: (emails: string[], reason: SuppressionReason, source: string): Promise<{ added: number; alreadyPresent: number; invalid: string[] }> =>
      ipcRenderer.invoke('suppression:add', emails, reason, source),
    remove: (ids: number[]): Promise<{ removed: number }> => ipcRenderer.invoke('suppression:remove', ids)
  },
  importer: {
    chooseFile: (): Promise<ImportPreview | null> => ipcRenderer.invoke('import:chooseFile'),
    run: (token: string, options: ImportOptions): Promise<ImportSummary> => ipcRenderer.invoke('import:run', token, options),
    cancel: (token: string): Promise<void> => ipcRenderer.invoke('import:cancel', token),
    saveIssues: (token: string): Promise<{ path: string; rows: number } | null> => ipcRenderer.invoke('import:saveIssues', token),
    onProgress: (cb: (p: ImportProgress) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, p: ImportProgress) => cb(p)
      ipcRenderer.on('import:progress', listener)
      return () => ipcRenderer.removeListener('import:progress', listener)
    }
  },
  templates: {
    list: (): Promise<TemplateSummary[]> => ipcRenderer.invoke('templates:list'),
    get: (id: number): Promise<Template> => ipcRenderer.invoke('templates:get', id),
    create: (input: TemplateSaveInput): Promise<Template> => ipcRenderer.invoke('templates:create', input),
    update: (id: number, input: TemplateSaveInput): Promise<Template> => ipcRenderer.invoke('templates:update', id, input),
    rename: (id: number, name: string): Promise<TemplateSummary> => ipcRenderer.invoke('templates:rename', id, name),
    duplicate: (id: number): Promise<Template> => ipcRenderer.invoke('templates:duplicate', id),
    delete: (id: number): Promise<void> => ipcRenderer.invoke('templates:delete', id),
    pickImport: (): Promise<{ fileName: string; kind: 'html' | 'mjml'; content: string } | null> =>
      ipcRenderer.invoke('templates:pickImport'),
    export: (id: number): Promise<{ path: string } | null> => ipcRenderer.invoke('templates:export', id),
    onChanged: (cb: (id: number) => void): (() => void) => {
      const l = (_e: Electron.IpcRendererEvent, id: number) => cb(id)
      ipcRenderer.on('templates:changed', l)
      return () => ipcRenderer.removeListener('templates:changed', l)
    }
  },
  assets: {
    list: (): Promise<TemplateAsset[]> => ipcRenderer.invoke('assets:list'),
    save: (name: string, data: Uint8Array): Promise<TemplateAsset> => ipcRenderer.invoke('assets:save', name, data)
  },
  campaigns: {
    list: (): Promise<Campaign[]> => ipcRenderer.invoke('campaigns:list'),
    get: (id: number): Promise<Campaign> => ipcRenderer.invoke('campaigns:get', id),
    create: (name: string): Promise<Campaign> => ipcRenderer.invoke('campaigns:create', name),
    update: (id: number, patch: CampaignPatch): Promise<Campaign> => ipcRenderer.invoke('campaigns:update', id, patch),
    duplicate: (id: number): Promise<Campaign> => ipcRenderer.invoke('campaigns:duplicate', id),
    delete: (id: number): Promise<void> => ipcRenderer.invoke('campaigns:delete', id),
    audience: (groupId: number): Promise<AudienceSummary> => ipcRenderer.invoke('campaigns:audience', groupId),
    review: (id: number): Promise<ReviewSummary> => ipcRenderer.invoke('campaigns:review', id),
    sendTest: (id: number, to: string, accountId?: number): Promise<SmtpTestResult> => ipcRenderer.invoke('campaigns:sendTest', id, to, accountId),
    launch: (id: number): Promise<Campaign> => ipcRenderer.invoke('campaigns:launch', id),
    pause: (id: number): Promise<Campaign> => ipcRenderer.invoke('campaigns:pause', id),
    resume: (id: number): Promise<Campaign> => ipcRenderer.invoke('campaigns:resume', id),
    cancel: (id: number): Promise<Campaign> => ipcRenderer.invoke('campaigns:cancel', id),
    recipients: (id: number): Promise<QueueRow[]> => ipcRenderer.invoke('campaigns:recipients', id)
  },
  queue: {
    list: (q: QueueQuery): Promise<{ rows: QueueListItem[]; total: number }> => ipcRenderer.invoke('queue:list', q),
    counts: (): Promise<QueueCounts> => ipcRenderer.invoke('queue:counts'),
    retry: (ids: number[]): Promise<{ retried: number; skipped: number }> => ipcRenderer.invoke('queue:retry', ids),
    cancel: (ids: number[]): Promise<{ cancelled: number }> => ipcRenderer.invoke('queue:cancel', ids),
    onChanged: (cb: () => void): (() => void) => {
      const l = () => cb()
      ipcRenderer.on('queue:changed', l)
      return () => ipcRenderer.removeListener('queue:changed', l)
    }
  },
  engine: {
    status: (): Promise<EngineState> => ipcRenderer.invoke('engine:status'),
    setPaused: (paused: boolean): Promise<void> => ipcRenderer.invoke('engine:setPaused', paused)
  },
  reports: {
    overview: (): Promise<ReportsOverview> => ipcRenderer.invoke('reports:overview'),
    campaign: (id: number): Promise<CampaignReport> => ipcRenderer.invoke('reports:campaign', id),
    exportCampaign: (id: number): Promise<{ path: string; rows: number } | null> => ipcRenderer.invoke('reports:exportCampaign', id),
    exportSummary: (): Promise<{ path: string; rows: number } | null> => ipcRenderer.invoke('reports:exportSummary')
  },
  seeds: {
    list: (): Promise<SeedMailbox[]> => ipcRenderer.invoke('seeds:list'),
    create: (input: SeedMailboxInput): Promise<Saved<SeedMailbox>> => ipcRenderer.invoke('seeds:create', input),
    update: (id: number, input: SeedMailboxInput): Promise<Saved<SeedMailbox>> => ipcRenderer.invoke('seeds:update', id, input),
    delete: (id: number): Promise<void> => ipcRenderer.invoke('seeds:delete', id),
    test: (input: SeedMailboxInput, id?: number): Promise<SeedTestResult> => ipcRenderer.invoke('seeds:test', input, id)
  },
  placement: {
    campaign: (id: number): Promise<CampaignPlacement> => ipcRenderer.invoke('placement:campaign', id),
    checkNow: (id: number): Promise<CampaignPlacement> => ipcRenderer.invoke('placement:checkNow', id),
    alerts: (): Promise<PlacementAction[]> => ipcRenderer.invoke('placement:alerts'),
    resolveAlert: (campaignId: number, accountId: number, decision: 'stop' | 'disable' | 'keep'): Promise<void> => ipcRenderer.invoke('placement:resolveAlert', campaignId, accountId, decision)
  },
  usage: {
    get: (rangeDays: UsageRange): Promise<UsageAnalytics> => ipcRenderer.invoke('usage:get', rangeDays),
    clear: (): Promise<{ deleted: number }> => ipcRenderer.invoke('usage:clear')
  },
  telemetry: {
    status: (): Promise<TelemetryStatus> => ipcRenderer.invoke('telemetry:status'),
    preview: (): Promise<unknown> => ipcRenderer.invoke('telemetry:preview'),
    resetId: (): Promise<TelemetryStatus> => ipcRenderer.invoke('telemetry:resetId'),
    sendNow: (): Promise<TelemetryStatus> => ipcRenderer.invoke('telemetry:sendNow')
  },
  license: {
    getStatus: (): Promise<LicenseStatus> => ipcRenderer.invoke('license:getStatus'),
    signIn: (key: string): Promise<LicenseStatus> => ipcRenderer.invoke('license:signIn', key),
    signOut: (): Promise<LicenseStatus> => ipcRenderer.invoke('license:signOut'),
    verify: (): Promise<LicenseStatus> => ipcRenderer.invoke('license:verify'),
    onChanged: (cb: () => void): (() => void) => {
      const l = () => cb()
      ipcRenderer.on('license:changed', l)
      return () => ipcRenderer.removeListener('license:changed', l)
    }
  }
}

export type MailStudioApi = typeof api

contextBridge.exposeInMainWorld('api', api)
