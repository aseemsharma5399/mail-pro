import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { PLACEMENT_LABELS, SEED_PRESETS, type CampaignPlacement, type PlacementStatus } from '@shared/inbox'
import { Card } from '../../components/Card'
import { InboxHero, PlacementBar, rateText, rateTone } from '../../components/InboxPlacement'
import { errorMessage, useToast } from '../../components/Toast'
import { formatDateTime } from '../../lib/format'
import { SeedMailboxesDrawer } from '../inbox/SeedMailboxes'
import { useQueueLive } from '../queue/SendingQueue'
import { PlacementRounds } from './PlacementRounds'
import { AccountAlerts, AlertHistory } from '../../components/AccountAlerts'

const STATUS_TONE: Record<PlacementStatus, string> = {
  queued: 'neutral',
  sent: 'info',
  inbox: 'success',
  spam: 'danger',
  other: 'warning',
  not_found: 'danger',
  send_failed: 'neutral',
  check_failed: 'neutral'
}

/** Inbox placement for one campaign: headline rate, per account, and every test copy. */
export function CampaignPlacementCard({ campaignId }: { campaignId: number }) {
  const [p, setP] = useState<CampaignPlacement | null>(null)
  const [seeds, setSeeds] = useState(0)
  const [busy, setBusy] = useState(false)
  const [manage, setManage] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    const [placement, list] = await Promise.all([window.api.placement.campaign(campaignId), window.api.seeds.list()])
    setP(placement)
    setSeeds(list.filter((s) => s.enabled).length)
  }, [campaignId])
  useEffect(() => {
    load()
    const t = setInterval(load, 20_000) // results arrive over the following hour
    return () => clearInterval(t)
  }, [load])
  useQueueLive(load, 3000)

  async function checkNow() {
    setBusy(true)
    try {
      setP(await window.api.placement.checkNow(campaignId))
    } catch (err) {
      toast('danger', 'Could not check the test mailboxes', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (!p) return null
  const seedsInTest = new Set(p.checks.map((c) => c.seedEmail)).size
  return (
    <>
      <InboxHero counts={p.counts} seedMailboxes={seedsInTest || seeds} scope="this campaign" onManage={() => setManage(true)} />
      {!p.enabled && p.checks.length === 0 && (
        <div className="notice tone-warning report-note">
          <span>The inbox test was turned off for this campaign.</span>
        </div>
      )}
      <AccountAlerts campaignId={campaignId} onChanged={load} />
      <AlertHistory actions={p.actions} />
      {p.actions.length === 0 && (
        <p className="muted small spam-rule-line">
          Alerts: an account landing in spam in 2 tests in a row, or 100 failed attempts in a row.{' '}
          {p.spamAction === 'remove_account' ? 'Such an account is also taken out of this campaign automatically.' : 'You decide what to do when it happens.'}
        </p>
      )}
      {p.enabled && p.checks.length === 0 && (
        <div className="notice tone-warning report-note">
          <span>No test mailboxes were set up when this campaign was confirmed, so its inbox placement was not measured. Add test mailboxes for future campaigns.</span>
        </div>
      )}
      {p.checks.length > 0 && (
        <div className="grid-2">
          <Card title="Inbox placement by sending account" subtitle="Each account's test copies, checked in the test mailboxes">
            <table className="table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">Inbox rate</th>
                  <th style={{ width: '38%' }}>Inbox · spam · other · not delivered</th>
                </tr>
              </thead>
              <tbody>
                {p.byAccount.map((a) => (
                  <tr key={a.accountId ?? a.name}>
                    <td>{a.name}</td>
                    <td className="num">
                      <strong className={`tone-text-${rateTone(a.counts)}`}>{rateText(a.counts)}</strong>{' '}
                      <span className="muted small">
                        {a.counts.inbox}/{a.counts.measured || 0}
                      </span>
                    </td>
                    <td>
                      <PlacementBar c={a.counts} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {p.byProvider.length > 1 && (
              <p className="muted small placement-providers">
                By mailbox provider:{' '}
                {p.byProvider.map((x) => `${SEED_PRESETS[x.provider as keyof typeof SEED_PRESETS]?.label ?? x.provider} ${rateText(x.counts)}`).join(' · ')}
              </p>
            )}
          </Card>
          <Card
            title="Test copies"
            subtitle="Where each copy landed"
            action={
              p.counts.pending > 0 ? (
                <button className="btn btn-sm btn-ghost" onClick={checkNow} disabled={busy}>
                  <RefreshCw size={14} className={busy ? 'spin' : ''} /> Check now
                </button>
              ) : undefined
            }
          >
            <div className="table-scroll placement-checks">
              <table className="table">
                <thead>
                  <tr>
                    <th>Test mailbox</th>
                    <th>From account</th>
                    <th>Result</th>
                    <th>Checked</th>
                  </tr>
                </thead>
                <tbody>
                  {p.checks.map((c) => (
                    <tr key={c.id} title={c.detail ?? ''}>
                      <td>
                        {c.seedName}
                        <div className="muted small">
                          {c.seedName !== c.seedEmail ? `${c.seedEmail} · ` : ''}
                          {c.round === 1 ? 'start' : `test ${c.round}`}
                        </div>
                      </td>
                      <td>{c.accountName}</td>
                      <td>
                        <span className={`badge tone-${STATUS_TONE[c.status]}`}>{PLACEMENT_LABELS[c.status]}</span>
                        {c.folder && c.status !== 'inbox' && <div className="muted small">{c.folder}</div>}
                        {c.detail && (c.status === 'send_failed' || c.status === 'check_failed' || c.status === 'queued') && <div className="muted small error-cell">{c.detail}</div>}
                      </td>
                      <td className="small">{c.checkedAt ? formatDateTime(c.checkedAt) : c.sentAt ? 'Sent ' + formatDateTime(c.sentAt) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
      {p.checks.length > 0 && (p.retestEvery > 0 || p.rounds.length > 1) && <PlacementRounds p={p} />}
      {manage && <SeedMailboxesDrawer onClose={() => setManage(false)} onChanged={load} />}
    </>
  )
}
