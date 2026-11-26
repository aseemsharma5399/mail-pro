import type { QueueQuery } from '@shared/queue'
import { setSetting } from '../services/settings'
import { getEngine } from '../sending/engine'
import { cancelItems, listQueue, queueCounts, retryItems } from '../sending/queue'
import { UserError } from '../userError'

type Handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => void

const ids = (v: unknown): number[] => {
  if (!Array.isArray(v)) throw new UserError('Expected a list of ids')
  return v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 10000)
}

export function registerQueueIpc(handle: Handle, notify: () => void): void {
  handle('queue:list', (q: QueueQuery) => listQueue(q ?? {}))
  handle('queue:counts', () => queueCounts())
  handle('queue:retry', (list: number[]) => {
    const r = retryItems(ids(list))
    notify()
    return r
  })
  handle('queue:cancel', (list: number[]) => {
    const r = cancelItems(ids(list))
    notify()
    return r
  })
  handle('engine:status', () => {
    const e = getEngine()
    if (!e) return { paused: false, inFlight: 0, sentLastHour: 0, running: [], recoveredOnStart: 0, accounts: [] }
    return { ...e.status(), accounts: e.accountAvailability() }
  })
  handle('engine:setPaused', (paused: boolean) => {
    setSetting('sendingPaused', paused === true)
    notify()
  })
}
