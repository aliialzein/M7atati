# FEAT-009 — HR workflows

HR Home `/home`, People `/people`, Attendance `/attendance`, Shifts `/shifts` reuse the existing layout, cookie authentication and role-aware routes. No HR orders/pricing/analytics/system privileges added. Existing create/list/detail/transfer APIs retained; account editing, role changes and status controls remain ADMIN-only. HR creates EMPLOYEE accounts at eligible active stations, with existing password/duplicate-email validation. Global employee search/status/station filters apply on the server before pagination. Reset clears filters and page. The first100 searchable active Employees populate the scheduling selector; search narrows larger directories. Historical inactive-station records can still be filtered by numeric stored station ID.

Transfer requires explicit confirmation and calls only POST `/api/users/:id/transfer`. Opening/dismissing confirmation does not mutate. Existing active destination/source conflicts, open attendance, active claims and future shifts remain authoritative. Same-station replay remains200. Transfer revokes refresh sessions while preserving tokenVersion: access JWTs remain valid but reload the new station on each authenticated request. Do not confuse this established contract with password recovery's immediate token-version revocation. Historic attendance/order/shift stations never move with the Employee.

## Approved scheduling policy

The local `Full FYP Proposal_Template.docx` mentions employee shift systems and tracking begin/end times but does not specify scheduling mutation invariants. The user explicitly approved HR-only future create/update, active Employee at active assigned station, end after start, strict no-overlap per Employee and permitted adjacency. These are newly approved rules, not invented historical requirements. No overtime, working-hour limits, breaks or labor calculations added.

- POST `/api/shifts` with numeric employeeId/stationId and explicit-offset ISO startsAt/endsAt →201 `{shift}`.
- PATCH `/api/shifts/:id` with **both** startsAt/endsAt →200 `{shift}`. Employee/station immutable; only an existing not-yet-started shift can change times. New start must also be future. Repeated identical updates are safe.
- HR role **and** shifts.manage required. ADMIN keeps existing read behavior; MANAGER/EMPLOYEE/CUSTOMER/SECURITY cannot schedule even with a stale grant. Authenticated role is rechecked in the transaction. Existing authentication, CSRF and JSON error envelopes retained.
- Strict overlap: existing.startsAt < new.endsAt and existing.endsAt > new.startsAt. No cancellation flag/history deletion. Employee-row FOR UPDATE uses the same row as transfers and attendance; Serializable isolation with existing bounded retries protects simultaneous assignments/updates and conflicts with transfer/station changes. The native simultaneous-create test verifies one201/one409. This guarantee applies to supported application operations; future importers/direct DB tools must honor the same lock policy. No exclusion constraint is claimed.
- Overnight, future and cross-week schedules are valid. Native TIMESTAMPTZ(3) storage and Beirut calendar conversion preserved; nonexistent DST wall times rejected in the UI, repeated autumn times choose earlier offset. UI clarifies this policy. API accepts explicit offsets for unambiguous instants.
- Historical/started shifts cannot be edited. Cancellation is unavailable, pending a separately approved history-preserving state model/migration. No DELETE route or fixture-manufacturing SQL.

Permission reconciliation: `node node_modules/tsx/dist/cli.mjs apps/api/scripts/provision-hr-shift-permissions.ts`. Adds shifts.manage and its HR link and removes only the obsolete HR users.update link; idempotent; no full seed. Role policy already denied account editing even with the stale grant. Fresh-install HR seed grants omit generic account updates and attendance writes. Existing unrelated persisted grants are untouched; a legacy attendance.manage grant does not expose an attendance mutation route.

## Attendance and schedules

HR attendance remains read-only. Stored employee/station identity, check-in/out, open records, record details, filtered pagination and Reset added. Input/display is Asia/Beirut, independent of browser zone. Existing HR range contract accepts future bounds and half-open overlap; Manager-only historical ceilings are not applied. No HR exports because no authorized export contract exists. Open/overnight behavior is not changed or inferred as clocked-out.

HR shifts use existing global GET `/api/shifts`, optional stationId/employeeId/from/to/page/limit and half-open overlap; previous/current/next Beirut weeks include spanning shifts in every overlapping week. Existing Employee weekly endpoint/pages remain unchanged. Future scheduling remains independent of historical report restrictions and pricing effective dates. BUG-001 untouched.

Live and mocked verification are separately recorded under `outputs/qa-m7atati/execution/hr-stage4/`. TC-059 and TC-183 prerequisites were created through the approved shift API and their exact live cases rerun. Stage3 automation does not imply manual acceptance.

Historical `outputs/` evidence locators refer to the private external archive; see [QA archive guide](qa-evidence-archive.md). Permanent app tests and scripts remain in the repository.
