# Ma7atati API

The API runs on Express, TypeScript, Prisma, and PostgreSQL. The React application is in the sibling `apps/web/` workspace.

Install dependencies with `npm ci` at the repository root using Node 24+ and npm 11.6.2+, then configure `apps/api/.env` from the example. See the root setup instructions for explicit Prisma commands and the Windows npm selection workaround. Do not initialize or reseed an already populated database. From this directory, start the API with `npm run dev`, or build it and run `npm start`.

- [Full-stack setup](../../README.md)
- [HTTP contracts, roles, and permissions](docs/frontend-api-guide.md)
- [Backend script inventory](docs/api-scripts-audit.md)

Customer ordering, Stripe sandbox setup, delivery demonstrations, fulfillment rules and test commands: [order/payment workflow](docs/stripe-payments.md).

## Backend module organization

Domain modules use one canonical file per applicable responsibility:
`<module>.controller.ts`, `.service.ts`, `.repository.ts`, `.routes.ts`,
`.validation.ts` and `.types.ts`. Multiple named exports preserve independent
operations and dependency injection; a routes file may export several routers.
Small lookup modules such as `fuel-types` do not need artificial service or type
layers. Analytics infers its response types and keeps request types with validation.

Authentication, password changes and recovery now share `auth.service.ts`.
`auth.repository.ts` owns authentication, password replacement and recovery
persistence; `RecoveryStore` lives in `auth.types.ts`. Pricing-policy operations
share `fuel-prices.service.ts` with reference and selling-price operations. The
manager operational dashboard shares `analytics.service.ts` with historical
station analytics, and its query batch lives in `analytics.repository.ts` using
the caller's existing repeatable-read transaction. HR shift mutations share
`attendance.service.ts`; their schemas live in `attendance.validation.ts`.
Business decisions and lock ordering remain within the existing transaction
callbacks, including pricing and shift mutations.

Superseded source paths, relative to `src/modules/`:

| Previous file                           | Canonical destination                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| `auth/password-change.service.ts`       | `auth/auth.service.ts`; persistence in `auth/auth.repository.ts`                     |
| `auth/recovery.service.ts`              | `auth/auth.service.ts`                                                               |
| `auth/recovery.repository.ts`           | `auth/auth.repository.ts`; `RecoveryStore` in `auth/auth.types.ts`                   |
| `fuel-prices/pricing-policy.service.ts` | `fuel-prices/fuel-prices.service.ts`                                                 |
| `analytics/dashboard.service.ts`        | `analytics/analytics.service.ts`; query batch in `analytics/analytics.repository.ts` |
| `attendance/shift-management.ts`        | `attendance/attendance.service.ts`; schemas in `attendance/attendance.validation.ts` |

Specialized components remain separate for distinct technical responsibilities:

- Auth: `password.service.ts` (bcrypt), `token.service.ts` (JWT and token hashing),
  `recovery.mail.ts` (mail transport), `recovery.config.ts` (recovery configuration).
- Fuel prices: `oilapi.provider.ts` (provider transport and normalization),
  `pricing.scheduler.ts` (timers, overlap prevention and shutdown). The scheduler
  consumes the canonical service; consolidation does not enable synchronization.
- Attendance: `attendance.query.ts` (shared history predicates),
  `attendance.reports.ts` (CSV/PDF generation).
- Users: `users.policy.ts` (role-assignment authorization).
- Orders: `orders.pricing.ts` (exact money/volume calculations),
  `orders.guest-access.ts` (guest access security), `orders.demo.ts` (pure fixtures
  still exercised by dedicated tests; not production order storage).
- Payments retains its existing `stripe.service.ts`, `stripe.repository.ts` and
  `stripe.routes.ts` names as its single implementations of those layers.
  `stripe.adapter.ts` creates provider request parameters, `stripe.config.ts`
  owns provider configuration, `stripe-recovery.ts` independently inspects and
  reconciles uncertain provider outcomes, and `payment-eligibility.ts` is a shared
  order/payment eligibility policy. Recovery's deferred service imports remain
  intentional; no compatibility re-export files are needed.

This organization changes no endpoints, DTOs, permissions, database models or
payment rules. Global analytics pipelines, maps, geolocation and allocation remain
future work. No migration or dependency change is needed.

## Current implementation guides

- [Historical dates and Beirut timezone rules](docs/date-handling-audit.md)
- [Safe logging and request correlation](docs/logging-audit.md)
- [Payment confirmation, local listener and recovery](docs/order-payment-lifecycle-audit.md)
- [People, stations, role restrictions and pricing policies](docs/admin-hr-management-audit.md)
- [HR scheduling, transfer conflicts and manager dashboard](docs/workforce-manager-dashboard-audit.md)
- [Database backup, restoration and guarded cleanup](docs/development-database-cleanup.md)
- [Planned analytics, maps and allocation](docs/planning/technical-roadmap.md)

These domain guides describe implemented behavior except the explicitly proposed
planning documents. Historical verification counts are dated evidence, not proof
of the present worktree. Run the supported commands for current evidence.

The [repository checkpoint](docs/repository-checkpoint.md) records the current full-suite results, dependency advisory assessment and ordered manual commit commands. The API uses Zod 4 with explicit input defaults before numeric query transformations. Prisma remains 7.10.1; its configuration-only Effect dependency has a scoped security override. No migration is required for these dependency fixes.

## Private QA history

The private `M7atati_QA_Archive` directory alongside the repository contains
versioned final submission documents and historical cash-MVP evidence. Its
`Final_Submission/`, `Historical_QA/`, `Execution_Evidence/`,
`Temporary_QA_Tooling/` and `Cleanup_Manifest/` directories preserve original
paths, category copies and SHA-256 dispositions. Consult that archive's own index
for its version. Raw evidence can contain fixture credentials or authentication
state and must not be uploaded. Archive paths are not deployment configuration.

Old `outputs/qa-m7atati/execution/` references are historical evidence locators;
current explicit verifiers may create new ignored output at those paths. No
runtime or CI job depends on the archive. The historical final submission recorded
259 passing, zero failed and ten blocked latest cases out of269. Raw historical
results were255 passing, two failed and12 blocked; these are prior snapshots,
and its Word documents still require pagination/clipping review before submission.
Current Stripe/recovery behavior is documented in the guides above.

`docs/qa-test-data.md` remains private and ignored; obtain any retained account
credentials through the developer. Never reset passwords or reseed the application
database for a smoke test. Permanent tests, fixtures and provisioning scripts remain
supported in this repository; see the [script safety inventory](docs/api-scripts-audit.md).
