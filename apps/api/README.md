# Ma7atati API

The API runs on Express, TypeScript, Prisma, and PostgreSQL. The React application is in the sibling `apps/web/` workspace.

Install dependencies with `npm ci` at the repository root using Node 24+ and npm 11.6.2+, then configure `apps/api/.env` from the example. See the root setup instructions for explicit Prisma commands and the Windows npm selection workaround. Do not initialize or reseed an already populated database. From this directory, start the API with `npm run dev`, or build it and run `npm start`.

- [Full-stack setup](../../README.md)
- [HTTP contracts, roles, and permissions](docs/frontend-api-guide.md)
- [Backend script inventory](docs/api-scripts-audit.md)

Customer ordering, Stripe sandbox setup, delivery demonstrations, fulfillment rules and test commands: [order/payment workflow](docs/stripe-payments.md).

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
