# Mail Studio Pro

**Design. Personalise. Deliver.**

A Windows desktop application for permission-based email marketing: contacts and groups, SMTP accounts (Gmail, Outlook, iCloud, custom), a drag-and-drop template designer, campaigns with SMTP rotation, a persistent sending queue, and reports. All data is stored locally. No cloud account or subscription is required.

> Status: **All 8 phases complete** (Phase 8, testing, restore and installer verification, awaits approval). See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md).
>
> **Inbox placement** (did it reach the inbox or spam?) is measured with test mailboxes you own; see the User Guide, section 8.
>
> **Using the app?** Read the [User Guide](docs/USER_GUIDE.md): setup for Gmail, Outlook and iCloud, sending safely, backup and restore, and troubleshooting.

![Dashboard (dark, with test data)](docs/screenshots/dashboard-dark-test-data.png)

## Requirements

| For | Needs |
| --- | --- |
| End users | Windows 10 or 11, 64-bit. Nothing else: Node.js and Python are **not** required. |
| Developers | Node.js 22 or newer (tested with 26.13), npm 10 or newer (tested with 11.20). Python is needed only to regenerate the icon (`scripts/make-icon.py`, Pillow). |

## Commands

```powershell
npm install              # install dependencies
npm run dev              # run with hot reload
npm run build            # compile main, preload and renderer into out/
npm run preview          # run the compiled build
npm run typecheck        # TypeScript check for main and renderer
npm test                 # unit + integration tests (vitest, real local SMTP server)
npm run test:soak        # slow: 5,000-recipient campaign with faults, 100,000-recipient reports
npm run dist:dir         # unpacked Windows build in release/<version>/win-unpacked
npm run dist             # Windows x64 NSIS installer in release/<version>/
```

On npm 11, install scripts are blocked unless they are approved. The project's `allowScripts` already approves `electron-winstaller`. If the Electron binary is missing after `npm install` (`node_modules/electron/dist` does not exist), run:

```powershell
node node_modules/electron/install.js
```

## Building the Windows installer

1. `npm install`
2. `npm run dist`
3. The installer is written to `release/<version>/MailStudioPro-Setup-<version>-x64.exe`.

The installer is an assisted NSIS installer. It installs per user by default, lets the user choose the install directory, and creates Desktop and Start-menu shortcuts. It is not code-signed yet, so Windows SmartScreen will warn about it. Add a certificate (`CSC_LINK` / `CSC_KEY_PASSWORD`) before you distribute it.

User data lives in `%APPDATA%\Mail Studio Pro\` and is kept when the app is upgraded or uninstalled.

## Where data is stored

| Path (under `%APPDATA%\Mail Studio Pro\`) | Contents |
| --- | --- |
| `data\mailstudio.db` | SQLite database (WAL mode) |
| `data\mailstudio.db.pre-vN.bak` | Automatic copy taken before each schema migration |
| `data\before-restore-<time>.db` | Your data as it was just before a restore (the five newest are kept) |
| `assets\` | Images uploaded in the template designer |
| `logs\main-YYYY-MM-DD.log` | Diagnostic logs, kept for 14 days |

SMTP passwords, app passwords and OAuth secrets are encrypted with Electron `safeStorage`, which uses Windows DPAPI and is tied to the Windows user. They are never sent to the renderer. A database copied to another PC or Windows user cannot decrypt them, so those passwords have to be entered again.

## Architecture

```
src/
  main/                 Electron main process (Node)
    index.ts            app lifecycle, single-instance lock, crash logging
    window.ts           BrowserWindow, Windows title-bar overlay, theme
    logger.ts           file + console logging
    db/                 SQLite connection (node:sqlite), migrations, backup and staged restore
    services/           settings, dashboard queries, local analytics
    contacts/           repository (contacts, groups, suppression, custom fields),
                        import/ (streaming CSV/XLSX parse, mapping, batched run), CSV export
    reports/            campaign reports, CSV export, local usage analytics
    inbox/              inbox placement: test mailboxes (IMAP), test copies, inbox/spam checks
    telemetry/          optional anonymous telemetry (off by default; no server configured)
    sending/            engine (background queue worker), allocator (4 rotation strategies),
                        queue service (list, retry, cancel), throttled change notifications
    campaigns/          drafts, audience, review, launch/pause/resume/cancel, per-contact
                        message builder (personalisation, CID images, text part, List-Unsubscribe)
    templates/          repository, HTML sanitiser, local image assets (msp-asset://),
                        thumbnails (hidden script-free window)
    smtp/               accounts (CRUD, usage), transport (nodemailer), error
                        classification, encrypted secrets, service (test, send test)
    licensing/          licence service interface (disabled; see docs/LICENSING.md)
    ipc/                the only bridge the renderer can call
    testing/            screenshot hook (active only when MSP_SCREENSHOT_DIR is set)
  preload/              contextBridge API exposed as window.api (typed)
  renderer/             React + TypeScript UI
    src/pages/          one folder per section (contacts, templates, campaigns, queue, reports, usage, …)
    src/components/     Sidebar, TopBar, cards, error boundary
    src/hooks/          theme provider, theme-aware chart colours
  shared/types.ts       types shared by all three layers
```

Design decisions:

- **SQLite via Electron's built-in `node:sqlite`.** The app has no native modules, so there is nothing to compile or rebuild for Electron. That makes packaging and upgrades simple.
- **Schema migrations** use `PRAGMA user_version`. Each migration runs in a transaction, and the existing database is copied before any migration runs.
- **Security:** `contextIsolation`, `sandbox` and no `nodeIntegration` in the renderer, plus a strict Content-Security-Policy. External links open in the default browser.
- **No simulated numbers.** Every dashboard figure comes from SQL against the local database. "SMTP accepted" means the server accepted the message. It is never presented as inbox delivery.

## Dependencies

| Package | Why |
| --- | --- |
| electron 45 | Desktop runtime. Bundles Node 24, which provides `node:sqlite`. |
| electron-vite 6, vite 8, @vitejs/plugin-react | Build tooling for main, preload and renderer |
| react 19, react-dom 19 | UI |
| recharts 3 | Dashboard charts |
| lucide-react | Icons |
| typescript 5.9, @types/* | Type checking |
| electron-builder 26 | Windows packaging (NSIS) |
| nodemailer 10 | SMTP: connection tests, test emails, and campaign sending later |
| exceljs 4 | Streaming XLSX reading for contact import (runtime dependency) |
| papaparse 5 | Streaming CSV/TSV parsing and CSV export (runtime dependency) |
| grapesjs 0.23 + grapesjs-mjml 1 | Drag-and-drop designer; MJML compiles to responsive, Outlook-safe email HTML (bundled, loaded only when the designer opens) |
| font-awesome 4.7 | Icon font the MJML plugin's style controls use, bundled so nothing loads from a CDN |
| vitest 5 | Unit and integration tests |
| smtp-server 3 (dev only) | Local SMTP server for tests and `scripts/local-smtp-server.mjs` |
| imapflow 2.11.0 (pinned) | IMAP client that checks the test mailboxes for inbox placement (runtime dependency) |
| hoodiecrow-imap 3.3.1 (dev only) | Local IMAP server for placement tests and the inbox lab |

Most code is bundled at build time. exceljs and papaparse are listed under `dependencies`, so they ship inside `app.asar` as normal modules, which makes the archive about 19 MB. They were not bundled because exceljs uses dynamic requires. The npm `xlsx` (SheetJS) package was not used because its npm release is stuck at 0.18.5, which has known vulnerabilities. GrapesJS telemetry is turned off (`telemetry: false`), and the app's Content-Security-Policy would block it anyway.

## Testing helpers

Never test sending with real recipients or live campaigns. Use the local SMTP server, which keeps every message on your PC:

```powershell
node scripts/local-smtp-server.mjs 2525 local-mail
```

Then add a **Custom SMTP** account with host `127.0.0.1`, port `2525`, STARTTLS, username `test@localhost.test`, password `testpass`, and **Allow self-signed certificates** ticked. Every message the server receives is saved as an `.eml` file in `local-mail\`.

- `MSP_E2E_CONTACTS=1`, together with `MSP_SCREENSHOT_DIR`, drives the import wizard in the real app. It generates a messy CSV and a 30,000-row XLSX, times IPC round-trips during the import, exports to CSV, and writes `contacts-e2e-report.json` and screenshots.
- `MSP_E2E_TEMPLATES=1` drives the designer: starter, image upload, merge-tag toolbar, save, device views, preview, MJML code, library actions and export. It writes `templates-e2e-report.json`, including any renderer console errors.
- `MSP_E2E_CAMPAIGNS=1` (with `MSP_E2E_SMTP_PORT` and `MSP_E2E_MAILDIR` pointing at the local SMTP server) walks the 10-step wizard, sends a real test email, confirms, pauses, resumes and cancels. It also checks the received `.eml` file.
- `MSP_E2E_ENGINE=start|resume` sends a 150-recipient round-robin campaign through two local accounts. With `MSP_E2E_CRASH_BEFORE_RECORD=N`, the app is killed (SIGKILL) right after the N-th message is accepted and before it is recorded; the `resume` run then checks recovery. Count the delivered `.eml` files per recipient to confirm there are no duplicates.
- `MSP_E2E_REPORTS=1` (with `MSP_E2E_SMTP_PORT`) sends two real campaigns through the local server, records unsubscribes, exports a campaign CSV and captures Reports, Usage Analytics and the telemetry preview in both themes. Start the server with `MSP_SMTP_USERS="second@localhost.test:pass2"` and `MSP_SMTP_REJECT="gone1@localhost.test,gone2@localhost.test"` (addresses the server rejects as non-existent). It writes `reports-e2e-report.json`.
- `MSP_TELEMETRY_ENDPOINT=<url>` points the optional telemetry at a test collector (https, or http on localhost only). Without it nothing is ever sent.
- `MSP_E2E_RESTORE=1` backs up through the Settings button, adds data, restores through the UI, lets the app restart itself, then checks the data and the banner. It writes `restore-e2e-report.json`.
- `MSP_E2E_PLACEMENT=1` (with `MSP_E2E_PLACEMENT_FAST=1`, `MSP_E2E_SMTP_PORT` and `MSP_E2E_IMAP_PORT`) runs the inbox placement scenario against the local mail lab: `MSP_SMTP_USERS="second@localhost.test:pass2" MSP_LAB_IMAP_PORT=<port> MSP_LAB_JUNK_FROM="second@localhost.test" node scripts/local-smtp-server.mjs <smtp-port> <dir>`.
- `npm test` runs 142 tests; `npm run test:soak` runs the long soak and large-data tests (about 5 minutes). They cover validation, provider presets and error classification, plus real STARTTLS, SSL and authentication against an in-process SMTP server, and the account repository and service on an in-memory database.
- `MSP_E2E_SMTP_PORT=<port>`, together with `MSP_SCREENSHOT_DIR`, runs an end-to-end SMTP scenario in the real app against the local server. It writes `smtp-e2e-report.json` and screenshots.
- `MSP_USER_DATA=<folder>` runs the app against a throwaway profile instead of `%APPDATA%`.
- `MSP_SCREENSHOT_DIR=<folder>` captures Dashboard, Settings, Contacts and SMTP Accounts in both themes, then quits.
- `scripts/seed-test-data.cjs <db>` fills a test database with known rows. The expected totals are printed so they can be compared with the dashboard. The script refuses any path that does not contain "test".

```powershell
$env:MSP_USER_DATA="$env:TEMP\msp-test"; $env:MSP_SCREENSHOT_DIR="$env:TEMP\msp-test\shots"; npm run preview
```
