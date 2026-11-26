import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Ban, Play, UserX } from 'lucide-react'
import type { PlacementAction } from '@shared/inbox'
import { errorMessage, useToast } from './Toast'
import { formatDateTime } from '../lib/format'
import { useQueueLive } from '../pages/queue/SendingQueue'

/**
 * Accounts that need a decision: landed in spam in two inbox tests in a row, or 100 sending
 * attempts in a row failed. Shown wherever the user watches sending.
 */
export function AccountAlerts({ campaignId, onChanged }: { campaignId?: number; onChanged?: () => void }) {
  const [alerts, setAlerts] = useState<PlacementAction[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const toast = useToast()
  const load = useCallback(async () => {
    const all = await window.api.placement.alerts()
    setAlerts(campaignId ? all.filter((a) => a.campaignId === campaignId) : all)
  }, [campaignId])
  useEffect(() => {
    load()
    const t = setInterval(load, 20_000)
    return () => clearInterval(t)
  }, [load])
  useQueueLive(load, 2000)

  async function decide(a: PlacementAction, decision: 'stop' | 'disable' | 'keep') {
    setBusy(`${a.campaignId}:${a.accountId}`)
    try {
      await window.api.placement.resolveAlert(a.campaignId, a.accountId, decision)
      toast(
        'success',
        decision === 'stop' ? `${a.accountName} is no longer used in “${a.campaignName}”` : decision === 'disable' ? `${a.accountName} is disabled` : a.campaignActive === false ? 'Alert dismissed' : `Kept sending with ${a.accountName}`,
        decision === 'stop' ? 'The rest of the campaign goes through its other accounts.' : decision === 'disable' ? 'It will not send for any campaign until you enable it again on the SMTP Accounts page.' : 'You will be alerted again if it happens again.'
      )
      await load()
      onChanged?.()
    } catch (err) {
      toast('danger', 'Could not apply the decision', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  if (alerts.length === 0) return null
  return (
    <div className="account-alerts" role="alert">
      {alerts.map((a) => (
        <div key={`${a.campaignId}:${a.accountId}:${a.key}`} className="account-alert">
          <AlertTriangle size={18} />
          <div className="grow">
            <div className="account-alert-title">
              {a.reason === 'spam' ? 'Landing in spam' : 'Sending keeps failing'}: <strong>{a.accountName}</strong>
              {!campaignId && <> in “{a.campaignName}”</>}
              {a.campaignActive === false && <span className="muted small"> · campaign finished</span>}
            </div>
            <div className="small">
              {a.summary}. <span className="muted">{formatDateTime(a.at)}</span>
            </div>
          </div>
          <div className="btn-row">
            {a.campaignActive !== false && (
              <button className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => decide(a, 'stop')} title="The rest of this campaign goes through its other accounts">
                <UserX size={14} /> Stop using it in this campaign
              </button>
            )}
            <button className={`btn btn-sm${a.campaignActive === false ? ' btn-primary' : ''}`} disabled={busy !== null} onClick={() => decide(a, 'disable')} title="Pause this account for every campaign">
              <Ban size={14} /> Disable account everywhere
            </button>
            <button className="btn btn-sm btn-ghost" disabled={busy !== null} onClick={() => decide(a, 'keep')}>
              <Play size={14} /> {a.campaignActive === false ? 'Dismiss' : 'Keep sending'}
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

const KIND_TEXT: Record<PlacementAction['kind'], string> = {
  alert: 'alert raised',
  removed: 'taken out of this campaign automatically',
  paused_campaign: 'it was the last account, so the campaign was paused',
  removed_by_user: 'you stopped using it in this campaign',
  disabled_by_user: 'you disabled the account',
  kept: 'you kept sending with it'
}

/** History of alerts and decisions for one campaign (in its report). */
export function AlertHistory({ actions }: { actions: PlacementAction[] }) {
  if (actions.length === 0) return null
  return (
    <div className="notice tone-warning report-note spam-actions-note">
      <span>
        <strong>Account alerts in this campaign</strong>
        <ul>
          {actions.map((a, i) => (
            <li key={i}>
              {a.accountName}: {a.summary} — <em>{KIND_TEXT[a.kind]}</em> <span className="muted">{formatDateTime(a.at)}</span>
            </li>
          ))}
        </ul>
      </span>
    </div>
  )
}
