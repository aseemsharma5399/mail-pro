import type { CampaignPatch } from '@shared/campaigns'
import {
  audienceFor,
  campaignRecipients,
  cancel,
  createDraft,
  deleteCampaign,
  duplicateCampaign,
  getCampaign,
  launch,
  listCampaigns,
  pause,
  resume,
  review,
  sendCampaignTest,
  updateDraft
} from '../campaigns/service'
import { UserError } from '../userError'
import { notifyQueueChanged } from '../sending/notify'

type Handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => void

const asId = (v: unknown): number => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1) throw new UserError('Invalid id')
  return n
}

const PATCH_KEYS = new Set(['name', 'groupId', 'templateId', 'subject', 'preheader', 'senderName', 'senderEmail', 'replyTo', 'strategy', 'config', 'ratePerHour', 'scheduledAt', 'wizardStep'])

function cleanPatch(p: unknown): CampaignPatch {
  if (!p || typeof p !== 'object') throw new UserError('Invalid campaign data')
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(p)) if (PATCH_KEYS.has(k)) out[k] = v
  if ('strategy' in out && !['round_robin', 'weighted', 'manual', 'single'].includes(String(out.strategy))) throw new UserError('Unknown strategy')
  if ('scheduledAt' in out && out.scheduledAt !== null && isNaN(Date.parse(String(out.scheduledAt)))) throw new UserError('Invalid schedule time')
  return out as CampaignPatch
}

export function registerCampaignsIpc(handle: Handle): void {
  handle('campaigns:list', () => listCampaigns())
  handle('campaigns:get', (id: number) => getCampaign(asId(id)))
  handle('campaigns:create', (name: string) => createDraft(String(name ?? '')))
  handle('campaigns:update', (id: number, patch: CampaignPatch) => updateDraft(asId(id), cleanPatch(patch)))
  handle('campaigns:duplicate', (id: number) => duplicateCampaign(asId(id)))
  handle('campaigns:delete', (id: number) => deleteCampaign(asId(id)))
  handle('campaigns:audience', (groupId: number) => audienceFor(asId(groupId)))
  handle('campaigns:review', (id: number) => review(asId(id)))
  handle('campaigns:sendTest', (id: number, to: string, accountId?: number) =>
    sendCampaignTest(asId(id), String(to ?? ''), accountId ? asId(accountId) : undefined)
  )
  const notifying = <T,>(v: T): T => (notifyQueueChanged(), v)
  handle('campaigns:launch', (id: number) => notifying(launch(asId(id))))
  handle('campaigns:pause', (id: number) => notifying(pause(asId(id))))
  handle('campaigns:resume', (id: number) => notifying(resume(asId(id))))
  handle('campaigns:cancel', (id: number) => notifying(cancel(asId(id))))
  handle('campaigns:recipients', (id: number) => campaignRecipients(asId(id)))
}
