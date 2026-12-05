# API scripts and verification safety

Current inventory for the December5,2026 repository checkpoint. Commands run
from the repository root unless noted. The [API guide](frontend-api-guide.md)
remains the HTTP contract. Old removed runners are recoverable from Git history;
they are not current entry points. This replaces the superseded November24
inventory that incorrectly claimed PostgreSQL runners were unavailable.

## Permanent verification

| File / command                                                                          | Safety and dependencies                                                                                                                                           | Checkpoint treatment                                                                                  |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `tests/database/order-fulfillment.verify.ts`; `npm --prefix apps/api run test:postgres` | Random local schema; provider mock, genuine database transactions                                                                                                 | Run                                                                                                   |
| `tests/database/admin-hr.verify.ts`; `test:postgres:management`                         | Random local schema; deterministic reference provider                                                                                                             | Run                                                                                                   |
| `tests/database/workforce.verify.ts`; `test:postgres:workforce`                         | Random local schema; no provider calls                                                                                                                            | Run                                                                                                   |
| `tests/database/timestamp-persistence.verify.ts` / `test:postgres:timestamps`           | Loopback `m7atati`, `m7atati_ci` or task-owned checkpoint database only; session-local temporary table, no operational writes                                     | Explicit --allow-local-qa; exercised in disposable PostgreSQL and included in CI                      |
| `tests/database/repository.verify.ts`; `test:postgres:repository`                       | Creates a new uniquely named database; real Prisma migration replay, seed, catalog and health; --cleanup delegates backup/restore to a second disposable database | Run; never copies normal records                                                                      |
| `tests/database/development-cleanup.verify.ts`; root `test:postgres:cleanup`            | Backs up supplied source, requires no other clients and an explicit retained-ID plan; destructive tests run on its restore                                        | Do not target the normal database; invoke only through new disposable-fixture verifier for checkpoint |
| `scripts/qa/admin-hr-live.ts`; `test:browser:management`                                | Isolated schema, Chrome CDP9340, API4001/Vite5174; external reference fixture                                                                                     | Run separately from workforce browser                                                                 |
| `tests/database/workforce.verify.ts --browser`; `test:browser:workforce`                | Same isolated data and temporary ports; existing task Chrome                                                                                                      | Run; no normal account password required                                                              |

PostgreSQL role must have CREATE DATABASE/SCHEMA privileges. Client tools for
backup/restore must match the server; `PG_BIN` overrides the directory. Windows
uses .exe tools; Unix uses tools on PATH. CI runs fresh provisioning without the
optional backup branch, avoiding a dependency on the hosted runner's client version.
The normal database's background pricing remains disabled throughout verification.
The cleanup tool intentionally rejects unknown tables or a different schema and
must be re-audited if the schema evolves.

## Script inventory

| Repository-relative script under apps/api/scripts | Purpose                                              | Classification                    | Writes / guard                                                                  |
| ------------------------------------------------- | ---------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------- |
| `admin-provisioning.ts`                           | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `attendance-permissions.ts`                       | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `clean-development-data.ts`                       | Reviewed plan and verified backup gated cleanup      | Destructive maintenance           | NEVER run for checkpoint; explicit separate operational authorization           |
| `create-admin.ts`                                 | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `customer-order-permissions.ts`                   | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `dev-stripe.ts`                                   | Optional sandbox listener with account/secret checks | External provider                 | --sync-secret updates private environment only; forwarding may confirm payments |
| `employee-attendance-permissions.ts`              | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `employee-creation-permissions.ts`                | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `employee-orders-fixture.ts`                      | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `employee-orders-fixtures.ts`                     | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `employee-shift-permissions.ts`                   | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `hr-shift-permissions.ts`                         | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `preflight-employee-attendance.sql`               | Duplicate-open attendance preflight                  | Read-only                         | Explicit read-only transaction                                                  |
| `pricing-permissions.ts`                          | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `provision-attendance-permissions.ts`             | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-employee-attendance-permissions.ts`    | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-employee-shift-permissions.ts`         | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-hr-shift-permissions.ts`               | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-local-catalog.ts`                      | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-order-permissions.ts`                  | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-pricing-permissions.ts`                | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-station-permissions.ts`                | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `provision-transfer-permissions.ts`               | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `qa/admin-hr-fixture.ts`                          | Management/pricing deterministic fixtures            | Test helper                       | Writes only supplied client; caller must isolate                                |
| `qa/admin-hr-live.ts`                             | Real browser/API pricing and staff acceptance        | Isolated schema                   | Owned random schema, provider fixture, API4001/Vite5174                         |
| `qa/audit-local.ts`                               | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `qa/foundation.ts`                                | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `qa/orders.ts`                                    | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `qa/payment-lifecycle-live.ts`                    | Opt-in sandbox/browser acceptance                    | External provider + mutations     | Do not run in this checkpoint; normal variant writes application QA orders      |
| `qa/payment-normal-live.ts`                       | Opt-in sandbox/browser acceptance                    | External provider + mutations     | Do not run in this checkpoint; normal variant writes application QA orders      |
| `qa/people.ts`                                    | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `qa/recover-payment.ts`                           | Trusted payment recovery plan/apply                  | Provider read / approved mutation | Default inspect; --apply requires approved digest/attempt/account               |
| `qa/replay.ts`                                    | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `qa/seed-qa.test.ts`                              | Existing seed regression suite                       | Mocked tests                      | No operational writes                                                           |
| `qa/target.ts`                                    | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `qa/verify-local.ts`                              | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `reconcile-employee-creation-permissions.ts`      | Explicit catalog/access/admin provisioning           | Operational mutation              | Never invoke against development for verification                               |
| `seed-qa.ts`                                      | Guarded QA fixture/audit/seed helper                 | QA mutation or helper             | Inspect target guard; not normal-database smoke tooling                         |
| `station-permissions.ts`                          | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |
| `transfer-permissions.ts`                         | Permission/bootstrap helper                          | Imported mutation helper          | Supplied database client; no automatic execution                                |

## Invocation boundaries

The seed `apps/api/prisma/seed.ts` replaces role-permission assignments. Use it
only for new disposable/fresh installations; additive provisioners are separate.
Creating the first administrator is controlled by the existing bootstrap CLI.
Never use normal management endpoints to assign ADMIN or expand HR's employee-only
scope. None of these maintenance scripts runs automatically on API startup.

The pricing scheduler is part of `src/server.ts`, follows the persisted mode and
environment setting, and is separate from this inventory of manual entry points.
Stripe listener setup is documented in [payment lifecycle procedures](order-payment-lifecycle-audit.md).
Private historical evidence follows the [archive policy](../README.md#private-qa-history).

The removed November acceptance scripts are not to be recreated from stale docs.
Current permanent suites cover actual application operations; the final checkpoint
report records their fresh results and remaining acceptance limits.
