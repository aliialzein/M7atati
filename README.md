# SmartStation / Ma7atati

SmartStation is a React interface for the Ma7atati Express API and PostgreSQL database.

- [apps/web/](apps/web/) contains the Vite application and the browser API client.
- [Frontend architecture](apps/web/README.md) maps the routes, feature components, and shared code.
- [apps/api/](apps/api/) contains the API workspace, Prisma schema, migrations, and API tests.
- [Backend API contract](apps/api/docs/frontend-api-guide.md) documents the HTTP endpoints and authorization rules.

## Run locally

Use Node.js 24 or later and PostgreSQL. Create a development database first, then configure `apps/api/.env` using the supplied example. Set `DATABASE_URL`, generate separate JWT secrets with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`, and allow your exact frontend origin in `ALLOWED_ORIGINS`.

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

Run commands from the project root (`C:\Users\alial\Downloads\Projects\M7atati`). For an already configured checkout, start PostgreSQL and run `npm run dev`; stop both services with Ctrl+C. In PowerShell, use `npm.cmd` if execution policy blocks `npm.ps1`.

In VS Code, choose **Terminal > Run Task > Run Full Stack**, or use **Start Backend** and **Start Frontend** separately. The tasks use the root npm scripts. The current frontend lives in `apps/web/` and the API in `apps/api/`. An ENOENT error for a `backend/` or `frontend/` package path indicates an obsolete task. Store API configuration in `apps/api/.env`, including `ALLOWED_ORIGINS=http://127.0.0.1:5173,http://localhost:5173`.

Check the API at [health](http://127.0.0.1:4000/api/health) and [database readiness](http://127.0.0.1:4000/api/health/ready). The latter should return `{"status":"ok","database":"connected"}`. Frontend requests to `/api` use Vite's proxy; no separate frontend environment file is required for the default local ports.

## Set up a station

1. Sign in as an administrator, create a station, create a manager and employee, then assign the manager on the station page.
2. For a local development database, run `node node_modules/tsx/dist/cli.mjs apps/api/scripts/provision-local-catalog.ts 1` with the new station ID to provision gasoline, diesel, and pumps 1 and 2. Existing pump state is preserved.
3. Publish an effective selling tariff under **Fuel prices**. Authenticated Customers review an order quote, create an in-station or demonstration delivery order and pay through Stripe sandbox; guest API support does not include a guest checkout page. The existing cash API still allows the station manager to confirm cash with an available pump. Employees claim and complete software orders through their interface or the authorized API; physical dispensing is not integrated.
4. Managers can view and export attendance and check branch analytics. The CEO can open orders and analytics for any branch from the dashboard.

The optional reference pricing provider uses a server-side `OILAPI_API_KEY`. Checkout uses the selling tariffs stored in PostgreSQL.

## Build and deployment

```sh
npm run build
npm test
```

Serve `apps/web/dist` with SPA fallback and forward `/api` to the backend. Start the compiled API with `npm --prefix apps/api start`. Keep the frontend and API same-site and use HTTPS in production. Set the permitted frontend origins explicitly and keep the PostgreSQL and JWT credentials on the API host.

## Private QA history

Final submission files, historical reports and one-off execution tooling are archived locally outside Git. See [the archive guide](apps/api/docs/qa-evidence-archive.md). Permanent regression tests, opt-in database verification, QA seed modules and permission reconciliation scripts remain supported in the application tree. Do not reseed or migrate an existing QA database as part of repository cleanup.

Customer ordering, Stripe sandbox setup, delivery demonstrations, fulfillment rules and test commands: [order/payment workflow](apps/api/docs/stripe-payments.md).
