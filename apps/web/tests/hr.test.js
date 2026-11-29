import test from "node:test";
import assert from "node:assert/strict";
import {
  features,
  canManageEmployee,
  canCreateEmployee,
} from "../src/app/access.js";
import { workRangeError } from "../src/features/workforce/hr.js";
import { reportInstant } from "../src/lib/attendance-report.js";
test("HR routes require read grants and exclude operational dashboards", () => {
  const u = {
    role: "HR",
    permissions: [
      "shifts.read",
      "attendance.read",
      "users.read",
      "users.create",
    ],
  };
  assert.deepEqual(
    features
      .filter((f) => f.show(u))
      .map((f) => f.path)
      .sort(),
    ["/attendance", "/people", "/shifts"],
  );
  assert.equal(canCreateEmployee(u), true);
  assert.equal(
    canManageEmployee({
      ...u,
      permissions: [...u.permissions, "users.update"],
    }),
    false,
  );
});
test("HR reports retain future ranges but reject reversed or nonexistent Beirut times", () => {
  assert.equal(workRangeError("2030-01-01T23:00", "2030-01-02T07:00"), "");
  assert.match(workRangeError("2030-01-02T07:00", "2030-01-01T23:00"), /after/);
  assert.match(workRangeError("2027-03-28T00:30", "2027-03-28T04:00"), /valid/);
  assert.equal(reportInstant("2027-01-04T00:00"), "2027-01-03T22:00:00.000Z");
});
test("HR range conversion preserves overnight and DST week instants", () => {
  assert.equal(
    Date.parse(reportInstant("2027-03-29T00:00")) -
      Date.parse(reportInstant("2027-03-22T00:00")),
    167 * 3600000,
  );
  assert.equal(
    Date.parse(reportInstant("2030-01-02T07:00")) -
      Date.parse(reportInstant("2030-01-01T23:00")),
    8 * 3600000,
  );
});
