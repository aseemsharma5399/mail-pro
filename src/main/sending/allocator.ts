import type { Strategy } from '@shared/campaigns'

// Chooses which SMTP account sends the next message. Pure: all inputs are
// passed in, so every strategy is unit-tested without a database or network.

export interface AccountState {
  id: number
  status: 'active' | 'disabled' | 'paused' | 'error'
  hourlyLimit: number | null
  dailyLimit: number | null
  weight: number
  /** Attempts in the last 60 minutes (campaign sends + test emails). */
  lastHour: number
  /** Attempts since local midnight. */
  today: number
  /** Epoch ms until which the provider asked us to slow down. */
  cooldownUntil: number | null
  /** A message is being sent on this account right now. */
  busy: boolean
}

export type Unavailable = 'inactive' | 'hourly_limit' | 'daily_limit' | 'cooldown' | 'busy'

export function unavailableReason(a: AccountState, now: number): Unavailable | null {
  if (a.status !== 'active') return 'inactive'
  if (a.cooldownUntil !== null && a.cooldownUntil > now) return 'cooldown'
  if (a.dailyLimit !== null && a.today >= a.dailyLimit) return 'daily_limit'
  if (a.hourlyLimit !== null && a.lastHour >= a.hourlyLimit) return 'hourly_limit'
  // 'busy' is momentary and deliberately not a reason to skip an account: the engine
  // waits for it instead, so round-robin and weighted proportions stay exact.
  return null
}

/** Per-campaign rotation memory (round-robin position, smooth-weighted counters). */
export interface RotationState {
  rrNext: number
  weights: Map<number, number>
}

export const newRotationState = (): RotationState => ({ rrNext: 0, weights: new Map() })
export const copyRotationState = (s: RotationState): RotationState => ({ rrNext: s.rrNext, weights: new Map(s.weights) })

export type Pick =
  | { ok: true; accountId: number }
  | {
      ok: false
      /** 'blocked': no selected account can ever send (all inactive) → pause the campaign.
       *  'wait': accounts exist but are at a limit, cooling down or busy → try again later. */
      kind: 'blocked' | 'wait'
      reasons: Record<number, Unavailable>
    }

export function pickAccount(
  strategy: Strategy,
  orderedIds: number[],
  accounts: Map<number, AccountState>,
  state: RotationState,
  now: number
): Pick {
  const ids = strategy === 'single' ? orderedIds.slice(0, 1) : orderedIds
  const reasons: Record<number, Unavailable> = {}
  const usable: number[] = []
  for (const id of ids) {
    const a = accounts.get(id)
    const r: Unavailable | null = a ? unavailableReason(a, now) : 'inactive'
    if (r) reasons[id] = r
    else usable.push(id)
  }
  if (usable.length === 0) {
    const allInactive = ids.length === 0 || ids.every((id) => reasons[id] === 'inactive')
    return { ok: false, kind: allInactive ? 'blocked' : 'wait', reasons }
  }

  switch (strategy) {
    case 'single':
    case 'manual':
      // Priority order: the first account that can send right now.
      return { ok: true, accountId: usable[0] }

    case 'round_robin': {
      for (let i = 0; i < ids.length; i++) {
        const pos = (state.rrNext + i) % ids.length
        if (usable.includes(ids[pos])) {
          state.rrNext = (pos + 1) % ids.length
          return { ok: true, accountId: ids[pos] }
        }
      }
      return { ok: true, accountId: usable[0] }
    }

    case 'weighted': {
      // Smooth weighted round robin (as used by nginx): proportional and evenly interleaved.
      let total = 0
      let best = usable[0]
      for (const id of usable) {
        const w = Math.max(1, accounts.get(id)!.weight)
        total += w
        const cur = (state.weights.get(id) ?? 0) + w
        state.weights.set(id, cur)
        if (cur > (state.weights.get(best) ?? 0)) best = id
      }
      state.weights.set(best, (state.weights.get(best) ?? 0) - total)
      return { ok: true, accountId: best }
    }
  }
}

/** Milliseconds until an account at a limit or in cooldown can send again (for "waiting until" notes). */
export function nextAvailableIn(a: AccountState, now: number, oldestInLastHour: number | null): number | null {
  const r = unavailableReason(a, now)
  if (r === 'cooldown') return a.cooldownUntil! - now
  if (r === 'hourly_limit' && oldestInLastHour !== null) return Math.max(1000, oldestInLastHour + 3600_000 - now)
  if (r === 'daily_limit') {
    const d = new Date(now)
    const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
    return midnight - now
  }
  return null
}
