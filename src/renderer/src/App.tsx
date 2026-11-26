import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { LicenseStatus, RestoreOutcome } from '@shared/types'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { ErrorBoundary } from './components/ErrorBoundary'
import { NAV_ITEMS, type PageId } from './lib/nav'
import { Dashboard } from './pages/Dashboard'
import { SettingsPage } from './pages/Settings'
import { ComingSoon } from './pages/ComingSoon'
import { SmtpAccounts } from './pages/smtp/SmtpAccounts'
import { Contacts } from './pages/contacts/Contacts'
import { Groups } from './pages/groups/Groups'
import { TemplatesLibrary } from './pages/templates/TemplatesLibrary'
import { TemplateDesignerPage } from './pages/templates/TemplateDesignerPage'
import type { EditorTarget } from './pages/templates/target'
import { confirmLeave } from './lib/navGuard'
import { Campaigns } from './pages/campaigns/Campaigns'
import { SendingQueue } from './pages/queue/SendingQueue'
import { Reports } from './pages/reports/Reports'
import { UsageAnalytics } from './pages/usage/UsageAnalytics'
import { LoginScreen } from './pages/LoginScreen'

const PAGE_KEY = 'msp.lastPage'

function initialPage(): PageId {
  try {
    const saved = localStorage.getItem(PAGE_KEY) as PageId | null
    if (saved && NAV_ITEMS.some((n) => n.id === saved)) return saved
  } catch {
    // Storage may be unavailable; fall back to the dashboard.
  }
  return 'dashboard'
}

export function App() {
  const [page, setPage] = useState<PageId>(initialPage)
  // Group filter handed from Contact Groups to Contacts ("View contacts").
  const [contactsGroup, setContactsGroup] = useState<{ id: number | null; nonce: number }>({ id: null, nonce: 0 })
  // What the Template Designer has open; nonce changes force a fresh editor.
  const [editor, setEditor] = useState<{ target: EditorTarget | null; nonce: number }>({ target: null, nonce: 0 })

  const navigate = (p: PageId) => {
    if (p === page) return
    if (!confirmLeave()) return
    if (p === 'contacts') setContactsGroup((g) => ({ id: null, nonce: g.nonce + 1 }))
    setPage(p)
  }
  const openTemplate = (target: EditorTarget | null) => {
    if (!confirmLeave()) return
    setEditor((e) => ({ target, nonce: e.nonce + 1 }))
    setPage('designer')
  }
  const item = NAV_ITEMS.find((n) => n.id === page)!
  // Licence sign-in: checked on start, on every change from the main process, and every 30 s
  // (the 24-hour sign-in ends without an event).
  const [license, setLicense] = useState<LicenseStatus | null>(null)
  useEffect(() => {
    const load = () => window.api.license.getStatus().then(setLicense).catch(() => undefined)
    load()
    const off = window.api.license.onChanged(load)
    const t = setInterval(load, 30_000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [])
  const locked = !!license?.enforced && license.locked
  // Shown once after the app restarted to apply a restore, on whichever page opens first.
  const [restored, setRestored] = useState<RestoreOutcome | null>(null)
  useEffect(() => {
    window.api.db.restoreResult().then(setRestored).catch(() => undefined)
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(PAGE_KEY, page)
    } catch {
      // ignore
    }
    window.api.app.trackPage(page).catch(() => undefined)
  }, [page])

  return (
    <div className="app">
      <Sidebar
        active={page}
        onNavigate={navigate}
        license={license}
        onLock={() => window.api.license.signOut().then(setLicense)}
      />
      <div className="main">
        <TopBar item={item} />
        <main
          className={`content${page === 'designer' && editor.target ? ' flush' : ''}`}
          key={page === 'contacts' ? `contacts-${contactsGroup.nonce}` : page === 'designer' ? `designer-${editor.nonce}` : page}
        >
          {restored && (
            <div className={`notice app-banner tone-${restored.ok ? 'success' : 'danger'}`} role="status">
              <span className="grow">
                {restored.ok
                  ? `Backup restored.${restored.images ? ` ${restored.images} template image(s) restored.` : ''}${
                      restored.pausedCampaigns ? ` ${restored.pausedCampaigns} campaign(s) were paused; check the Sending Queue before resuming.` : ''
                    }${restored.safetyCopy ? ` Your previous data was saved as ${restored.safetyCopy}` : ''}`
                  : restored.message}
              </span>
              <button className="icon-btn" onClick={() => setRestored(null)} aria-label="Dismiss">
                <X size={15} />
              </button>
            </div>
          )}
          <ErrorBoundary>
            {page === 'dashboard' && <Dashboard onNavigate={setPage} />}
            {page === 'settings' && <SettingsPage />}
            {page === 'smtp' && <SmtpAccounts />}
            {page === 'contacts' && <Contacts initialGroupId={contactsGroup.id} />}
            {page === 'templates' && <TemplatesLibrary onOpen={openTemplate} />}
            {page === 'campaigns' && <Campaigns />}
            {page === 'queue' && <SendingQueue />}
            {page === 'reports' && <Reports />}
            {page === 'usage' && <UsageAnalytics onOpenSettings={() => navigate('settings')} />}
            {page === 'designer' && (
              <TemplateDesignerPage
                target={editor.target}
                onOpen={openTemplate}
                onRetarget={(target) => setEditor((e) => ({ ...e, target }))}
                onBack={() => {
                  if (!confirmLeave()) return
                  setEditor((e) => ({ target: null, nonce: e.nonce + 1 }))
                  setPage('templates')
                }}
              />
            )}
            {page === 'groups' && (
              <Groups
                onOpenGroup={(id) => {
                  setContactsGroup((g) => ({ id, nonce: g.nonce + 1 }))
                  setPage('contacts')
                }}
              />
            )}
            {item.phase > 1 && <ComingSoon item={item} />}
          </ErrorBoundary>
        </main>
      </div>
      {/* Over the app, not instead of it: work in progress is still there after signing in again. */}
      {locked && license && (
        <div className="login-overlay" role="dialog" aria-modal="true">
          <LoginScreen status={license} onSignedIn={setLicense} />
        </div>
      )}
    </div>
  )
}
