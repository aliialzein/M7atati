# SmartStation frontend

The React application uses React 18.3.1, Vite 6 and React Router 7 in declarative browser mode, and the Ma7atati HTTP API. See the [project README](../../README.md) for PostgreSQL setup, Node 24+/npm 11.6.2+ requirements and commands to run both applications. Install from the repository root; the root lockfile keeps one React instance for routing and rendering.

## Source layout

| Directory         | Responsibility                                                      |
| ----------------- | ------------------------------------------------------------------- |
| `src/app/`        | Route registration and role-aware navigation                        |
| `src/pages/`      | One React component per route, grouped by domain                    |
| `src/features/`   | Forms, account/session state, and components shared within a domain |
| `src/api/`        | HTTP client, cookie-session refresh, and request hooks              |
| `src/components/` | Dashboard shell and reusable UI primitives                          |
| `src/styles/`     | Shared layout, tokens, and responsive styles                        |
| `src/lib/`        | Formatting and file-download helpers                                |
| `tests/`          | Session refresh and dashboard-role regression tests                 |

Auth styles are colocated with the shared auth form. Dashboard pages share form, table, card, and layout styles. For a new screen, place its page component under its domain in `src/pages/`, register the route in `src/app/App.jsx`, and define its navigation and access rules in `src/app/access.js`. The backend enforces authorization for every protected API call.

## Routes

| Route                                | Page                                                    |
| ------------------------------------ | ------------------------------------------------------- |
| `/`                                  | Public M7atati homepage                                 |
| `/login`                             | Sign in for all six supported roles                     |
| `/home`, `/profile`                  | Role-specific dashboard and account details             |
| `/orders`, `/orders/:id`             | Branch order list and order detail                      |
| `/attendance`, `/shifts`, `/reports` | Attendance, role-scoped schedules, and branch analytics |
| `/people`, `/stations`, `/fuel`      | Staff, stations, and fuel tariffs                       |

## Frontend checks

The General CEO maps to the backend `ADMIN` role and can choose any branch. The Station Manager maps to `MANAGER` and is always scoped to the station returned by `/api/stations/managed`. The backend checks station ownership and permissions on every protected request.

All six roles use `/home`, which renders only the authenticated role's content.
HR has an employee overview, restricted employee creation/transfers and a future-shift planner.
Employees have current attendance and assigned-order summaries; Customers have recent
orders. Customers can create in-station and demonstration delivery orders, use Stripe sandbox Checkout and track fulfillment. Employees claim paid station orders or complete manager-assigned work. See the [payment workflow guide](../api/docs/stripe-payments.md). Security has authenticated profile/station context; live monitoring is
not integrated. Staff orders, stations and pricing remain role-protected.
Manager People supports the existing API's active-status filter and Reset;
Reset clears search/status/page and refreshes without clearing the selected account.

Manager employee account details are read-only; account writes remain restricted
to their existing ADMIN/HR policies. Manager Orders supports eligible pending-order
assignment and assigned/completed employee filters, including historical workers.
Assignment uses existing orders.update permission and never charges again.
Manager and ADMIN historical analytics use Beirut reporting validation, including
the exact exclusive end-of-today boundary. Logout returns to the public homepage.
There is no customer registration page yet, so public navigation has no Register link.

```sh
npm ci
npm test
npm run build
```

Local requests go through Vite's `/api` proxy to the Express server. Git-tracked environment examples contain configuration names and safe defaults. Set private credentials on the backend.

Shared navigation metadata lives in `src/app/navigation.js`; API refresh state and
accessible primitives are shared rather than reimplemented per page. See the
[UI conventions and verification](docs/ui-ux-audit.md),
[pricing and directory contracts](../api/docs/admin-hr-management-audit.md) and
[workforce/dashboard guide](../api/docs/workforce-manager-dashboard-audit.md).
The manager home page uses persisted station data. Global analytics, interactive
maps and automatic station allocation remain future work.

Optional real browser checks use an existing Chrome CDP endpoint on127.0.0.1:9340,
an isolated database schema and temporary API4001/Vite5174. From the repository
root run `npm --prefix apps/api run test:browser:management` or
`npm --prefix apps/api run test:browser:workforce`, one at a time.
The runners refuse occupied application test ports and remove their own schema
and servers; stop only the Chrome process/profile you created. No Playwright
installation or developer account password is required. Provider-facing payment
acceptance is a separate opt-in procedure in the payment guide.
