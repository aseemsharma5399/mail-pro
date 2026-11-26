# Licensing: licence-key sign-in

Installed copies of Mail Studio Pro must be signed in with a **licence key** issued from your licence server at **https://licence.truefatburn.site**. Development runs (`npm run dev` / `preview`) are not locked unless `MSP_LICENSING=on`.

## How it works for your customer

1. On start the app shows **Sign in to Mail Studio Pro** and asks for the licence key (`MSP-XXXXX-XXXXX-XXXXX-XXXXX`).
2. The key is checked by the licence server.
   - **Each key works on one PC.** The first successful sign-in locks the key to that PC; on any other PC it is refused ("already in use on another PC").
3. A sign-in lasts **until the app is closed**, and at most **24 hours**. Closing the app (or a crash or power cut) signs out: every time it is opened, it asks for the key again. If it stays open for 24 hours, it locks and asks again.
   - Locked after 24 hours with the app still open: campaigns that were already sending **keep sending in the background**.
   - Reopened: nothing is sent until the key is entered. Then running campaigns continue where they stopped.
   - Work that was open (for example a template being edited) is still there after signing in again.
4. Every 5 minutes the app asks the server whether the key is still valid. If you **deactivate** the key, give it an **end date** that has passed, or **reset its PC**, the app locks at its next check and **sending stops**.
5. If the server cannot be reached at sign-in, the same key is accepted offline once, until 24 hours after the last sign-in ended. A key that was never signed in on this PC needs the server.
6. **Lock now** (sidebar or Settings → Licence) locks immediately.

User data (contacts, SMTP accounts, campaigns) is never tied to, encrypted with or deleted because of the licence. It stays on the PC.

## Your admin page

**https://licence.truefatburn.site/admin** (username `admin`, password set by you, see below).

- **Create a licence key**: enter the customer name, plus an optional end date and notes. The key is shown **once**; copy it and send it to the customer. The server stores only a scrambled form (HMAC), so it cannot show the key again. If it is lost, delete it and create a new one.
- **List**: status (active, deactivated or expired), PC name, last seen, end date, and counts of keys in total, active, in use on a PC and seen in the last 24 hours. You can search by customer, PC or the last 5 characters of the key.
- **Manage a key**: *Deactivate* or *Activate again*, *Reset PC* (to allow a different PC), *Save end date* (or clear it), *Delete*, and an activity log (sign-ins, refused sign-ins, admin actions, with time and IP).

### Setting or changing the admin password (you do this, not Claude)

In PowerShell or Git Bash on your PC:

```
ssh -t -i ~/.ssh/truefatburn_ed25519 admin@45.61.54.77 "sudo php /var/www/mailstudio-licence/bin/set-admin-password.php"
```

Type a password of at least 12 characters twice. It is not shown, and only its bcrypt hash is stored.

## Security

- **Keys:** stored as HMAC-SHA256 with a secret pepper, plus the last 5 characters for searching. A leaked database does not reveal keys.
- **Sessions:** signed with the server's **Ed25519** private key, which exists only in `/etc/mailstudio-licence/config.php` on the server. The app contains only the public key (`src/main/licensing/index.ts`), so sessions cannot be forged or extended by editing files.
- **On the PC:** the key itself is not stored. The PC identity sent to the server is a SHA-256 hash of the app's install ID and Windows' MachineGuid, so copying the app's data or a backup to another PC does not carry a sign-in over.
- **While locked:** the main process refuses every action except sign-in, theme and app info (not just hidden in the UI), and the sending engine and inbox-test sender stop when the licence is deactivated or expired.
- **Brute force:** 10 wrong keys per IP in 15 minutes are blocked, 5 failed admin sign-ins likewise, and Nginx limits requests per IP.
- **Admin page:** HTTPS only, a secure HttpOnly SameSite=Strict cookie, CSRF tokens on every action, `X-Frame-Options: DENY`, a CSP, `noindex`, and automatic sign-out after 8 hours idle.

## Server layout (Kamatera, 45.61.54.77)

| Path | What |
| --- | --- |
| `/var/www/mailstudio-licence/` | Code (`public/index.php` front controller, `src/`, `bin/`), owned by `root:www-data` |
| `/etc/mailstudio-licence/config.php` | **SECRET:** database password, key pepper, signing key pair, admin password hash. **If it is lost, every issued key stops working.** Back it up. |
| MySQL `mailstudio_licence` | Tables `licences`, `licence_events`, `failed_attempts`. User `mailstudio_licence` has rights to this database only |
| `/etc/nginx/sites-available/licence.truefatburn.site` | Nginx site (HTTPS via certbot, auto-renewing). It uses the default PHP 8.3 FPM pool; truefatburn keeps its own |
| `bin/backup.sh` | Encrypted backup of the database, config, code and Nginx site. Runs nightly at 03:30 UTC (`/etc/cron.d/mailstudio-licence`), keeps 14 in `/var/backups/mailstudio-licence`. Encrypted with the same key as the truefatburn backups; download and open them on your PC with `D:\Backups\mailstudio-licence\pull-backup.sh` and `open-backup.sh` |

The source is in `server/licence/` in this repository. API:
- `POST /api/v1/login {key, pc_id, pc_name, app_version}` → `{ok, session, expires_at, label, end_date}`, or `{ok:false, error: invalid_key|deactivated|expired|other_pc|too_many_attempts, message}`
- `POST /api/v1/check {session}` → `{ok, status: active|deactivated|expired|other_pc}`
- `GET /health` → `ok`

### Changing the signing key

Changing the signing key means a new app build (the public key is compiled in) and everyone signs in again. Never commit `config.php`.

## Development and tests

- `npm test` includes `tests/loginGate.test.ts`: 12 tests against a stand-in server with real Ed25519 signatures. They cover:
  - first sign-in locks the key to the PC, and a second PC is refused;
  - 24-hour expiry;
  - the offline allowance;
  - deactivation during and after the 24 hours;
  - reset PC;
  - end dates;
  - forged, edited and copied sessions;
  - the key never being stored.
- `node scripts/mock-licence-server.mjs 8791` is a local stand-in server. Run the app with `MSP_LICENSING=on MSP_LICENCE_URL=http://127.0.0.1:8791 MSP_LICENCE_PUBKEY=<printed key>`. URL and key overrides work only in development builds, never in an installed app.
- `MSP_E2E_LICENCE=1` (with the above and `MSP_E2E_LICENCE_KEY`) walks the sign-in screen in the real app.
