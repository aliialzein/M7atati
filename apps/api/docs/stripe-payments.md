# Customer orders, Stripe sandbox and fulfillment

## Current verification — 3–4 December 2026

See the [order/payment lifecycle audit](order-payment-lifecycle-audit.md) for the current root cause, affected-order findings, regression results and actual sandbox acceptance. The historical verification sections below describe earlier work; their earlier “not executed” hosted-payment status has now been superseded by real isolated sandbox payments and fulfillment checks.

The reproduced checkout503 came from an API process denied outbound Stripe access (`StripeConnectionError` / `EACCES`). A mismatched active CLI signing secret was also corrected locally. Run the API and listener with provider access, use the listener-specific secret in the ignored backend `.env`, then restart the API. Neither a test-key prefix nor `/availability` proves external connectivity.

New immutable Checkout requests use a24-hour expiry aligned with the existing23-hour idempotency-recovery guard. Legacy Session-less requests rejected for an old expiry return409 for support reconciliation; they are never silently reset. Original orders86052/86053 were inspected read-only and remain unchanged; their distinct recovery requirements are documented in the audit. No refund or financial policy was invented.

## Discovery and scope

The repository was clean on `main` before this implementation. The backend is Express/TypeScript/Prisma 7/PostgreSQL; the frontend is **React/Vite JavaScript**, not Next.js/TypeScript. Its architecture, shared components, role navigation and existing API client were retained. No framework migration was attempted.

Reused: immutable SellingPrice/OrderQuote snapshots, exact decimal/BigInt pricing, UUID creation idempotency, customer ownership and guest tracking, cookie sessions/CSRF, existing role grants, PostgreSQL manager listing/analytics, manager assignment, employee claim/completion, serializable transaction retries and scoped refresh hooks. Manager analytics already read PostgreSQL; demo factories remain test/fixture utilities only.

Discovery queried existing rows before migration: 48 orders and 30 explicitly confirmed CASH payments. Historical currency and status values remain unchanged. No historical order was inferred to be paid. Missing pieces were durable Stripe attempts/events, a functioning checkout/webhook, delivery details, payment filtering in employee queues, customer pump discovery and payment/fulfillment synchronization. Old CHECK constraints permitted only IN_STATION/PICKUP and required a pump for all active orders; the migrations adapt these constraints for delivery.

## Lifecycle and business rules

- Order: AWAITING_PAYMENT -> PENDING -> IN_PROGRESS -> COMPLETED. CANCELLED remains a terminal branch for the existing eligible unpaid cancellation API.
- Stripe Payment attempt: PENDING -> PAID, EXPIRED or FAILED. Existing CASH/CONFIRMED records retain their existing semantics.
- Checkout redirects never confirm payment or cancel an order. Only a signed, verified webhook activates card fulfillment. Reading an already paid Session during a checkout retry waits for its webhook.
- Both manager assignment and employee claiming require confirmed payment, PENDING, no assignee, an active station and an active same-station EMPLOYEE with orders.update. Assignment uses claimedAt as the existing assignment timestamp. Completion stores completedAt and an attributed event; historical completion dates are still derived from events where appropriate.
- Orders use backend selling prices and deterministic currency rounding. Client prices/totals are rejected. Orders retain their price and quantity snapshots when tariffs change. There are no delivery fees or currency conversions.
- Stripe supports USD only, integer cents from 50 through 99,999,999 (a conservative integration bound, subject to account limits). The customer ordering UI offers USD. Legacy cash USD/LBP remains available through its existing APIs.
- IN_STATION card creation includes an IDLE pump belonging to the station. The schema has no pump-to-fuel compatibility relation, so no compatibility is invented. Fuel must exist and have an effective selling tariff.
- OUT_OF_STATION requires a logged-in customer, address and contact phone; it has no pump. Instructions/notes are bounded strings. This is a software delivery demonstration only.
- Card orders identify a pump without reserving/operating equipment. The partial unique reservation index still covers existing cash orders. No sensors, dispensing, tracking or routing infrastructure is added.

## API contracts

Existing paths are preserved instead of adding a duplicate /customer order system. Browser writes require existing cookies, trusted Origin and X-CSRF-Protection: 1. GET responses are no-store.

| Method | Path                                                    | Behavior                                                                        |
| ------ | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| GET    | /api/stations/picker                                    | Active station catalog                                                          |
| GET    | /api/stations/:id/pumps                                 | Existing endpoint now also permits CUSTOMER/orders.create for an active station |
| GET    | /api/fuel-types                                         | Existing fuel catalog                                                           |
| GET    | /api/fuel-prices/selling                                | Existing effective selling tariff API                                           |
| POST   | /api/orders/quotes                                      | Backend quantity and price snapshot                                             |
| POST   | /api/orders                                             | Idempotent unpaid order creation                                                |
| GET    | /api/orders/mine                                        | Authenticated customer's paginated history, payment state and assignee name     |
| GET    | /api/orders/:orderId                                    | Owned detail and safe payment records                                           |
| GET    | /api/orders/:orderId/events                             | Owned chronological lifecycle history                                           |
| POST   | /api/orders/:orderId/checkout-session                   | Create/reuse Stripe Checkout for the owner                                      |
| POST   | /api/payments/stripe/webhook                            | Signed raw Stripe event; no JWT or CSRF                                         |
| POST   | /api/webhooks/stripe                                    | Preserved webhook alias                                                         |
| GET    | /api/payments/availability                              | Safe sandbox availability; no secrets                                           |
| GET    | /api/manager/stations/:stationId/orders                 | Existing paginated real database orders                                         |
| GET    | /api/manager/stations/:stationId/orders/:orderId        | Scoped fulfillment details and payment state                                    |
| GET    | /api/manager/stations/:stationId/order-employees        | Eligible/historical employee choices                                            |
| POST   | /api/manager/stations/:stationId/orders/:orderId/assign | Body: {"employeeId": 123}                                                       |
| GET    | /api/employee/orders?status=PENDING                     | Paid, unassigned, same-station pending queue                                    |
| GET    | /api/employee/orders/mine                               | Currently assigned in-progress work                                             |
| GET    | /api/employee/orders/:orderId                           | Paid station order detail                                                       |
| POST   | /api/employee/orders/:orderId/claim                     | Empty body; atomic self-assignment                                              |
| POST   | /api/employee/orders/:orderId/complete                  | Empty body; assigned employee only                                              |

Quote example (IDs are actual catalog IDs, not fixed fixture requirements):

```json
{
  "stationId": 1,
  "fuelTypeId": 1,
  "currency": "USD",
  "fulfillmentType": "IN_STATION",
  "inputMode": "LITERS",
  "value": "10.000"
}
```

Response includes `quote.id`, `quantity`, `unitPriceMinor`, `totalMinor`, formatted unit price/total and a ten-minute expiresAt. Create using this quote and a new UUID idempotency key:

```json
{
  "quoteId": "returned-uuid",
  "idempotencyKey": "client-generated-uuid",
  "pumpId": 1,
  "notes": "Optional customer note"
}
```

For delivery, quote with `fulfillmentType: "OUT_OF_STATION"`; create with deliveryAddress, customerPhone and optional deliveryInstructions instead of pumpId. Creation returns `{order, replayed}` with HTTP 201 (new) or 200 (same request). Reusing the key with changed details returns 409. Invalid input returns 400, inaccessible resources 404, allocation/state conflicts 409.

Checkout has an empty JSON body. It returns `{url, paid:false}` when an open Session can be used; redirect to that HTTPS Stripe-hosted URL. If Stripe is paid but its webhook is still outstanding it returns `{processing:true,url:null}`. An expired Session is first recorded EXPIRED and returns 409; retry creates a fresh attempt. The order itself remains AWAITING_PAYMENT until confirmation.

Success and cancellation experiences reuse `/orders/:id?checkout=return` and `?checkout=cancel`. The success experience reads real backend state, polls every three seconds for up to two minutes and then offers refresh. The cancel experience leaves the order intact and offers payment retry. Customer/manager lists and details use 30-second/focus refreshes; employee views retain their existing refresh infrastructure. Existing abort/revision guards prevent superseded responses replacing new state.

## Durable Stripe processing and concurrency

Payment stores the UUID attempt key, exact immutable Checkout request, expected amount/currency, session ID/URL/expiry, PaymentIntent ID, capture amount and confirmation timestamp. A partial unique index permits at most one PENDING/PAID Stripe attempt per order; Session IDs and PaymentIntent IDs are unique. StripeEvent IDs durably deduplicate webhook processing.

A short serializable transaction locks the customer and order, checks current authorization/ownership and persists the attempt before making a provider request. Network calls happen outside transactions. Concurrent requests use the same Stripe idempotency key and exact parameters. Open Sessions are retrieved and reused. Declined cards leave the hosted Session open for another card attempt; they do not mark the order paid or open a second Session.

Unknown network outcomes remain PENDING and retry the original attempt. A known Session must be authoritatively expired before replacement, so the old one cannot accept payment. A Session-less ambiguous attempt older than 23 hours fails closed because Stripe may prune idempotency keys after 24 hours. An operator must reconcile that attempt using its metadata/idempotency key in Stripe before changing it; there is no automatic unsafe reset or deletion. This exceptional operator process has no new admin UI.

Webhook routing preserves raw bytes before Express JSON parsing and browser CSRF. The official SDK checks the signature/timestamp. Live events, Connect-account events and an incompatible API version are rejected. Handled Session events are completed, expired, async_payment_succeeded and async_payment_failed; only cards are enabled. Both the signed event and authoritative retrieved Session must match order ID, attempt UUID, stored Session identity, amount, currency and test mode. PaymentIntent identity must be present for a paid Session.

The order row lock serializes financial writes with cancellation/cash/fulfillment. PAID, exact capturedMinor, confirmedAt, PENDING order and the STRIPE history event commit together. Duplicate or late events cannot regress PAID or append a second transition. Failed transactions do not acknowledge success. Transient errors return non-2xx for Stripe retry. Asynchronous failure is recorded FAILED only for a complete/unpaid authoritative Session; asynchronous methods are not enabled by Checkout.

Manager assignment and employee claim use the same conditional PENDING/unassigned update in serializable transactions. The loser gets 409; events roll back with the update. Completion checks the authenticated assignee, station, active status and payment; repeats preserve the first completion timestamp/event. Customer access remains owned, manager access uses current station ownership, and employee mutations reload current role/permission/station state. No HR/Security grants were added. ADMIN's existing routes remain intact.

## Schema, migrations and local setup (PowerShell)

Use Node >=24 and npm from the repository root. Preserve an existing .env; never paste credentials into source control.

```powershell
npm.cmd ci
if (-not (Test-Path apps/api/.env)) { Copy-Item apps/api/.env.example apps/api/.env }
npx.cmd prisma validate --config apps/api/prisma.config.ts
npx.cmd prisma generate --config apps/api/prisma.config.ts
npx.cmd prisma migrate deploy --config apps/api/prisma.config.ts
npm.cmd --prefix apps/api run provision-order-permissions
npm.cmd run dev
```

The two non-destructive migrations are `20261129190000_stripe_order_fulfillment` (attempt/event storage, delivery/completion fields and provider-aware constraints/indexes) and `20261129193000_delivery_snapshot_constraints` (allow delivery quote/snapshot values and enforce delivery details). They do not reclassify old orders/payments. Both were applied locally. The generated Prisma client is tracked in this repository and has been regenerated. Do not use migrate reset or reseed a populated database.

The permission command adds only CUSTOMER orders.create/read, MANAGER orders.read/update, EMPLOYEE orders.read/update. Existing equivalent permissions are reused; it preserves every other role/grant. Existing role creation, station ownership, employee station assignments and selling prices must already be configured through the normal administration workflows. No demonstration users or tariffs are seeded by this feature.

API listens on 4000; Vite normally uses 5173. Configure these **backend-only** settings in apps/api/.env:

```dotenv
STRIPE_ENABLED=true
STRIPE_SECRET_KEY=<your sk_test_ sandbox secret>
STRIPE_WEBHOOK_SECRET=<whsec_ returned by Stripe CLI>
STRIPE_CURRENCIES=USD
WEB_APP_URL=http://localhost:5173
ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
```

WEB_APP_URL must be an origin listed in ALLOWED_ORIGINS. STRIPE_FRONTEND_URL remains a compatibility fallback. Missing config or a live key never enables Stripe. Existing cash startup remains available when cards are unconfigured. Never put these secrets into VITE variables. SDK 23.2.0 and API version 2026-11-18.endive are pinned; configure Stripe's snapshot event endpoint/account version accordingly.

Run Stripe CLI separately:

```powershell
stripe login
stripe listen --events checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed --forward-to http://localhost:4000/api/payments/stripe/webhook
```

Copy the CLI's whsec_ signing secret into apps/api/.env STRIPE_WEBHOOK_SECRET and restart the API. The CLI signing secret differs from a dashboard endpoint's secret. A generic stripe trigger creates an unrelated synthetic Session; acceptance requires a Session created from an application order.

## Manual acceptance checklist

1. Configure test keys/CLI above; log in as a customer. Select an active station, IN_STATION, an IDLE station pump, fuel and positive quantity. Review the server quote, create the order and choose Pay / retry with Stripe.
2. Pay on hosted Checkout with **4242 4242 4242 4242**, any valid future expiry and any three-digit CVC. No real money moves. Return to the order; it must show processing until the webhook confirms, then PENDING and PAID.
3. Log in as that station's manager. Find the same paid order, open details and assign an active employee at that station. The employee must see it in My Work, complete it, and the customer/manager must both show COMPLETED.
4. Repeat with OUT_OF_STATION, address, contact phone and instructions, without a pump. After confirmed payment, claim it from the station employee Pending Orders. Another employee's refreshed queue must omit it. Complete it and compare all views.
5. Use **4000 0000 0000 0002** to simulate a declined card. The order stays unpaid and absent from fulfillment. Retry in the same hosted Session with the successful test card.
6. Close/cancel Checkout. The order remains AWAITING_PAYMENT and retry reuses its open Session. Expire a Session in Stripe sandbox; the next retry reconciles it before creating another attempt.
7. Stop CLI forwarding while paying. Returning to the success URL must show processing, not success. Restore forwarding/resend the actual event; the order becomes PENDING exactly once. Duplicate delivery must not create another event/payment.
8. Check two employees claiming at once, manager assignment racing a claim, wrong-station assignment, inactive staff, cross-customer reads and repeated completion. Unpaid orders must never enter either fulfillment queue.

## Verification commands and boundaries

```powershell
npm.cmd --prefix apps/api run typecheck
npm.cmd --prefix apps/api run lint
npm.cmd --prefix apps/api test
npm.cmd --prefix apps/api run test:postgres
npm.cmd --prefix apps/web test
npm.cmd --prefix apps/web run build
npm.cmd --prefix apps/api run build
```

`test:postgres` requires a local DATABASE_URL and permission to create a temporary schema. It applies actual migrations in a random orders_test_<UUID> schema, runs real production services/transactions with a deterministic Stripe adapter, then removes only that schema. It never rewrites application tables or contacts Stripe. Unit/HTTP tests use Jest doubles; frontend helper regressions use node:test. This Vite JavaScript workspace has no standalone TypeScript/lint scripts; the production build compiles JSX. A pg adapter deprecation warning about concurrent queries can occur on pg 8; it does not fail assertions and is not suppressed.

Real hosted Checkout with merchant credentials, browser layout/interaction acceptance and live CLI forwarding are external/manual verification steps. No actual Stripe account was contacted during implementation. There are no live payments, refunds/disputes, delivery tracking, physical dispensing or automatic order deletion.

## Official references

[Hosted Checkout](https://docs.stripe.com/checkout/quickstart), [fulfillment](https://docs.stripe.com/checkout/fulfillment), [signed raw webhooks](https://docs.stripe.com/webhooks), [sandbox test cards](https://docs.stripe.com/testing), [idempotency](https://docs.stripe.com/api/idempotent_requests).

## Final implementation report and suggested commits

Verification executed on 29 November 2026:

| Check                                                              | Result                                                           |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Prisma schema validation / client generation                       | PASS                                                             |
| Both non-destructive migrations / additive permission provisioning | PASS, applied locally                                            |
| API TypeScript / ESLint / production build                         | PASS                                                             |
| Jest unit and HTTP integration suites                              | **1,353 passed, 0 failed; 48 suites**                            |
| Isolated PostgreSQL workflow/concurrency tests                     | **16 passed, 0 failed**                                          |
| Frontend node:test                                                 | **41 passed, 0 failed**                                          |
| Frontend Vite production build                                     | PASS                                                             |
| Standalone frontend TypeScript / lint                              | Not configured in the existing JavaScript workspace              |
| Hosted Stripe / browser acceptance with actual sandbox credentials | Not executed; external test keys and webhook forwarding required |

After verification, aggregate application data still has the original 48 orders and 30 confirmed cash payments with the same statuses/currencies/types. No isolated test schemas remain. No application credentials were changed, no Stripe account contacted, and no Git commit/push performed.

Suggested atomic commits (paths below are repository-relative; generated client changes belong with the schema):

1. `feat(api): persist sandbox payment attempts and delivery lifecycle`
   - apps/api/prisma/schema.prisma
   - apps/api/prisma/migrations/20261129190000_stripe_order_fulfillment/migration.sql
   - apps/api/prisma/migrations/20261129193000_delivery_snapshot_constraints/migration.sql
   - changed files under apps/api/src/generated/prisma (including new models/StripeEvent.ts)
   - apps/api/src/database/prisma.ts and apps/api/tests/unit/postgres.test.ts
2. `feat(api): verify Stripe payments and enforce paid fulfillment`
   - apps/api/src/app.ts
   - apps/api/src/modules/payments/stripe.adapter.ts, stripe.config.ts, stripe.routes.ts, new stripe.repository.ts and stripe.service.ts
   - apps/api/src/modules/orders/orders.repository.ts, orders.routes.ts, orders.service.ts and orders.validation.ts
   - apps/api/src/modules/stations/stations.routes.ts and stations.service.ts
   - apps/api/scripts/provision-order-permissions.ts, apps/api/package.json and apps/api/.env.example
   - apps/api/tests/database/order-fulfillment.verify.ts
   - apps/api/tests/fixtures/orders.ts
   - changed integration tests: api-contract-inventory, cash-confirmation, employee-order-work, employee-orders, manager-orders, order-tracking, stripe-gate
   - changed unit tests: order-pricing, order-station-concurrency and stripe
   - apps/api/docs/frontend-api-guide.md (route inventory must accompany backend contracts)
3. `feat(web): order and track sandbox fuel fulfillment`
   - apps/web/src/features/customer/OrderFuel.jsx, CustomerOrders.jsx, checkout.js and new PaymentCheckout.jsx
   - apps/web/src/features/employee/EmployeeOrders.jsx
   - apps/web/src/pages/orders/OrdersPage.jsx and OrderDetailPage.jsx
   - apps/web/tests/customer.test.js
4. `docs: document sandbox setup and fulfillment acceptance`
   - README.md, apps/api/README.md, apps/web/README.md
   - apps/api/docs/stripe-payments.md, manager-orders.md, employee-orders.md and employee-order-work.md

Backend files introduced are the payment repository/service, permission provisioning command, two SQL migrations, generated StripeEvent model and isolated database test runner. Frontend introduces only PaymentCheckout; all other work extends existing modules/components. The existing Stripe SDK dependency and package-lock dependency versions are unchanged. Payment processing and fulfillment remain separate modules.

## Stripe MCP planner review and local activation - 30 November 2026

The requested setup sequence was completed: installed official @stripe/cli globally (CLI 1.55.15), ran stripe agent setup and verified the Codex Stripe plugin installed. The official tools CLI plugin (0.21.0) was also installed. The Stripe best-practices skill and its payments reference were consulted.

`stripe_implementation_planner` was called against Stripe's official MCP server with M7atati's existing physical-fuel, one-time USD, browser-based sandbox requirements and current architecture. The returned decision tree was completed using its returned guide ID. The accepted shape is hosted Checkout for a web browser. No subscription, invoice, Connect/platform or new sandbox is needed. The planner's general conversion suggestions (additional payment methods and Adaptive Pricing) remain outside the explicit card-only, fixed-USD proof-of-concept requirements.

Tailored implementation plan and review:

1. Retain the existing hosted Checkout Sessions integration, backend pricing snapshots, customer ownership checks and official Node SDK. The current implementation already matches this architecture; no parallel checkout system is needed.
2. Keep credentials server-only and sandbox-only. Verify the existing local key with a read-only Stripe request before activation. Set WEB_APP_URL to the actual frontend origin in ALLOWED_ORIGINS and enable STRIPE_ENABLED only for this sandbox configuration.
3. Use a local Stripe CLI listener to forward the four Checkout lifecycle events to /api/payments/stripe/webhook. Store its signing secret in the local API .env. Keep CLI event version aligned with the pinned SDK/event verifier.
4. Retain raw-body signatures, authoritative Session reconciliation, exact amount/currency checks, durable idempotency and transactional PAID -> PENDING activation. A redirect is never payment proof. Do not relax these protections to get a demonstration working.
5. Verify both successful and invalid signatures, then use the authenticated customer UI to create a real application order and complete hosted Checkout with a Stripe test card. Verify the paid order appears for the correct station's manager/employees and completes through the existing fulfillment workflow.
6. Suggested subsequent improvements: an authenticated operator reconciliation flow for old ambiguous attempts; structured internal diagnostics that distinguish invalid signatures, API-version mismatches and payment-snapshot mismatches without logging secrets; and a deliberate event-version rollout/replay strategy before changing the SDK/API version. These are recommendations, not changes made during local activation.

Local activation results:

- The provided sandbox key authenticated successfully via a read-only balance request with API version 2026-11-18.endive. No balance amounts or credentials were printed, and no charge was created.
- The listener reported that same event API version. Its signing secret was stored locally without printing it. STRIPE_ENABLED=true and WEB_APP_URL=http://127.0.0.1:5173 were saved in the ignored apps/api/.env; existing API key values were preserved.
- The existing API development watcher was refreshed without changing source bytes. GET /api/payments/availability now reports card.available=true, currencies=[USD]. The frontend is serving on http://127.0.0.1:5173.
- A correctly signed benign, unhandled balance event returned HTTP 200; the same request with an invalid signature returned HTTP 400. Neither request created a payment or changed an order. This checks the local verifier; it does not claim a customer has paid or prove a full hosted checkout.
- Focused Stripe tests: 22 passed, 0 failed across 2 Jest suites.
- The current listener is a development process, not a production deployment. After stopping/restarting it, follow the CLI setup above and ensure the active listener's signing secret is configured before testing payments.

No live-mode activation, payment creation, refund, database reset, Git commit or push was performed by this setup. Hosted Checkout remains a manual acceptance step for an authenticated customer using an actual application order.
