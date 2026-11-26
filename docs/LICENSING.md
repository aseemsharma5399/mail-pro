# Licensing — architecture and integration points

Licensing is **prepared but disabled**. The app currently runs with `DevelopmentLicenseProvider`. It is always valid, never contacts a server and blocks nothing. No licence keys exist anywhere in the code.

## What exists today

| File | Role |
| --- | --- |
| `src/main/licensing/types.ts` | `LicenseProvider` interface (`getStatus`, `activate`, `deactivate`, `verify`) and `LicensedFeature` |
| `src/main/licensing/developmentProvider.ts` | Default provider for development and for builds where licensing is off |
| `src/main/licensing/index.ts` | `LicenseService`: installation id, provider selection, `isFeatureAllowed()`, and the `LICENSING_ENFORCED` flag (currently `false`) |
| `src/shared/types.ts` | `LicenseStatus` and related types shared with the UI |
| `src/main/ipc/index.ts` | `license:getStatus`, `license:activate`, `license:deactivate`, `license:verify` |
| Settings → Licence card | Shows mode, provider, whether licensing is enforced, and the installation id |

The **installation id** is a random UUID generated on first launch and stored in the `settings` table under `_installation_id`. It is not derived from hardware or personal data. A future online provider can send it to the server as the device identifier.

## Rules that keep licensing isolated

1. Campaign, SMTP, contact, template and queue modules never import `licensing/`.
2. Gating happens only at the IPC/UI boundary, through `isFeatureAllowed(feature)`.
3. SMTP accounts, contacts and campaign data are never encrypted with licence data, tied to it, or deleted because of licence state. An expired licence may block actions such as starting a campaign, but the user's data always stays readable and exportable.
4. Network failures during verification fall back to the cached status. They never lock the user out.

## Enabling licensing later (no rewrite needed)

1. **Add `OnlineLicenseProvider`** implementing `LicenseProvider`:
   - `activate(key, installationId)` → `POST /v1/activations` and cache the signed response locally (`settings` keys prefixed with `_license_`).
   - `verify(installationId)` → `POST /v1/activations/verify`. Call it at startup (already wired in `main/index.ts`) and on a timer, honouring a grace period when offline.
   - `deactivate(installationId)` → `DELETE /v1/activations/{installationId}` for device transfer.
   - `getStatus()` returns cached data only, with no network access.
2. **Verify signatures.** The server signs licence payloads with a private key, and the app embeds only the public key. Never ship a shared secret.
3. **Select the provider** at startup with `setLicenseProvider(new OnlineLicenseProvider(...))`, chosen by a build-time variable.
4. **Flip `LICENSING_ENFORCED`**, preferably from a build-time define rather than a code edit.
5. **Gate features** by calling `isFeatureAllowed('send_campaigns')` in the IPC handlers that start campaigns (phase 5/6), and show an activation screen in the renderer when `status.enforced && status.state !== 'valid'`.
6. **Add an activation UI** to the Settings → Licence card: key entry, activate, deactivate or transfer, and renewal link.

## Planned licensing server (separate project, not started)

| Area | Responsibility |
| --- | --- |
| Licence database | licences (key hash, type `single_device`/`multi_device`, term `lifetime`/`annual`, max devices, expiry, status), customers, activations, activation history |
| Generation | Random, non-sequential keys. Store only hashes. |
| Activation API | Register an installation id against a key, enforce the device limit, return a signed licence payload |
| Verification API | Check expiry and revocation, refresh the signed payload |
| Deactivation / transfer | Free a device slot |
| Renewal | Extend `expires_at` for annual subscriptions |
| Revocation | Mark a licence revoked; clients learn this on their next verify |
| Admin dashboard | Search customers and licences, view activations, revoke, reset devices, extend terms |

Suggested API surface: `POST /v1/activations`, `POST /v1/activations/verify`, `DELETE /v1/activations/{installationId}`, plus authenticated `/admin/*` endpoints for the dashboard.
