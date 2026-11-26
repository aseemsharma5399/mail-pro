import type { SeedMailboxInput } from '@shared/inbox'
import { createSeed, deleteSeed, imapConfigFromInput, listSeeds, SeedValidationError, updateSeed } from '../inbox/seeds'
import { testSeedConnection } from '../inbox/imap'
import { campaignPlacement, getPlacementTester, openAlerts, resolveAlert } from '../inbox/placement'
import { UserError } from '../userError'

type Handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => void

const asId = (v: unknown): number => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1) throw new UserError('Invalid id')
  return n
}

function saved<T>(fn: () => T): { ok: true; value: T } | { ok: false; errors: Record<string, string> } {
  try {
    return { ok: true, value: fn() }
  } catch (err) {
    if (err instanceof SeedValidationError) return { ok: false, errors: err.fields }
    throw err
  }
}

export function registerInboxIpc(handle: Handle): void {
  handle('seeds:list', () => listSeeds())
  handle('seeds:create', (input: SeedMailboxInput) => saved(() => createSeed(input)))
  handle('seeds:update', (id: number, input: SeedMailboxInput) => saved(() => updateSeed(asId(id), input)))
  handle('seeds:delete', (id: number) => deleteSeed(asId(id)))
  handle('seeds:test', async (input: SeedMailboxInput, id?: number) => {
    try {
      return await testSeedConnection(imapConfigFromInput(input, id ? asId(id) : undefined))
    } catch (err) {
      if (err instanceof UserError) return { ok: false, message: err.message, durationMs: 0 }
      throw err
    }
  })
  handle('placement:campaign', (id: number) => campaignPlacement(asId(id)))
  handle('placement:alerts', () => openAlerts())
  handle('placement:resolveAlert', (campaignId: number, accountId: number, decision: 'stop' | 'disable' | 'keep') => {
    if (!['stop', 'disable', 'keep'].includes(decision)) throw new UserError('Unknown decision')
    resolveAlert(asId(campaignId), asId(accountId), decision)
  })
  handle('placement:checkNow', async (id: number) => {
    await getPlacementTester()?.checkNow(asId(id))
    return campaignPlacement(asId(id))
  })
}
