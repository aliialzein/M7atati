# FEAT-002 — Stripe groundwork; payment integration blocked by lifecycle decision

The user explicitly selected **Keep the lifecycle unchanged** on29November2026 after reviewing the incompatibility. Accordingly this feature is **not a completed payment gateway**. Only safe SDK/configuration/availability/signature groundwork is installed. No Checkout Session is created, no charge initiated, no payment attempt/event storage or Manager card-allocation workflow is enabled. Adding credentials alone cannot enable it.

## Existing invariants retained

- Cash: AWAITING_PAYMENT (unpaid, no pump) → Manager cash confirmation with reservation → PENDING → Employee allocation IN_PROGRESS → COMPLETED. Cancel only eligible unpaid/unassigned/no-payment orders, with existing replay/ownership rules.
- `orders_active_pump_required_check` requires pump_id for PENDING/IN_PROGRESS. Partial unique `orders_active_pump_key` allows one active order per pump.
- `payments_cash_confirmation_check` requires human confirmer for a confirmed timestamp and CASH/CONFIRMED/exact captured values. A confirmed Stripe payment cannot simply be inserted under that constraint. Existing unique confirmed-cash index must remain intact.
- Actor user ID is already nullable and actorType string, so future provider attribution can use a provider identity without inventing a staff account, but no such financial event is written now.
- Current order creation has no persisted card-method/attempt contract; all existing order creation and cash/idempotency payloads remain unchanged. No second order system, no reinterpretation of AWAITING_PAYMENT as paid and no weakening of PENDING reservations.

The required *paid without a pump* state cannot fit those invariants unchanged. Proposed PAID_AWAITING_PUMP/provider REVIEW representation was declined, so actual Stripe workflow is Blocked, not a bug and not a mocked operational feature. No schema/migration was prepared/applied for an unapproved lifecycle. Existing schemas/migrations/UTC fix unchanged.

## Implemented and tested groundwork

- Official `stripe` **23.2.0**, exact API workspace dependency, API **2026-11-18.endive**. SDK requires Node>=20; project Node>=24/runtime25 meets it. No Stripe.js/Elements. Authorized npm install updates API package/root lock; no unrelated dependency declarations upgraded. npm also pruned extraneous installed packages as reported by its installation output.
- Pure typed preparatory Checkout parameter builder: payment mode, `allowed_payment_method_types:['card']` (current API), one line item using integer stored USD cents, trusted return URLs, no adaptive pricing/discounts/tax. No provider network method calls this builder. Local conservative preparatory bound50–99,999,999USDcents is not advertised as Stripe's universal maximum: current network/settlement/account limits still require merchant verification. No LBP conversion; cash USD/LBP unchanged.
- GET `/api/payments/availability`: public/no-store; cashCurrenciesUSD/LBP, card.availablefalse/currenciesempty/reason lifecycle_not_approved. No secret/configuration values exposed. `/order-fuel` remains cash only and says Card is unavailable. No nonfunctional card selection advertised.
- POST `/api/orders/:orderId/checkout-session`: authenticated Customer with orders.create and existing owned read scope; strict empty input, CSRF intact. Owned order503 unavailable; foreign404; unauthenticated401/non-Customer403. No state mutation/provider request. This is a guarded unavailable boundary, not implemented Session creation/resumption.
- POST `/api/webhooks/stripe`: exact raw-body route before global JSON/CSRF,64KB limit, no JWT/browser CSRF on this endpoint alone. Official SDK signature verification; wrong signature/modified/stale payload/environment/API version/Connect account rejected400 when configured. Disabled/unconfigured503. A valid synthetic signature also returns retryable503 because no durable financial handler is approved; **never200 merely because a signature/event name is valid**. Ordinary parsing and CSRF elsewhere unchanged. Existing error handler sanitizes503 bodies to InternalServerError; safe status/availability identify the unavailable feature.

## Configuration — examples only, actual .env unchanged

`STRIPE_ENABLED=false`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CURRENCIES=USD`, `STRIPE_FRONTEND_URL` (trusted origin also listed in existing ALLOWED_ORIGINS). Keys are server-only; no VITE secrets. Missing/invalid/live-mode credentials do not activate cards or prevent normal API/cash startup. Only test-key syntax is accepted by configuration groundwork; no credentials generated, printed, invented or sent to the client. SDK signature tests use an explicitly test-only signing string, not real account credentials. No Stripe account/API was contacted.

## Deferred durable design, not implemented behavior

After lifecycle approval, before any provider Session call: persist immutable order method and an attempt identity/payload/expected integer amount/currency, stable provider idempotency key and lease under short row-lock transaction; one payable/unresolved attempt per order; unique Session/PaymentIntent IDs and durable processed event IDs. Make network call outside the transaction. Lost response/local persistence failure/process restart must reconcile the original attempt rather than create a new payable Session. Do not blindly reuse an aged provider idempotency key without checking its retention/reconciliation contract.

Webhook processing must retrieve authoritative Session/PaymentIntent state and verify merchant/test environment, local attempt/order identity, amount/currency, successful payment and absence of conflicting confirmation, then transactionally store provider payment truth, event and approved paid-before-pump state. Metadata/return URLs are not proof. Duplicates/out-of-order events must be durable/idempotent, transient errors retryable. Manager allocation must reserve compatible available same-station pump atomically and enter existing PENDING without new payment; Employee queue must exclude paid-unallocated orders. Existing analytics must keep currencies and collected-vs-completed metrics separate.

Cancellation must block new attempts, conclusively expire/reconcile an open Session outside DB transactions, then cancel only if no successful/unresolved payment. Remote/local races need compensation and restricted reconciliation records for captured money that cannot fulfill. Never drop a verified charge or use unpaid cancellation for paid orders. Refund/dispute/operations policy and merchant eligibility remain prerequisites; no automatic refund or live transaction is authorized here.

## Future sandbox setup (do not run against the currently blocked gateway)

After approved lifecycle/schema implementation, review SQL/pending history and seek explicit migration approval. No Stripe migration command is applicable now. User supplies actual test keys manually, never in chat. Configure trusted origin, API version and test-mode webhook signing secret; restart existing services. Stripe CLI is not installed by this task.

Windows PowerShell (once unblocked and sandbox contact explicitly authorized):

```
stripe login
stripe listen --events checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed --forward-to http://127.0.0.1:4000/api/webhooks/stripe
npm.cmd run dev
```

Git Bash:

```
stripe login
stripe listen --events checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed --forward-to http://127.0.0.1:4000/api/webhooks/stripe
npm run dev
```

The CLI prints a signing credential: keep it local and put it in .env manually, not reports. A CLI-triggered synthetic event alone does not prove a local order was paid. Actual sandbox acceptance must create a dedicated Customer order via real UI, follow hosted Checkout using official test methods, receive actual signed matching webhook, inspect PostgreSQL payment/events, allocate pump as Manager, fulfill as Employee and compare Customer/Manager views/analytics. Also test decline, cancel-return/resume, duplicate/invalid events and cash regression. Those scenarios remain Blocked here.

## Official sources consulted

[Checkout](https://docs.stripe.com/payments/checkout), [fulfillment](https://docs.stripe.com/checkout/fulfillment), [raw-body/signatures](https://docs.stripe.com/webhooks), [currency/limits](https://docs.stripe.com/currencies), [testing](https://docs.stripe.com/testing), [Session expiry](https://docs.stripe.com/api/checkout/sessions/expire), [idempotency](https://docs.stripe.com/api/idempotent_requests), [current Session parameters](https://docs.stripe.com/api/checkout/sessions/create), [API versioning](https://docs.stripe.com/api/versioning), [SDK release](https://github.com/stripe/stripe-node/releases/tag/v23.2.0).
