# Development status

_Last updated: 2026-11-26_

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Foundation: Electron, React, TypeScript, shell, dashboard, themes, SQLite | ✅ Approved |
| 2 | SMTP account management (Gmail, Outlook, iCloud, custom) | ✅ Approved |
| 3 | Contacts, groups, CSV/XLSX import, suppression | ✅ Approved |
| 4 | Template designer (GrapesJS) and library | ✅ Approved |
| 5 | Campaign wizard, personalisation, scheduling | ✅ Approved |
| 6 | SMTP rotation engine and persistent queue | ✅ Approved |
| 7 | Reports, usage analytics, optional cloud telemetry | ✅ Approved |
| 8 | Full testing, restore, installer verification, docs | ✅ Complete, awaiting approval |
| Future | Licensing server and enforced activation | 🧩 Architecture prepared (docs/LICENSING.md) |

## Phase 1 — delivered

**Environment:** Windows 11 Pro 10.0.26300 x64, Node 26.13.0, npm 11.20.0, D: 641 GB free, C: 78 GB free.

- Electron 45, electron-vite and React 19 with TypeScript (strict). Main, preload and renderer are split, and the IPC API is typed.
- Frameless window with the native Windows title-bar overlay. Its colours follow the theme.
- Sidebar with all 11 sections, grouped into Overview, Audience, Sending, Content, Insights and System. The last page is remembered.
- Dark, light and system themes, persisted in SQLite. Toggle from the top bar or Settings. Charts re-colour with the theme.
- **Dashboard.** Eight live stat cards. Charts for daily activity (14 days), monthly activity (12 months), SMTP account usage, campaign performance and success vs failure. Also the queue status breakdown, the recent-campaigns table and the account-wise usage table. It refreshes every 15 seconds and on demand. Empty states say clearly that there is no data yet; nothing is simulated.
- **SQLite foundation** (`node:sqlite`, WAL, foreign keys). The schema v1 tables are settings, contacts, contact groups and members, suppression list, SMTP accounts, templates, campaigns, send queue, send history and analytics events. Migrations are versioned and run in transactions, with an automatic pre-migration backup.
- **Settings:** theme, sending defaults (sender, strategy, rate), local analytics toggle, cloud telemetry opt-in (stored only; no data is sent yet), database backup (`VACUUM INTO`), open data and log folders, diagnostics and licence status.
- **Local analytics events:** app launch (with startup time), page views, quit, backups, renderer crashes, IPC errors.
- **Reliability:** single-instance lock, uncaught-error logging, renderer crash auto-reload, React error boundary, 14-day rotating logs, database integrity check at startup.
- **Licensing preparation:** a provider interface, a development provider and an installation id. Disabled by default and isolated from all business logic.
- **Packaging:** `electron-builder.yml` for an NSIS x64 installer with shortcuts and user data kept on uninstall, plus the app icon.

## Phase 1 — verification performed

| Check | Result |
| --- | --- |
| `npm run typecheck` (main and renderer) | Pass, 0 errors |
| `npm run build` | Pass |
| Fresh start: migration v1 applied, DB created, installation id generated | Pass (log) |
| Dashboard with empty DB | Renders empty states; all counts 0 |
| Dashboard with seeded test DB (`scripts/seed-test-data.cjs`) | All totals match expected: contacts 25, groups 2, accounts 2 (1 active), active campaigns 1, processed 17, accepted 14, failed 3, bounced 1, pending 8; per-campaign and per-account rows correct |
| Bug found and fixed in testing | Bounce events had been counted as extra failed sends in the charts and account usage |
| Theme switch through the UI (dark → light → back) | Pass, persisted |
| `npm run dev` (hot reload) | Pass |
| Packaged `win-unpacked\Mail Studio Pro.exe` | Launches, opens the DB, renders all screens |
| App archive size | 1.9 MB (all dependencies bundled; no runtime node_modules) |

| `npm run dist` | Pass: `release/0.1.0/MailStudioPro-Setup-0.1.0-x64.exe` (about 116 MB, unsigned) |

Not yet verified: running the NSIS installer interactively (install, shortcuts, uninstall). That is scheduled for phase 8.

## Known limitations / notes

- Sections from phase 2 onward show a "Planned for phase N" page. These pages have no inert buttons.
- Database restore is planned for phase 8. Backup works now.
- The cloud telemetry toggle only stores the preference. The sender is built in phase 7.
- The installer is unsigned, so SmartScreen will warn until a code-signing certificate is added.
- The renderer bundle is about 1.8 MB (Recharts and icons). That is acceptable for desktop; code splitting can follow later.

## Phase 2 — delivered

- **Providers:** Gmail, Outlook/Microsoft, iCloud and Custom. Presets fill in host, port 587 and STARTTLS, and limit sign-in to the methods each provider supports. Plain password is not offered for Gmail; iCloud allows only an app-specific password.
- **Sign-in guidance on every provider:** when an app password is required, when OAuth2 is required, and what Microsoft's basic-auth retirement means. Limits guidance points users to the provider's own published limits; no quotas are invented.
- **Account fields:** name, sender name and email, reply-to, host, port, encryption (STARTTLS, SSL/TLS, none with a warning), username, sign-in method (password, app password, OAuth2 refresh token), hourly and daily limits, rotation weight, and self-signed certificates (custom servers only).
- **Actions:** add, edit (a blank password keeps the saved one), delete (with confirmation; campaign history is kept), enable/disable, test connection (saved or unsaved), send a test email, and a details drawer with statistics, usage against limits, recent errors, sending history and an activity log.
- **Security:** secrets are encrypted with Windows DPAPI through Electron safeStorage and never reach the renderer. Certificates are verified unless self-signed is explicitly allowed. TLS 1.2 is the minimum.
- **Error classification** (`smtp/errors.ts`): auth, TLS, connection, timeout, rate limit, rejected and config errors. Each carries a retry decision, a pause-account decision and a plain-language hint. The phase 6 rotation engine will reuse this.
- **Usage tracking:** campaign sends and successful test emails count toward an account's hourly and daily usage. Bounce reports don't. Test emails are refused once a configured limit is reached.
- **Schema v2 migration:** new account columns and an `smtp_account_events` table.
- **Development tools:** the local SMTP catcher (`scripts/local-smtp-server.mjs`) and the vitest suite.

## Phase 2 — verification performed

| Check | Result |
| --- | --- |
| `npm test` (vitest) | 40/40 pass: validation (8), error classification (9), transport against a local SMTP server (10: STARTTLS, implicit SSL, wrong password → auth, self-signed rejected unless allowed, closed port → connection, headers/envelope, rejected recipient), repository and service (13) |
| Bug found by tests and fixed | TLS failed for every server entered as an IP address (Node rejects an IP as SNI server name) |
| `npm run typecheck`, `npm run build` | Pass |
| Migration v1 → v2 on the Phase 1 seeded database | Pass, `mailstudio.db.pre-v2.bak` written |
| End-to-end in the **packaged EXE** against the local SMTP server | Invalid input returns field errors. The unsaved and saved tests pass. Wrong password → `auth`. Test email received by the server. A disabled account refuses to send. Usage updates. |
| Secret handling | The account list sent to the renderer has no secret fields; the password string is absent. The DB holds DPAPI (`v10`) ciphertext only. |
| Screens checked in dark and light | Empty state, account list, add form (Gmail and Outlook guidance), validation errors, details drawer |

Not tested against live Gmail, Outlook or iCloud servers. That needs your own accounts and app passwords. The protocol paths they use (STARTTLS on 587, AUTH, TLS verification) are covered by the local tests.

## Phase 2 — known limitations

- **OAuth2** works by pasting a client ID, client secret and refresh token from an app you register with Google Cloud or Microsoft Entra. A built-in browser sign-in flow would need a registered Mail Studio Pro app identity for each provider; it is planned as a follow-up.
- The seeded Phase 1 test data shows a Gmail account with "Password" sign-in. That row was inserted directly into the test database; the UI does not allow it.

## Phase 3 — delivered

**Contacts page**
- Fields: email, first and last name, company, phone, country, custom fields, subscription status, consent source and consent date.
- Add, edit and delete contacts. Emails are normalised, and a second contact with the same email is refused.
- Search across name, email, company, phone and country. Every word must match, and `%`/`_` are treated as literal characters.
- Filters by status (including "can be emailed" and "on the suppression list"), group and missing consent. Five sort orders and 50 per page.
- Summary pills at the top act as one-click filters, including a count of contacts with no consent recorded.
- Bulk actions on the selected rows or on every matching contact: add to or remove from a group, unsubscribe, delete (with confirmation).
- CSV export of everything matching the current filters, including custom fields and group names. It is written as UTF-8 with a BOM so Excel shows accents correctly.

**Import wizard**
- Steps: choose file → map columns → options → summary.
- Files: CSV, TSV or TXT (comma, semicolon, tab or pipe; UTF-8, UTF-16 or Windows-1252) and XLSX (first worksheet; dates, rich text, hyperlinks and formulas read correctly). `.xls` and corrupt files get a clear message.
- Columns are matched automatically from common heading names. Any column can be ignored or mapped to an existing or new custom field. "Full name" is split into first and last name.
- Existing contacts can be skipped, have only their empty fields filled, or be updated from the file.
- Imported contacts can go into an existing or new group. New contacts default to subscribed or pending.
- If the file has no consent columns, you supply a consent source and date for the whole import. Date order is configurable: D/M/Y, M/D/Y or Y-M-D.
- Importing requires a confirmation of permission or another legal basis.
- Large files are streamed and written in transactions of 500 rows, with progress shown and a Stop button.
- The summary lists rows not imported with their real row numbers, and those rows can be saved as a CSV.
- Every import is recorded in `contact_imports`.

**Groups page**
- Create, rename (names are unique, ignoring case) and delete. Deleting can optionally remove contacts that are in no other group.
- Each card shows members, how many can be emailed, and how many are excluded. "View contacts" opens Contacts filtered to that group.

**Suppression list**
- Add addresses in bulk with a reason: manual, unsubscribed, bounced or complaint. Search and remove entries.
- Unsubscribe, bounce and complaint statuses are synced automatically.

**Compliance rules enforced in code**
- An import can never re-subscribe an unsubscribed, bounced or suppressed address. An explicit opt-out in the file always applies.
- Removing an address from the suppression list does not re-subscribe the contact.
- Re-subscribing from a contact's record requires ticking a confirmation that the person gave fresh permission.
- "Can be emailed" means subscribed and not on the suppression list. Phase 5 campaigns will use exactly this rule.
- A subscribed contact must have a consent source.

**Schema v3:** `custom_field_defs`, `contacts.search_text`, new indexes, and the `contact_imports` table.

## Phase 3 — verification performed

| Check | Result |
| --- | --- |
| `npm test` | 63/63 pass. 23 new: mapping and parsing (headers, statuses, D/M vs M/D dates, name splitting), files (UTF-8 BOM with semicolons and quoted delimiters, Latin-1, UTF-16 tab-separated, blank and duplicate headers, XLSX dates/rich text/hyperlinks/formulas, `.xls` and corrupt XLSX), import (validation, in-file duplicates, true row numbers past blank rows, all 3 duplicate modes, opt-outs never re-subscribed, custom fields, permission gate), contacts (search with escaping, filters, sort, paging, suppression sync, groups, bulk by query, export) |
| 100,000-row CSV import (unit test) | 2.1 s |
| Bugs found by tests and fixed | (1) Blank rows were dropped before numbering, so reported row numbers drifted. (2) papaparse failed to detect the delimiter in UTF-16 tab files; it is now detected explicitly. (3) Default consent dates used the UTC day instead of the local day. (4) Plain dates were parsed as UTC instants. |
| End-to-end through the real wizard UI, in the **packaged EXE** | Messy semicolon CSV: 9 created, 1 duplicate and 2 invalid rows reported with correct row numbers, and the pre-blocked address kept unsubscribed. 6 can be emailed, D/M dates parsed, custom "Plan" stored, new group created, search works. |
| Large XLSX through the app (30,000 rows) | Imported in about 1 s. While it ran, a renderer-to-main round-trip took at most 21 ms, so the UI never froze. |
| Export | 30,009 contacts plus header; the custom field appears as a column |

## Phase 3 — known limitations

- Only the first worksheet of an XLSX file is imported. Multi-sheet selection can be added if needed.
- Contact deletion is permanent; there is no recycle bin. A backup from Settings can restore the data.
- Search uses SQL `LIKE` on a lower-cased search column. It takes milliseconds at 100k contacts. Full-text search could be added for much larger lists.

## Phase 4 — delivered

**Template Designer** (GrapesJS + MJML, loaded only when opened)
- **Blocks:**
  - Heading, Paragraph and Logo.
  - 1, 2 and 3 columns, Colour section, Hero and Wrapper (background sections).
  - Image, Button, Divider, Spacer, Social links, Navbar.
  - Footer and Unsubscribe link.
- **Styling:** the style manager covers typography (font, size, colour, alignment), dimensions (padding, spacing) and decorations (background, border radius). Button styling works the same way.
- **Images:** upload PNG, JPEG, GIF or WebP up to 5 MB. Files are stored locally under `%APPDATA%\Mail Studio Pro\assets` and de-duplicated by content hash. The file type is checked from the bytes, and SVG is refused.
- **Personalisation:** a dropdown in the text toolbar inserts `{{first_name|there}}`-style tags for contact fields, custom fields and sender fields.
- **Toolbar:** name, default subject, preheader, desktop/tablet/mobile views, undo/redo, MJML source (view, edit and apply), preview, and save (Ctrl+S).
- **Unsaved work:** you are asked before leaving a template with unsaved changes.
- **Starters:** Blank, Newsletter, Announcement, Plain letter, and HTML code. Each is mobile-friendly, uses web-safe fonts and includes an unsubscribe link.

**HTML templates:** a code editor (Tab indents, Ctrl+S saves) with a live preview in desktop or mobile width.

**Templates Library**
- Grid of thumbnails rendered in a hidden, script-free window.
- Search, edit, preview, duplicate (unique "(copy N)" names), rename, delete with confirmation, and set as the default template (also selectable in Settings).
- Import `.html` (HTML editor) or `.mjml` (designer).
- Export HTML with local images embedded, so the file works on its own.

**Preview:** sandboxed frame with desktop and mobile widths. You can personalise as sample data, as a contact with no details (to see the fallbacks), or as any real contact. The inbox line shows the subject and preheader. Template checks run alongside.

**Personalisation engine** (`shared/templates.ts`)
- Syntax: `{{key}}` or `{{key|fallback}}`. Fallbacks can be quoted, and entity-encoded fallbacks are decoded.
- Contact values are HTML-escaped, so contact data can never inject markup.
- Covers contact, custom and system fields: `unsubscribe_url`, `sender_name`, `sender_email`, `current_year`.
- The preheader is inserted as hidden inbox preview text.

**Template checks:** a missing `{{unsubscribe_url}}` is an error. Warnings cover unknown fields, HTML over about 102 KB (Gmail clips it), `http://` images, images without alt text, and a missing subject.

**Safety**
- Stored HTML is cleaned of scripts, event handlers, `javascript:` URLs, iframes and embeds, and meta refresh tags. Outlook conditional comments are kept.
- Every preview is a sandboxed iframe, and the GrapesJS canvas does not run scripts.
- GrapesJS's built-in telemetry to app.grapesjs.com is turned off.

**For sending (Phase 5):** `inlineAssetsForSending()` turns local images into CID inline attachments, so emails need no image hosting.

**Schema v4:** template `editor_type`, `mjml`, `preheader` and `thumbnail` columns, plus a `template_assets` table.

## Phase 4 — verification performed

| Check | Result |
| --- | --- |
| `npm test` | 77/77 pass. 14 new: merge tags (fallbacks, quoted and entity fallbacks, HTML escaping and an injection attempt, unknown tags), template checks, sanitiser (scripts, handlers, `javascript:`, iframes, refresh; layout and styles kept), assets (hash de-duplication, file-type sniffing, SVG refused, path traversal blocked, CID conversion, data-URI export), repository (v4, sanitised save, editor type locked, unique copy names, invalid design JSON) |
| End-to-end designer run in the **packaged EXE** | Newsletter starter loads; all 21 blocks are present; personalisation dropdown is in the text toolbar; uploaded logo shows in the canvas and preview; save works; mobile preview stacks columns; the preview personalises ("Hi Alex") with no problems flagged |
| Compiled output | `{{first_name\|there}}` survives MJML compilation intact; `href="{{unsubscribe_url}}"` intact; responsive `@media` CSS and Outlook `<!--[if mso]>` code present |
| Library | Thumbnail generated; duplicate, rename and delete work; export embeds images as data URIs with no local URLs; default template flag |
| HTML template safety | Script, `onclick` and `javascript:` removed; MSO conditional comment kept |
| Renderer console during the run | No errors |
| Bugs found and fixed | (1) GrapesJS tried to send telemetry to app.grapesjs.com (blocked by the CSP); now turned off. (2) The first save of a new template unmounted the editor. (3) Leaving the designer while editing text threw an error. (4) The MJML style-defaults block was drawn as an empty button on the canvas. (5) Duplicate device and undo controls from the plugin were removed. (6) Code-font ligatures garbled `<!--`. (7) Library card buttons overflowed. |

The last renderer-only fix (exiting text editing before teardown) was verified in the dev build. The packaged run before it passed everything except that one console error.

## Phase 4 — known limitations

- MJML's social-link icons load from mailjet.com when the email is opened. Replace them with your own images if you prefer.
- Previews use Chromium. Outlook for Windows renders differently, which is why MJML's Outlook-specific code is kept. Always send a test email (Phase 5) before a campaign.
- A designer template can't be converted into an HTML template, or the other way round. Export the HTML and import it as an HTML template if you need hand edits.
- The unsubscribe method (mailto or your own URL) is chosen in Phase 5. Until then `{{unsubscribe_url}}` renders as `#unsubscribe-preview` in previews.

## Phase 5 — delivered

**Campaign wizard** (ten steps, saved as a draft on every step; any finished step can be revisited)

1. **Name.**
2. **Recipients.** Choose a group. It shows who will receive the campaign and why the rest are excluded: unsubscribed, bounced or complained, pending, or suppressed.
3. **Sender.**
   - Sender name.
   - From address: each account's own address (recommended), or one fixed address with a warning.
   - Optional reply-to.
4. **Subject.** Personalisation chips, a preheader, and an inbox preview. It warns about spam-like subjects: all capitals, "!!!", trigger words, and length.
5. **Template.** Thumbnail picker and a full preview.
6. **Sending accounts.**
   - Choose round robin, weighted (shows each account's weight), manual priority order (reorder with up/down), or a single account.
   - Each account's usage and limits are shown.
7. **Schedule and rate.**
   - Send as soon as possible, or at a chosen local date and time.
   - Set a campaign-wide emails-per-hour cap.
   - A capacity estimate combines the campaign rate, the accounts' hourly limits and what each account can still send today.
8. **Test email.** Sent for real through a selected account.
   - The subject is prefixed with [TEST].
   - It is personalised as the matching contact, or with sample data.
   - It counts toward that account's limits.
9. **Review.** Every setting, plus blocking problems and warnings.
10. **Confirm.** The summary required by the spec: total and excluded recipients, accounts, rotation, subject, schedule and rate. A permission confirmation is needed before you can schedule or start.

**Confirming a campaign:**
- Freezes the template HTML, the preheader and the unsubscribe settings, so editing the template afterwards changes nothing.
- Writes every sendable contact into the persistent `send_queue` as pending, with a start time.
- Marks the campaign Scheduled.

**Campaigns page:**
- History table with status, recipients, a progress bar, the schedule, and Continue, Pause, Resume, Cancel (confirmed; unsent emails are cancelled), Duplicate (as a new draft) and Delete (drafts and finished campaigns only).
- Detail view with counts, settings and the recipient queue.

**The message each contact receives** (`main/campaigns/message.ts`, reused by the Phase 6 engine)
- Subject, body and preheader are personalised. Contact data is HTML-escaped.
- `{{unsubscribe_url}}` and `{{company_address}}` are filled in.
- Local images are attached inline (CID).
- A plain-text version is generated from the HTML.
- From and To carry display names, and Reply-To is set if given.
- Unsubscribe headers:
  - Email method: a `List-Unsubscribe: <mailto:…>` header.
  - HTTPS page method: the page URL plus mailto, and `List-Unsubscribe-Post` for one-click (Gmail/Yahoo bulk-sender rules).
- Line breaks and control characters are stripped from subjects and names, so header injection is blocked.

**Settings: Unsubscribe and compliance**
- Choose how people unsubscribe: by emailing you, or through a page on your website (with `{{email}}`, `{{contact_id}}` and `{{campaign_id}}` placeholders).
- Set the address that receives unsubscribe requests.
- Set your company postal address.

**Schema v5:** campaign columns for the preheader, wizard step, test email, launch time, and the frozen template and settings.

## Phase 5 — verification performed

| Check | Result |
| --- | --- |
| `npm test` | 87/87 pass. 10 new: plain-text conversion; message builder (personalisation, escaping, header injection, unsubscribe header via email and via an https page, one-click, CID); audience counts; draft defaults and review problems; a **real test email** through the local SMTP server (raw message checked for subject, List-Unsubscribe, text and HTML parts, Content-ID image); launch snapshot (only sendable contacts queued; later template edits don't change it); status transitions; past-schedule check; capacity maths |
| End-to-end through the wizard UI, in the **packaged EXE** | All 10 steps. Audience: 3 receive, 2 excluded. Spam warning shown for "!!!". The test email was delivered to the local server as "[TEST] Ana, our spring offer is here" from "Acme Marketing", to "Ana Tester", with List-Unsubscribe, text and HTML parts, the inline logo, the postal address, and no local URLs. Confirm queued 3; Pause → Resume → Cancel moved all 3 to cancelled; Duplicate created a draft |
| Renderer console during the run | No errors |

## Phase 5 — known limitations

- **Nothing goes to campaign recipients until Phase 6.** Confirmed campaigns wait in the persistent queue, and the app says so on the Campaigns page. Test emails do send.
- Unsubscribes by email arrive in your inbox, and you add them to the suppression list yourself. Reading that mailbox automatically (IMAP) is not planned.
- With the page method, your website has to record unsubscribes and accept the one-click POST request; Mail Studio Pro does not host a page. Importing those addresses into the suppression list is a manual step.

## Phase 6 — delivered

**Sending engine** (`main/sending/engine.ts`)
- Runs in the main process as a background worker. Network sends are asynchronous, and database work is short and batched, so the UI never waits on it: round-trips measured under 6 ms while sending.
- **Starting campaigns:** scheduled campaigns start at their time. Running campaigns are worked in order, and a campaign is marked completed (or failed, if nothing was accepted) when its queue is empty.
- **Rotation** (`allocator.ts`, pure and unit-tested):
  - Round robin and smooth weighted round robin keep exact proportions; the engine waits for a busy account rather than diverting.
  - Manual priority spills over to the next account only when one reaches a limit.
  - Single uses one account.
- **Limits:** each account's configured hourly limit (rolling 60 minutes) and daily limit (local midnight) count campaign sends and test emails. The campaign's emails-per-hour rate is enforced with even spacing.
- **Concurrency:** up to 1–5 messages at once (Settings, default 2), with at most one per account. Each account uses one pooled connection that reconnects every 100 messages.
- **Consent rechecked at send time:** contacts who unsubscribed, bounced, were suppressed or were deleted after the campaign was confirmed are skipped.
- **Error handling:**

  | Case | What happens |
  | --- | --- |
  | Wrong password, TLS failure, policy block (5.7.x) | Account paused with an explanation; the message moves to another account |
  | Throttling (421, "rate limit") | Account rests for 15 minutes and comes back by itself; other accounts carry on |
  | Server unreachable before sending | Account rests for 2 minutes; the message is retried elsewhere |
  | Greylisting or full mailbox (450/451/452) | That message is retried after 5 and 20 minutes, then given up |
  | Address doesn't exist (5.1.x) | Recorded as a hard bounce; contact marked bounced and suppressed |
  | Other permanent rejections | Marked permanently failed |
  | All selected accounts unusable | Campaign paused, with a note saying why |
  | Accounts only at their limits | Campaign waits, with a note: "Waiting: hourly limits…" |

- **Duplicate protection:**
  - The engine builds the full message itself and streams it to the server, so it knows whether the server received all of it.
  - Not fully sent: definitely not delivered, safe to retry.
  - Fully sent and the connection then lost with no reply: may have been delivered, so it is marked **Needs review** and never resent automatically.
  - Sending each message is claimed with a status-guarded update, so the same message can never be dispatched twice.
- **Restart recovery:** messages left "processing" by a crash or power cut are marked Needs review, and the queue page shows a notice. Every other message continues exactly where it stopped.
- **Quitting:** the app waits up to 20 seconds for messages already being sent. While campaigns run, Windows is kept from suspending the app.
- **Saved passwords survive crashes:** Windows secure storage's key is created at startup, so it reaches disk before any password is saved (see bugs below).

**Sending Queue page**
- Engine panel: sending, waiting, paused or idle; messages in progress; sent in the last hour; running campaigns with their notes; each account's state (ready, resting until…, hourly or daily limit reached, paused); and a **Pause all sending** switch.
- Tabs for all statuses plus Needs review, a search box, and a table showing recipient, campaign, account, status, attempts, last error and next retry time.
- Selection actions: **Retry**, with an extra warning for possibly delivered messages, and **Cancel**.
- Live updates.

**Campaigns and Dashboard** update live. Campaign notes explain any waiting or pausing.

**Schema v6:** `smtp_accounts.cooldown_until`, `campaigns.status_note`, `send_queue.needs_review`. Settings: `sendingPaused`, `maxConcurrentSends`.

## Phase 6 — verification performed

| Check | Result |
| --- | --- |
| `npm test` | **106/106** pass, and the 19 engine tests pass 5/5 repeated runs. They run against real local SMTP servers with fault injection: round robin 5/5; weighted 3:1 gives 6/2; manual spill-over at an hourly limit; single-account waiting with a note; a wrong password pauses the account while the other delivers everything; 421 throttling cools the account down; a 550 5.1.1 hard bounce is suppressed and counted; greylisting is retried and accepted; a dropped connection after DATA is delivered once and **never resent**; crash recovery; unsubscribe after launch skipped; pause, resume and cancel; campaign rate pacing; the global pause switch |
| **Crash test, packaged EXE** | 150 recipients over two accounts. The app was killed with SIGKILL right after the 40th message was accepted and **before it was recorded**, the worst possible moment. On restart it recovered 1 message as Needs review and sent the other 110. The SMTP server received **150 emails for 150 different recipients, 0 duplicates**, split 75/75. Campaign completed: 149 accepted, 1 needs review |
| UI responsiveness while sending | IPC round-trip average 2 ms, maximum 6 ms |
| Throughput | Matched the configured 36,000/hour (10 per second) against the local server |
| Renderer console | No errors |

**Bugs found and fixed in Phase 6:**
1. nodemailer labels a connection dropped *after* the message data as `CONN`, which would have made a delivered message look safe to resend and caused a **duplicate**. The engine now tracks the data handover itself.
2. A busy account made weighted and round-robin rotation drift (4/4 instead of 6/2).
3. Pausing an account inside the result transaction raised a nested-transaction error.
4. The engine only checked once a second, so throughput was about 1 message per second whatever the rate. It now wakes as soon as a send finishes and when a campaign's rate allows.
5. `process.exit()` in Electron lets code keep running, so the first "crash" test wasn't a real crash; it now uses a true kill.
6. **A crash within about 10 s of the very first launch made saved SMTP passwords unreadable**, because Chromium had not yet written its key file. The key is now created at startup; it reached disk 7.8 s after start in the test.

## Phase 6 — known limitations

- **Bounces that arrive later** (a bounce email returned to your inbox after the server accepted the message) are not read automatically. Only immediate rejections are recorded. Add those addresses to the suppression list manually.
- Sending runs only while the app is open. Leaving it closed simply pauses campaigns, and they continue when you reopen it.
- Live providers (Gmail, Outlook, iCloud) have not been tested yet; that needs your own accounts. Start with small test campaigns and conservative limits.

## Phase 7 — delivered

**Principle:** every figure is counted from the local database: `send_queue` (each recipient's final state) and `send_history` (each SMTP attempt). Nothing is estimated. Every report page says that **SMTP accepted** means the receiving server took the message, not that it reached the inbox. Opens and clicks are not tracked.

**Reports page** (`main/reports/service.ts`)
- Totals across all launched campaigns: recipients, SMTP accepted, failed, known bounces, needs review, unsubscribed since launch.
- Campaign table (drafts excluded) with status, results, sending time and launch time. **Export summary CSV**.
- Campaign report:
  - Recipients, processed, accepted, failed, known bounces, needs review, unsubscribed since launch, and sending time (first attempt to completion) with the achieved rate.
  - A sending timeline in 10-second, minute, hour or day steps depending on length; empty steps are kept so waits for limits or pauses show as gaps.
  - Sending per account (chart and table: accepted, share, failed attempts, bounces).
  - Failed attempts by reason, with the latest server message.
  - Campaign details: subject, sender, group, template, rotation, rate limit and times.
  - **Export recipients CSV**: one row per recipient with result, needs review, hard bounce, account, attempts, last error, Message-ID and time. It is UTF-8 with a BOM so Excel opens it correctly, and it is written in pages so large campaigns stay light.
- **Definitions:**
  - *Failed* is permanently failed, including hard bounces.
  - *Known bounces* are immediate "address does not exist" rejections; bounce emails that arrive later are still not read (see Phase 6 limitations).
  - *Unsubscribed since* counts recipients added to the suppression list as unsubscribed after launch. It is recorded in the app, so it may not be caused by this campaign.

**Usage Analytics page** (`main/reports/usage.ts`), with a range of 7 days, 30 days, 90 days or 12 months:
- **App:** launches, average start-up time, page views per section, app errors by channel, window crashes and backups. These come from local usage events, which are recorded only while *Local usage analytics* is on; the page says so when it is off.
- **Campaigns and email:** campaigns created, launched, completed and failed; emails processed and accepted; failed attempts and bounces; daily and monthly charts. These come from the sending history, so they are complete even with local analytics off.
- **Breakdowns:** SMTP account performance (accepted, failed attempts, success rate, bounces), template usage (campaigns and recipients per template, designer and HTML saves), sending errors by reason, contact imports and database size.
- **Clear usage data** deletes only the local usage events, after a confirmation. Sending history and reports are kept.

**Optional anonymous telemetry** (`main/telemetry/index.ts`)
- Off by default. The user opts in under Settings.
- **No collection server exists yet**, so the endpoint in this build is empty and nothing is ever transmitted. Settings states this plainly. Developers can test with `MSP_TELEMETRY_ENDPOINT`, which accepts https, or http on localhost only.
- When a server is configured and the user has opted in: at most one report a day, a 10-second timeout, failures recorded and never retried in a loop.
- **Content:**
  - App and Windows version.
  - Feature counts: page views, accounts per provider, rotation strategies used, templates per editor type, campaigns launched and completed, imports.
  - Volume *ranges* only (for example "101-1k"), never exact numbers.
  - Sending error categories.
  - A random anonymous id, unrelated to the licensing installation id, which the user can regenerate.
- **Never sent:** SMTP passwords or usernames, email addresses, contacts, subjects, content, or template, campaign, group or account names.
- **See what would be sent** shows the exact report built from the user's data.

**Other changes**
- Saving a new template is now counted in usage analytics; previously only later edits were.
- `scripts/local-smtp-server.mjs` gained `MSP_SMTP_REJECT` to simulate non-existent addresses.

## Phase 7 — verification performed

| Check | Result |
| --- | --- |
| `npm test` | **117/117** pass. The 11 new tests send a real campaign through two local SMTP accounts with greylisting, a hard bounce and a connection dropped after the message, then check every report figure, both CSV exports, the usage analytics, the effect of analytics being off, clearing usage data, and telemetry: no addresses, names, subjects or passwords in the payload; volume buckets; nothing sent unless opted in and configured; once per day; failures recorded; https-only endpoint |
| End-to-end, packaged app | Two campaigns (82 + 24 recipients, 3:1 weighted plus single) sent to the local server, with 2 addresses rejected as non-existent and 3 unsubscribes afterwards. Server received **104** emails; reports show **104 accepted, 2 failed, 2 known bounces, 3 unsubscribed since**; the weighted split was **60/20**. The CSV export had 82 rows plus the header, with both bounces marked. The telemetry payload contained no `@` and no names |
| Renderer console | No errors |
| Screenshots | `docs/screenshots/reports-*.png`, `usage-*.png`, `telemetry-preview.png` (dark and light) |

**Found and fixed during Phase 7:**
1. A short campaign's timeline was a single bar; it now uses 10-second steps for runs under 15 minutes.
2. New templates were not counted as saved in usage analytics.

## Phase 7 — known limitations

- No open or click tracking. This is deliberate: it needs tracking pixels or redirect links and a public server, and it is not reliable.
- *Unsubscribed since* relies on unsubscribes being recorded in the app (the mailto method needs you to add the address to the suppression list, or the unsubscribe page must be synced manually).
- Cloud telemetry cannot send anything until a collection server is built and its address is added to the app.

## Phase 8 — delivered

**Restore from backup** (`main/db/restore.ts`, Settings → Data)
- **Backups are now self-contained:** the database snapshot (`VACUUM INTO`, consistent even while sending) plus the designer's uploaded images, stored inside the same file.
- **Restore from backup…** checks the chosen file before anything changes. It must be a SQLite file, pass an integrity check, have the expected tables, and not come from a newer version. The confirmation shows what the backup contains and every consequence.
- **The live database is never swapped while the app runs.** The checked copy is staged as `restore-pending.db`, and the app restarts through the normal quit path, so messages being sent finish first. At the next start, before the database opens:
  1. The current data is saved as `data\before-restore-<time>.db` (the five newest are kept).
  2. The images are put back.
  3. Campaigns that were running or scheduled in the backup are **paused** with a note, because people emailed after the backup was made would otherwise get the email again.
  4. The backup is moved into place, and an older backup is upgraded by the normal migrations.
- If anything fails, the current database is left untouched and the reason is shown.
- After the restart, a banner on whichever page opens first says what happened and where the safety copy is.

**Bugs found by the new soak test and fixed**
1. **Throttling could lose a recipient.**
   - *Cause:* when a provider answered 421 ("slow down") and closed the connection, nodemailer's pool silently re-sent the message. It replayed an already-consumed stream and failed with "Content stream was already read or destroyed".
   - *Effect:* the throttling was never recognised, so the account was not rested. Before the fix, the new regression test showed a recipient left undelivered.
   - *Fix:* the pool's internal re-send is off (`maxRequeues: 0`); the engine decides retries itself. A 421 just before a disconnect is now classified as throttling, so the account rests 15 minutes.
2. **False "Needs review".**
   - *Cause:* nodemailer reads the whole message before sending anything, so "the whole message was read" did not mean "the server received it".
   - *Effect:* the soak test flagged 32 never-sent emails as possibly delivered.
   - *Fix:* the transport now watches the server's own replies (`transactionLog`, reply codes only, nothing stored). A message counts as possibly delivered only after the server said **354, start mail input**. This is the exact SMTP boundary: before it nothing can have been delivered.
3. **Exporting 100,000 recipients to CSV took 182 seconds** because of a missing index on `send_history.queue_id`. Schema **v7** adds it, and the export now takes **1.2 s**.
4. **Restoring a backup from an older version failed**, because the campaign-pausing step used a column that old schemas don't have (found by the restore tests).

**Documentation**
- [docs/USER_GUIDE.md](docs/USER_GUIDE.md): install, upgrade and uninstall; quick start; Gmail, Outlook and iCloud setup; contacts, templates, campaigns and queue statuses; reports; backup and restore; sending responsibly; troubleshooting table.
- README updated: status, data locations, new test commands.

## Phase 8 — verification performed

| Check | Result |
| --- | --- |
| `npm test` | **125/125** pass. New: 7 restore tests (self-contained backup, staged restore with safety copy, images back, campaigns paused, old-schema upgrade, rejection of non-backups, newer versions and missing files, damaged staged file keeps current data, safety-copy pruning) and a regression test for 421-then-disconnect. That test was confirmed to **fail** without the fix |
| `npm run test:soak`: 5,000 recipients, 3 accounts, faults | 100 greylisted (retried), 25 non-existent, about 2% of one account's sends throttled with 421, 5 connections dropped after the message. Result: **0 duplicates**; 4,970 accepted, 25 failed (all hard bounces), **exactly 5 needs review** (the 5 real drops); the throttled account rested and sent less (494 against about 2,240 each); 283 messages per second against a local server; heap growth 57 MB; campaign completed |
| `npm run test:soak`: 100,000 recipients | Launch 0.7 s; reports overview 25 ms; campaign report 58 ms; 12-month usage analytics 83 ms; recipients CSV export 1.2 s (6 MB) |
| Restore, real app | Backup through the Settings button, two more contacts added, restore through the UI. The app restarted by itself, data went from 5 contacts back to 3, the safety copy held the 5, and the banner was shown |
| **Installer**: silent install (`/S /D=…`) | 6 s; per-user, no admin; Desktop and Start-menu shortcuts point to the installed exe; one uninstall entry (version 0.1.0, quiet-uninstall command) |
| **Upgrade** 0.1.0 → 0.1.1 *while the app was open* | The installer closed the running app and upgraded in 11 s; one uninstall entry (0.1.1); the new version started on the same data with all counts unchanged |
| **Schema upgrade** v6 → v7 on real test data | All counts unchanged; `mailstudio.db.pre-v7.bak` written automatically |
| **Uninstall** (silent) | Program folder, uninstall entry and both shortcuts removed. User data kept: your real profile's database was **byte-for-byte unchanged** (SHA-256 checked before and after) |
| **Full regression on the installed app** (all 8 end-to-end scenarios) | SMTP, contacts (30,000-row XLSX import and export), templates, campaign wizard with real test email, engine crash test (SIGKILL before recording → **150 emails to 150 recipients, 0 duplicates**, 75/75 split), reports (104 / 2 / 2 / 3), restore. **No errors and no renderer console errors in any scenario** |

## Phase 8 — known limitations (whole product)

- **Not tested against live Gmail, Outlook or iCloud.** That needs your accounts. Start with a few test addresses you own, and low limits.
- **Installer not code-signed:** SmartScreen warns until a code-signing certificate is added (`CSC_LINK` / `CSC_KEY_PASSWORD`).
- Bounce emails that arrive later by email are not processed; only immediate rejections are recorded.
- No open or click tracking (deliberate).
- Sending only runs while the app is open.
- OAuth2 needs a client id, secret and refresh token pasted in; there is no "Sign in with Google/Microsoft" button yet.
- Contact import reads the first worksheet of an XLSX file only.
- Cloud telemetry has no server, so it sends nothing. Licensing is prepared but not enforced (see docs/LICENSING.md).
- Saved SMTP passwords can only be read by the same Windows user on the same PC (by design); after restoring on another PC, enter them again.

## Change request after Phase 8 — inbox placement as the main metric

**Request:** analytics should focus on how many emails reach the inbox.

**Why a new mechanism was needed:** SMTP only says "accepted"; it never reports inbox versus spam. Counting "accepted" as inboxed would be a fabricated figure. The reliable, industry-standard method is seed testing: send each campaign to mailboxes the user owns and look where it landed. The user chose this option, with the inbox rate as the headline figure.

**Delivered**
- **Test (seed) mailboxes:**
  - `main/inbox/seeds.ts`: Gmail, Outlook, Yahoo, iCloud or any IMAP mailbox. Passwords are encrypted like SMTP passwords. **Test connection** logs in and finds the spam folder (special-use `\Junk`, or Spam / Junk / Bulk names).
  - IMAP client: imapflow 2.11.0, pinned.
- **Placement tests** (`main/inbox/placement.ts`):
  - **Queued at launch:** one test copy per enabled test mailbox, for each selected account. Campaigns can switch this off at the confirm step; it is on by default.
  - **When each account sends:** only **after that account has sent its first real email** in the campaign, so unused accounts cost nothing.
  - **Limits respected:** the copy is the exact campaign email. It counts toward the account's limits (as a test email), waits while the account is at a limit, resting or paused, or while sending is paused, and is never moved to another account.
  - **Checking:** after about 90 s, 3, 5, 10, 20 and 20 minutes the mailbox is searched by Message-ID, read-only. Inbox comes first, then spam, then other folders (Sent, Trash, All Mail and Important are skipped). Outcomes: **inbox**, **spam**, **other folder**, or **not delivered** after about an hour. Send and check errors are recorded separately and left out of the rate.
- **Inbox placement first:**
  - **Dashboard:** a large inbox-rate panel for the last 30 days.
  - **Reports:** an all-campaigns panel plus an **Inbox placement** column; each campaign report opens with its rate, a per-account table and every test copy (mailbox, account, result, folder, time, **Check now**).
  - **Usage Analytics:** the rate for the chosen period, plus an **inbox placement by sending account** table.
  - The wording everywhere says it is a sample measured on the user's own test mailboxes.
- Open pages refresh by themselves when results arrive.
- Charts on these live pages no longer re-animate on every refresh.
- **Schema v8:** `seed_mailboxes`, `placement_checks`, `campaigns.inbox_test`.
- **Dev tools:**
  - `scripts/local-smtp-server.mjs` can also run an IMAP "inbox lab" (`MSP_LAB_IMAP_PORT`). It files test copies in Inbox or Junk by sending account (`MSP_LAB_JUNK_FROM`), or drops them (`MSP_LAB_DROP_FROM`).
  - The end-to-end scenario is `MSP_E2E_PLACEMENT=1`.

**Verification**

| Check | Result |
| --- | --- |
| `npm test` | **131/131**. Six new tests run against a real local IMAP server (hoodiecrow) and SMTP server: inbox / spam / not-delivered measured per account (2 accounts × 2 mailboxes, 50% overall, 100% and 0% per account); filtered folder counted as "other"; an unused backup account sends no test copy; waiting while sending is paused; opted-out campaigns; an unreachable mailbox counted as an error, not in the rate; connection test finds Junk and explains a wrong password |
| End-to-end in the real app | 30 recipients, 2 accounts, 3 test mailboxes; the lab put the second account's mail in Junk. **Exactly 6 test copies** (3 × 2) were sent besides the 30 emails. Results: Main domain **100%** (3/3 inbox), New SMTP server **0%** (3/3 spam), overall **50%**. Dashboard, Reports and Usage Analytics all agree, and the open Dashboard updated by itself. No console errors |
| Regression | Reports scenario unchanged (104 / 2 / 2 / 3) |

**Also fixed:** screenshot runs could capture stale frames when the window was covered by other windows (Windows occlusion). Test runs now disable occlusion detection and force a repaint before each capture. This affects test mode only.

**Limitations**
- It is a sample of a few mailboxes, not a per-recipient count. Corporate mail filters (for example Microsoft 365 or Proofpoint at the recipient's company) are not represented unless you add such a mailbox.
- Gmail's Promotions and Updates tabs count as Inbox; IMAP does not expose them reliably.
- Outlook.com IMAP may require OAuth2, which test mailboxes do not support yet.
- Not yet run against real Gmail, Outlook or Yahoo test mailboxes; that needs your accounts.

## Change request — repeat inbox tests during long campaigns

**Request:** the user's campaigns send 10,000+ emails a day, so one test at the start can miss a reputation drop part-way through.

**Delivered**
- **Setting:** *Repeat the inbox test every … emails per account* (Settings → Sending defaults). The default is 2,000; 0 means start only; otherwise 100–100,000. The value is fixed into the campaign at launch (`campaigns.inbox_retest_every`).
- **Engine** (`PlacementTester.queueRepeats`):
  - While a campaign is **running**, an account that has sent ≥ (k−1)·N real emails gets round *k*: one copy per enabled test mailbox, recording how many emails it had sent.
  - The next round waits until the previous round's copies were sent, so there is no backlog when the account is limited, resting or paused.
  - No rounds after the campaign ends.
- **Report:** *Inbox rate over this campaign*, a chart with straight lines between measured points (nothing drawn in between), plus a table of each account's rate at each test with "after N emails". Test copies are labelled start / test 2 / test 3…
- **Wizard:** the confirm step estimates the test emails for this campaign, mailboxes × (accounts + recipients ÷ N), with the percentage.
- **Schema v9:** `campaigns.inbox_retest_every`, `placement_checks.round`, `placement_checks.after_sent`.
- **Lab:** `MSP_LAB_JUNK_AFTER="login:N"` simulates an account whose mail starts going to spam after N emails. The scenario is `MSP_E2E_PLACEMENT_REPEAT=1`.

**Verification**

| Check | Result |
| --- | --- |
| `npm test` | **135/135**. Four new tests: rounds at 1, 121 and 221 emails with the rate going 100% → 0% → 0%, and exactly 2 mailboxes × 3 rounds sent; no rounds after completion or when repeats are off; no backlog while sending is paused (1,000 emails "due" produced one waiting round, not ten); intervals below 100 rejected |
| Lab run in the real app | 600 recipients over 2 accounts, repeat every 100. The lab moved the second account's mail to spam after its 150th email. Result: Main domain 100% / 100% / 100%; **New SMTP server 100% (after 7) → 100% (after 101) → 0% (after 205)**. Exactly 18 test copies (3 × 2 × 3). No console errors |

**Note:** a drop is caught at the next test point. With N = 2,000, an account that turns bad after 2,500 emails shows it in the test after 4,000, if it sends that many.

## Change request — alerts and a per-campaign choice

**Request (three messages):** the user can choose per campaign, when creating it, whether to pause or continue; an account that is *continuously* in spam should be something the user can pause; and *at least an alert* after 100 continuous spam or failed.

**Delivered**
- **Alert rule** (`evaluateAccount`, run every tick for active campaigns and for campaigns finished in the last 2 hours):
  - **Spam:** 2 finished inbox test rounds in a row with fewer than half of the copies in the inbox (`SPAM_STREAK`, `SPAM_ROUND_THRESHOLD`).
  - **Failures:** 100 sending attempts in a row failed for the account in that campaign (`FAILURE_STREAK`; an accepted send resets it; bounce rows are not double-counted).
  - Each streak is recorded with a key, so it never alerts twice; a new streak alerts again.
- **Per-campaign choice** (wizard confirm step, `campaigns.inbox_spam_action`):
  - *Alert me, and I decide* (default), or *alert me and stop using it in this campaign automatically*.
  - Automatic removal only edits this campaign's account list. If it was the last account, the campaign is paused with an explanatory note instead.
  - Alerts are always raised: there is no silent option, as requested.
- **Alert banner** on the Dashboard, the Sending Queue, Reports and the campaign report:
  - Buttons: **Stop using it in this campaign**, **Disable account everywhere** (SMTP account status becomes disabled) and **Keep sending**.
  - For a finished campaign: **Disable account everywhere** and **Dismiss**.
- **Campaign report:** *Account alerts in this campaign* history (alert raised, removed automatically, you disabled it, and so on).
- Schema v10: `campaigns.inbox_spam_action`, `campaigns.inbox_actions`.

**Verification**

| Check | Result |
| --- | --- |
| `npm test` | **142/142**. Seven new tests: no alert after one spam test but an alert after two, never twice for the same streak; *stop using it* removes it from this campaign only; *keep sending* closes the alert and a new streak re-alerts; *disable everywhere* disables the account; 99 failures (or 99, then 1 success, then 99) give no alert, while 100 in a row do, with the latest server reply; automatic removal leaves other campaigns untouched; the last account pauses the campaign; an alert still arrives when the verdict comes after the campaign finished |
| Real app, lab | 600 recipients over 2 accounts, repeat every 100; the lab moved the second account to spam after 50 emails. New SMTP server: 100% → 0% → 0% → **alert** "Landed in spam in 2 inbox tests in a row (0 of 3, then 0 of 3…)" on the Dashboard; *Disable account everywhere* disabled it, and the report history shows "alert raised" then "you disabled the account". No console errors |

## Possible next steps (not started)

- Make the alert thresholds (2 tests, 100 failures) adjustable in Settings if the defaults do not suit your volumes

- Live-provider pilot with your own accounts
- Code-signing certificate and signed installer
- "Sign in with Google / Microsoft" (OAuth2 browser flow)
- Reading bounce emails from an inbox (IMAP) to record later bounces
- Licensing server and activation (architecture already in place)
