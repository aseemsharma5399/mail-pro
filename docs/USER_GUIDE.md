# Mail Studio Pro: User Guide

Mail Studio Pro sends email campaigns to people who have agreed to hear from you, through email accounts you already own (Gmail, Outlook, iCloud or any SMTP server). Everything is stored on your PC. Nothing is uploaded unless you turn on anonymous telemetry, and in this version even that sends nothing.

## Contents

1. [Install](#1-install)
2. [Quick start](#2-quick-start)
3. [SMTP accounts](#3-smtp-accounts)
4. [Contacts and groups](#4-contacts-and-groups)
5. [Templates](#5-templates)
6. [Campaigns](#6-campaigns)
7. [Sending Queue](#7-sending-queue)
8. [Inbox placement](#8-inbox-placement), [Reports and Usage Analytics](#reports-and-usage-analytics)
9. [Backup and restore](#9-backup-and-restore)
10. [Sending responsibly](#10-sending-responsibly)
11. [Troubleshooting](#11-troubleshooting)

---

## 1. Install

1. Run `MailStudioPro-Setup-<version>-x64.exe`.
2. Windows SmartScreen may say the app is from an unknown publisher, because the installer is not code-signed yet. Choose **More info → Run anyway** only if you got the installer from a source you trust.
3. Choose the install folder (the default installs for your Windows user only and does not need administrator rights).
4. Start it from the Desktop or Start-menu shortcut.

**Upgrading:** run the newer installer. Your data is kept. If the new version changes the database, a copy of the old one is saved first (`mailstudio.db.pre-vN.bak`).

**Uninstalling:** Windows Settings → Apps → Mail Studio Pro → Uninstall. Your data in `%APPDATA%\Mail Studio Pro\` is kept, so reinstalling brings everything back. Delete that folder yourself to remove it for good.

**Signing in.** Mail Studio Pro asks for your **licence key** every time it is opened, and again after 24 hours if it stays open. Each key works on one PC. If it says the key is already in use on another PC, deactivated or expired, contact your supplier. Campaigns that are already sending keep going while the sign-in screen is showing. **Lock** (bottom of the sidebar) locks the app straight away.

## 2. Quick start

1. **SMTP Accounts → Add account.** Pick your provider, follow the guidance on the right, and click **Test connection**. Then send yourself a test email.
2. **Settings → Unsubscribe & compliance.** Choose how people unsubscribe, and enter your postal address if the law where you send requires one.
3. **Contacts → Import** a CSV or Excel file, or add contacts by hand. Put them in a **group**.
4. **Template Designer:** start from a starter layout, edit it, and save. Every template must contain an unsubscribe link (`{{unsubscribe_url}}`).
5. **Campaigns → New campaign.** The wizard walks you through 10 steps. Send yourself a test, review, and confirm.
6. Watch progress in **Sending Queue**, and see the results in **Reports**.

## 3. SMTP accounts

| Provider | What you need |
| --- | --- |
| Gmail | 2-Step Verification on, then an **App Password** (Google Account → Security → App passwords). Your normal password will not work. Workspace admins may require OAuth2 instead. |
| Outlook / Microsoft | Microsoft is retiring password sign-in for SMTP; many accounts now need OAuth2. Microsoft 365 work mailboxes need an admin to enable SMTP AUTH (host is usually `smtp.office365.com`). |
| iCloud | Two-factor authentication on, then an **app-specific password** (account.apple.com → Sign-In and Security). The sender must be your iCloud address. |
| Custom SMTP | Host, port and login from your provider. Port 587 = STARTTLS, port 465 = SSL. |

- **Limits:** set an hourly and daily limit for each account at or below what your provider allows. The app never goes over them; it waits instead. Providers change their limits, so check their help pages.
- **Rotation weight** decides each account's share when a campaign uses *Weighted* rotation.
- If an account's password stops working while sending, the account is **paused** and its emails move to your other selected accounts. Fix the password, then turn the account back on.
- Passwords are encrypted with your Windows login and can't be read on another PC or by another Windows user.

## 4. Contacts and groups

- **Import** CSV, TSV or XLSX (first worksheet). Columns are matched automatically; adjust the mapping if needed. Invalid and duplicate rows are listed, and you can save them to a file.
- Every contact has a **subscription status** and **consent source/date**. Only *subscribed* contacts are emailed.
- Someone who unsubscribed, bounced or complained is never re-subscribed by an import.
- **Suppression list** (Contacts → Suppression): addresses that must never be emailed, even if they are imported again. Add people here when they ask to unsubscribe by email.
- **Custom fields** become merge tags, for example `{{city}}`.

## 5. Templates

- **Template Designer:** drag-and-drop blocks (text, images, buttons, columns, social links, footer). The output is responsive and works in Outlook.
- **HTML templates:** paste or import your own HTML (Templates Library → Import).
- **Merge tags:** `{{first_name}}`, `{{first_name|there}}` (with a fallback), `{{company}}`, `{{unsubscribe_url}}`, `{{company_address}}`, `{{current_year}}` and your custom fields.
- Images you upload are stored on your PC and sent inside the email, so recipients don't need to load them from the internet.
- The check panel warns about missing unsubscribe links, unknown tags, images without alt text, and emails over 102 KB (Gmail clips those).

## 6. Campaigns

The wizard: name → group → template → subject and preheader → sender → accounts and rotation → sending rate → schedule → test email → review.

- **Rotation:** *Round robin* (even), *Weighted* (by account weight), *Manual* (in priority order, moving on when an account reaches its limit) or *Single* (one account).
- **Rate:** the maximum emails per hour for this campaign, on top of each account's own limits.
- **Schedule:** send now, or at a date and time. Sending only happens while the app is open; a schedule that passes while the app is closed starts when you open it.
- After you confirm, the email is frozen: editing the template later does not change a campaign that is already queued.
- **Pause / Resume / Cancel** at any time. Cancelling keeps what was already sent.

## 7. Sending Queue

Shows the sending engine's state, each account's availability (ready, resting, limit reached, paused), and every message with its status, attempts and last error.

| Status | Meaning |
| --- | --- |
| Pending | Waiting its turn |
| SMTP accepted | The receiving server took the message (not proof of inbox delivery) |
| Retryable | A temporary problem; it will be tried again automatically |
| Permanently failed | Rejected for good, for example the address does not exist |
| **Needs review** | The connection was lost after the whole email was sent, so it **may already have been delivered**. It is never resent automatically, to avoid a duplicate. Retry it only if you are sure it did not arrive. |

**Pause all sending** stops every campaign at once (messages already being sent finish first).

## 8. Inbox placement

The main question is: **did the email reach the inbox, or spam?** A mail server's "accepted" reply never says, so the app measures it directly with **test mailboxes** (also called seed mailboxes).

**Set up (once):** Reports → **Test mailboxes** → **Add test mailbox**.
- Use addresses **you own and use only for testing**, ideally one each at Gmail, Outlook and Yahoo, because each provider filters differently.
- The app logs in over IMAP, so you need an **app password** (Gmail: 2-Step Verification, then Google Account → Security → App passwords; Yahoo: Account Security → Generate app password; iCloud: app-specific password).
- **Test connection** checks the login and finds the spam folder.
- Note: Microsoft is moving Outlook.com IMAP to OAuth2 only. If an Outlook password is rejected, test with other providers.

**How each campaign is measured**
- At the confirm step, *Measure inbox placement* is on by default.
- Each sending account sends **one test copy to each test mailbox**, right after it sends its first real email of the campaign. The copy is identical to what recipients get.
- Over the next hour the app checks each test mailbox and records **Inbox**, **Spam**, **Other folder** (moved by a rule), or **Not delivered** (not anywhere after an hour).
- Mailboxes are only read: test copies are never opened, moved or deleted.

**Repeat tests during long campaigns:** each account is tested again after every **2,000** emails it sends. You can change the number under Settings → Sending defaults; 0 means test only at the start.
- The value is fixed when you confirm a campaign.
- A new round waits until the previous round has been sent, so a paused or rate-limited account never builds up a backlog of test emails.

**How much it costs:** about *test mailboxes × (sending accounts + emails ÷ the repeat number)* per campaign.
- Example: 3 test mailboxes, 2 accounts and 10,000 emails at 2,000 is about 21 test emails (0.2%).
- The confirm step shows the estimate for each campaign.
- Test copies count toward each account's limits.
- Accounts that never send in the campaign (for example, an unused backup in manual rotation) send no test copies.

**Reading the results**
- **Inbox placement** is the headline figure on the Dashboard (last 30 days), Reports (all campaigns, and each campaign) and Usage Analytics (chosen period).
- **By sending account** is the most useful part. An account or domain with a poor reputation shows a low rate; lower its rotation weight or stop using it.
- It is a **sample**: "5 of 6 test emails reached the inbox" means about 83%. It is not a count for every recipient; different recipients' mail providers can filter differently.
- **Inbox rate over this campaign** (in the campaign's report) shows each account's rate at every test, for example *100% at the start, 100% after 2,000, 0% after 4,000*. That is the signal to pause or lower the weight of that account.
- A drop is seen at the next test, not the moment it happens. A smaller repeat number notices sooner but uses more test emails.
- **Could not send** and **Could not check** results are left out of the rate; the mailbox list shows why (for example, a changed password).

**Alerts: an account keeps landing in spam or failing.** A red alert appears on the Dashboard, the Sending Queue and Reports when, within a campaign:
- an account lands in spam in **2 inbox tests in a row** (fewer than half of its test copies in the inbox each time). This needs repeat tests to be on; or
- **100 sending attempts in a row fail** for an account.

The alert has three buttons:
- **Stop using it in this campaign:** the rest goes through the campaign's other accounts.
- **Disable account everywhere:** it stops sending for every campaign until you enable it again on SMTP Accounts.
- **Keep sending.**

Each streak alerts once. If it happens again later, you are alerted again. Because spam results can arrive up to an hour after sending, alerts also appear for campaigns that just finished; then only *Disable account everywhere* and *Dismiss* are offered. The campaign report keeps a history of every alert and decision.

**When creating a campaign** (confirm step), choose what happens on an alert:
- **Alert me, and I decide whether to pause it** (the default).
- **Alert me and stop using it in this campaign automatically.** If it is the campaign's last account, the campaign is paused instead of sending with none.

## Reports and Usage Analytics

- **Reports:** for each campaign, see accepted, failed, known bounces, needs review, unsubscribes recorded since launch, sending time, a timeline, sending per account and failures by reason. Export the recipient list or a summary as CSV.
- *SMTP accepted* is not inbox delivery, and **opens and clicks are not tracked**.
- **Known bounces** are only the immediate "address does not exist" rejections. Bounce emails that arrive in your inbox later are not read by the app; add those addresses to the suppression list.
- **Usage Analytics:** how the app has been used over 7 days, 30 days, 90 days or 12 months. It is stored only on your PC. Turn it off under Settings → Privacy, and remove it with **Clear usage data**.

## 9. Backup and restore

**Back up:** Settings → Data → **Back up database**. You get one file containing all contacts, groups, templates (with their images), campaigns, reports and settings. It is safe to do while campaigns are sending. Keep backups somewhere other than this PC.

**Restore:** Settings → Data → **Restore from backup…**

1. Choose the backup file. The app checks it and shows what it contains.
2. Click **Restore and restart.** Your current data is saved first as `before-restore-<date>.db` in the data folder (the five most recent are kept), then the app restarts with the backup.
3. Campaigns that were running or scheduled in the backup come back **paused**. People emailed after the backup was made would otherwise get the email again, so check the Sending Queue before you resume.
4. If the backup came from another PC or Windows user, enter the SMTP passwords again.

Backups made by an older version are upgraded automatically. A backup from a newer version cannot be restored until you update the app.

## 10. Sending responsibly

- Only email people who gave you permission, and keep a record of it (consent source and date).
- Every campaign includes an unsubscribe link and the `List-Unsubscribe` header. Act on unsubscribe requests promptly.
- Many laws (for example CAN-SPAM, GDPR, CASL) require a real postal address and honest sender details.
- **Rotation is for spreading normal volume across your own accounts, not for getting around a provider's limits or rules.** Providers can suspend accounts that send bulk mail against their terms.
- Test with your own addresses first. For trying the app out, use the local test server (see README), which keeps every email on your PC.

## 11. Troubleshooting

| Problem | What to do |
| --- | --- |
| **"Authentication failed" with Gmail/iCloud** | Use an App Password / app-specific password, not your normal password. Check 2-Step Verification is on. |
| **Outlook rejects the password** | The account probably needs OAuth2. For Microsoft 365, ask the admin to enable SMTP AUTH. |
| **"Could not connect" / timeout** | Check host and port (587 STARTTLS, 465 SSL), your internet connection, and that a firewall or antivirus is not blocking the app. |
| **Certificate error** | The server's certificate is not trusted. Only tick *Allow self-signed certificates* for servers you control. |
| **Campaign says "Waiting: hourly limits…"** | Every selected account is at the limit you set. It continues by itself when the limit allows; add accounts or raise limits only within your provider's rules. |
| **Campaign paused by itself** | Its note says why, usually that no selected account can send (wrong password, disabled). Fix the account, then Resume. |
| **An account shows "resting"** | The provider asked the app to slow down (rate limiting). It rests 15 minutes and comes back by itself. |
| **Messages marked "Needs review"** | See [Sending Queue](#7-sending-queue). Check with a recipient or your Sent folder before retrying. |
| **"Saved password could not be decrypted"** | The database came from another PC or Windows user. Edit the account and enter the password again. |
| **Emails go to spam** | Out of the app's control, but helped by: sending from your own domain with SPF, DKIM and DMARC set up; a clear sender name; a plain-text-friendly design; and sending only to people who expect your mail. |
| **The app closed while sending** | Reopen it. Sending continues where it stopped. Anything interrupted mid-send is held as *Needs review*, so nobody gets a duplicate. |
| **Restore failed** | Your current data was kept. The message says why: not a backup, damaged, or from a newer version. |
| **"Licence server cannot be reached"** | Check the internet connection. If you signed in on this PC within the last 48 hours, the same key still works offline for a while. |
| **Something else** | Settings → Diagnostics → **Open logs folder**, and include the latest `main-<date>.log` when asking for help. Logs never contain passwords. |

**Where things are:** `%APPDATA%\Mail Studio Pro\` holds `data\` (database, safety copies), `assets\` (template images) and `logs\` (kept 14 days).
