# Password recovery — FEAT-003

Implemented within the existing authentication module; disabled by default. No real mail is sent and no recovery schema is installed merely by deploying this source. Configure and approve deployment before advertising live recovery. Existing JWT, CSRF, password validation, cost-12 bcrypt, current-user authentication and token-version primitives are retained.

## Migration — approval required per environment

`apps/api/prisma/migrations/20261129010000_password_recovery/migration.sql` creates only `password_recoveries`, with UUID primary key, unique user foreign key, unique SHA-256 token digest, TIMESTAMPTZ(3) created/expiry/consumption times, expiry index and validity checks. Existing users/history are unchanged. One row per account bounds retention and outstanding credentials; reissue replaces the digest, invalidating the previous link. Consumed/expired digests remain until the next issue or account deletion. Plaintext tokens are never persisted.

After explicit approval, from the repository root:

```
node node_modules/prisma/build/index.js migrate status --config apps/api/prisma.config.ts
node node_modules/prisma/build/index.js migrate deploy --config apps/api/prisma.config.ts
node node_modules/prisma/build/index.js generate --config apps/api/prisma.config.ts
```

First inspect status: deploy applies **all** pending migrations, so stop if unrelated pending migrations exist. Do not use reset/db push. SQL is additive and does not backfill users. Current repository uses parameterized raw Prisma queries for this table, so existing generated clients compile before deployment. Generation after deployment synchronizes the new model. Rollback: disable recovery first, invalidate outstanding links operationally and retain the table for review; any later approved drop loses recovery records only and needs an explicit migration strategy. Never roll back password changes or token versions automatically.

## Configuration

Actual `.env` is unchanged. `.env.example` documents placeholders:

- `PASSWORD_RECOVERY_ENABLED=false`: enable only after schema and relay acceptance.
- `PASSWORD_RESET_URL`: trusted configured frontend origin + `/reset-password`; must also occur in `ALLOWED_ORIGINS`. HTTPS required in production, loopback HTTP allowed outside production. No credentials/query/fragment in this configuration.
- `PASSWORD_RESET_FROM`: configured sender email.
- `PASSWORD_RESET_MAIL_URL`: approved HTTPS JSON mail relay endpoint; loopback HTTP allowed outside production for controlled capture only.
- `PASSWORD_RESET_MAIL_KEY`: secret relay bearer credential, never committed or logged.
- `PASSWORD_RESET_TTL_MINUTES=15` (1–60).
- `PASSWORD_RESET_IP_LIMIT=10` requests per 15 minutes (1–100).
- `PASSWORD_RESET_ACCOUNT_LIMIT=3` requests per normalized account per 15 minutes (1–20).

No provider/SDK selected or contacted. The injectable adapter uses existing Node fetch and an explicit JSON relay contract: authenticated POST `{from,to,subject,text}`, success2xx, no redirects,5-second timeout. A deployment must supply an approved relay implementing this contract; this is not an SMTP implementation. Raw reset credential appears only in the email body URL fragment and in the reset POST body. It is never returned in an API response, debug endpoint, report or browser storage. Sender, relay and reset URL come from trusted configuration, never Host headers. Injection of a controlled in-memory transport supports automated tests; production must not use the test transport.

## Endpoints and behavior

- GET `/api/auth/recovery-status`: public boolean configuration availability (no account data), no-store. False leads the UI to explain prerequisites and disable submission, rather than promise unusable email.
- POST `/api/auth/forgot-password` `{email}`: strict normalized email. When disabled,503 configuration-unavailable for every account. When enabled, generic200 for active/unknown/inactive/throttled/delivery-failed cases. The public response does not await lookup/mail, with a150–175ms response floor independent of account state. This avoids intentionally account-dependent response branches; it is not a claim of mathematical constant-time execution under arbitrary server load.
- At most32 background issue jobs and10,000 hashed account rate keys per API process. Expired counters removed on requests; saturated capacity responds generically without more jobs. IP limit uses existing express-rate-limit store; account limit is process-local. A persistent60-second per-user delivery cooldown and shared user-row lock prevent concurrent/repeated issuance across processes. Multi-instance ingress needs a shared limiter before production scale-out. Jobs are volatile: process termination can lose queued mail. No durable queue is advertised.
- Each issue uses32 cryptographically random bytes encoded as64 lowercase hex characters; only SHA-256 digest is stored. User row locked, eligibility checked, replacement and delivery performed in a bounded10-second transaction;5-second relay timeout. Delivery failure rolls back, preserving the old credential. If relay delivery succeeds but database commit fails, the emailed link may be unusable; the user must request another link. No automatic ambiguous-delivery retry. No password/session changes on forgot request.
- POST `/api/auth/reset-password` `{token,password}`: strict high-entropy token format and existing password policy. Hash password, locate digest, lock user in the same order as issuance, reject inactive users, conditionally consume unexpired/unused matching digest using actual database clock after waiting for the lock. Update password, increment tokenVersion and revoke all refresh sessions atomically. Transaction failure rolls back everything; one concurrent redemption succeeds. One credential row means superseded links and all preceding links fail. Same safe400 message for invalid/expired/used links. No login cookies or privileged session are created.
- Existing access authentication reloads tokenVersion on every protected request: old access and refresh credentials are rejected after reset. Already authenticated in-flight requests are not retrospectively cancelled. Normal login is required. Role, station, status, permissions, attendance and order histories remain untouched. All six active roles eligible; inactive accounts never reactivated.

## Frontend and verification limits

Public `/forgot-password` and `/reset-password` reuse auth styling. Reset URL token is read from fragment (legacy query supported), removed synchronously with history.replaceState and kept only in component memory. Referrer policy is no-referrer; no third-party reset resources or analytics. Reload after stripping token intentionally requires reopening the email link. No local/session storage, automatic login or token display.

On29November2026 the user approved this migration and local-only QA capture. The migration was the sole pending migration, was applied to existing `m7atati`, and the client was regenerated. Browser/HTTP/native PostgreSQL verification passed using temporary QA API4001/frontend5174/capture4025, including actual15-minute expiry, concurrent single use, session revocation, delivery rollback and supersession. Those temporary processes were closed afterward. Primary4000/5173 remains disabled until permanent approved relay configuration is supplied; real external email delivery is unverified. Evidence: `outputs/qa-m7atati/execution/password-stage5/`. Mocked/in-memory security tests remain explicitly separate from live PostgreSQL acceptance. Stage3 passed automation but has no implied manual acceptance.

Security design reference: [OWASP Forgot Password Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html).

Historical `outputs/` evidence locators refer to the private external archive; see [private QA history](../README.md#private-qa-history). Permanent app tests and scripts remain in the repository.
