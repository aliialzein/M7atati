# SmartStation / Ma7atati

SmartStation is a React interface for the Ma7atati Express API and PostgreSQL database.

- [apps/web/](apps/web/) contains the Vite application and the browser API client.
- [Frontend architecture](apps/web/README.md) maps the routes, feature components, and shared code.
- [apps/api/](apps/api/) contains the API workspace, Prisma schema, migrations, and API tests.
- [Backend API contract](apps/api/docs/frontend-api-guide.md) documents the HTTP endpoints and authorization rules.

## Run locally

Use Node.js 24 or later, npm 11.6.2 or later, and PostgreSQL. The tested package manager is npm 11.6.2; `.npmrc` enforces the minimum version. Create a development database first, then configure `apps/api/.env` using the supplied example. Set `DATABASE_URL`, generate separate JWT secrets with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`, and allow your exact frontend origin in `ALLOWED_ORIGINS`.

```sh
npm ci
npx prisma generate --config apps/api/prisma.config.ts
# Fresh database only, after reviewing pending migrations:
npx prisma migrate deploy --config apps/api/prisma.config.ts
npx prisma db seed --config apps/api/prisma.config.ts
npm run dev
```

The seed sets up the default roles and permission assignments. Run it for a new development database. To create the initial administrator, set `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in the terminal environment and run `npm --prefix apps/api run create-admin`. Remove the password from the environment afterward.

The web application supports ADMIN, HR, MANAGER, EMPLOYEE, SECURITY and CUSTOMER role entry points. Implemented workflows include HR staffing and future shifts, Employee attendance and software fulfillment, and authenticated Customer in-station/delivery ordering, Stripe sandbox payment, history and existing cancellation. Security monitoring remains unavailable. Stripe sandbox and permanent password recovery email require configuration; Profile password change works independently.

Open [SmartStation](http://127.0.0.1:5173). The Vite proxy forwards `/api` to `http://127.0.0.1:4000`. Run `npm run dev:frontend` and `npm run dev:backend` in separate terminals if needed.

### Windows and VS Code

Run commands from the repository root. For an already configured checkout, start PostgreSQL and run `npm run dev`; stop both services with Ctrl+C. In PowerShell, use `npm.cmd` if execution policy blocks `npm.ps1`.

In VS Code, choose **Terminal > Run Task > Run Full Stack**, or use **Start Backend** and **Start Frontend** separately. The tasks use the root npm scripts. The current frontend lives in `apps/web/` and the API in `apps/api/`. An ENOENT error for a `backend/` or `frontend/` package path indicates an obsolete task. Store API configuration in `apps/api/.env`, including `ALLOWED_ORIGINS=http://127.0.0.1:5173,http://localhost:5173`.

Check `npm --version` before installation. On this Windows installation, the npm shim can select an older global npm 10 despite Node shipping npm 11.6.2. Select the Node-bundled npm for the current terminal without changing global installations:

```powershell
$env:npm_config_prefix = Split-Path -Parent (Get-Command node).Source
npm.cmd --version
npm.cmd ci --include=dev --include=optional
```

The equivalent in Git Bash is:

```bash
export npm_config_prefix="$(node -p "require('node:path').dirname(process.execPath)")"
npm --version
npm ci --include=dev --include=optional
```

Use a compatible npm bundled with Node; selecting an installation that still contains npm 10 does not upgrade it. The checkpoint verification used a fresh installation of the root lockfile; existing development `node_modules` must also be refreshed with `npm ci` to use the patched dependencies.

Check the API at [health](http://127.0.0.1:4000/api/health) and [database readiness](http://127.0.0.1:4000/api/health/ready). The latter should return `{"status":"ok","database":"connected"}`. Frontend requests to `/api` use Vite's proxy; no separate frontend environment file is required for the default local ports.

## Set up a station

1. Sign in as an administrator, create a station, create a manager and employee, then assign the manager on the station page.
2. For a local development database, run `npm --prefix apps/api run provision-local-catalog -- 1` with the new station ID to provision gasoline, diesel, and pumps 1 and 2. Existing pump state is preserved.
3. Publish an effective selling tariff under **Fuel prices**. Authenticated Customers review an order quote, create an in-station or demonstration delivery order and pay through Stripe sandbox; guest API support does not include a guest checkout page. The existing cash API still allows the station manager to confirm cash with an available pump. Employees claim and complete software orders through their interface or the authorized API; physical dispensing is not integrated.
4. HR can schedule and cancel future employee shifts. Managers can view their station's schedule, operational dashboard, attendance exports and branch analytics. Administrators can inspect orders and historical analytics for a selected station. Global analytics, maps and location allocation remain planned.

The optional reference pricing provider uses a server-side `OILAPI_API_KEY`. Checkout uses the selling tariffs stored in PostgreSQL.

## Build and deployment

```sh
npm run build
npm test
npm run lint
npm --prefix apps/api run typecheck
npm run format:check
npm audit --audit-level=high
```

Serve `apps/web/dist` with SPA fallback and forward `/api` to the backend. Start the compiled API with `npm --prefix apps/api start`. Keep the frontend and API same-site and use HTTPS in production. Set the permitted frontend origins explicitly and keep the PostgreSQL and JWT credentials on the API host.

## Local Stripe development

Ordinary `npm run dev` starts API4000 and Vite5173 without requiring Stripe CLI.
For sandbox payments, authenticate the separately installed CLI with `stripe login`,
configure the backend sandbox key and enable Stripe in the private API environment,
then run `npm run dev:stripe` in a separate terminal before starting the application.
The helper checks the account and forwards to `/api/payments/stripe/webhook`; follow
its signing-secret instructions and restart the API after changing the secret.
The optional `npm run dev:payments` runs the listener and application together.
Stop task terminals with Ctrl+C. See the [payment lifecycle guide](apps/api/docs/order-payment-lifecycle-audit.md)
for account/sandbox checks, confirmation, recovery and duplicate-charge safeguards.

## Verification and documentation

Use the root `package-lock.json` and root `npm ci --include=dev --include=optional`.
Workspace manifests and legacy workspace lockfiles are not separate installation
entry points. Frontend tests use Node's test runner; this JavaScript workspace
currently has no separate TypeScript or ESLint script.

The following opt-in verifiers require local PostgreSQL privileges to create and
remove disposable schemas/databases. They preserve application rows and replace
external providers with fixtures:

```sh
npm --prefix apps/api run test:postgres
npm --prefix apps/api run test:postgres:management
npm --prefix apps/api run test:postgres:workforce
npm --prefix apps/api run test:postgres:timestamps
npm --prefix apps/api run test:postgres:repository
```

The last command also tests backup/restore and cleanup safety on **new disposable
fixtures**, using PostgreSQL client tools matching the server (`PG_BIN` can specify
their directory). It does not clean the development database. The separate
`clean:development` command is a guarded operational tool requiring a reviewed
plan and verified backup; see [cleanup and restoration procedures](apps/api/docs/development-database-cleanup.md).
Do not run a seed, cleanup or pending migration against an existing database merely
to verify this checkpoint. Keep background pricing synchronization explicitly
disabled where the retained clean baseline requires it.

- [Backend documentation and script safety](apps/api/README.md)
- [Current API contracts](apps/api/docs/frontend-api-guide.md)
- [Admin/HR and pricing behavior](apps/api/docs/admin-hr-management-audit.md)
- [Workforce and manager dashboard](apps/api/docs/workforce-manager-dashboard-audit.md)
- [Future architecture roadmap](apps/api/docs/planning/technical-roadmap.md)
- [Checkpoint evidence and manual commit guide](apps/api/docs/repository-checkpoint.md)

Private QA archives and credential-bearing evidence stay outside Git; see the
[backend archive and evidence policy](apps/api/README.md#private-qa-history).

Customer ordering, Stripe sandbox setup, delivery demonstrations, fulfillment rules and test commands: [order/payment workflow](apps/api/docs/stripe-payments.md).
