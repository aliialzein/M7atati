import { test } from "node:test";
import assert from "node:assert/strict";
import { features } from "../src/app/access.js";
import {
  currentWeek,
  moveDate,
  employeeTime,
  canComplete,
  checkInRequest,
  actionMessage,
} from "../src/features/employee/employee.js";

test("Employee navigation permits only its three workflows even with broad stale grants", () => {
  const permissions = [
    "orders.read",
    "orders.update",
    "attendance.read",
    "shifts.read",
    "users.read",
    "users.create",
    "users.update",
    "reports.read",
    "stations.read",
    "pricing.read",
  ];
  assert.deepEqual(
    features
      .filter((f) => f.show({ role: "EMPLOYEE", permissions }))
      .map((f) => f.path),
    ["/orders", "/attendance", "/shifts"],
  );
  assert.deepEqual(
    features
      .filter((f) => f.show({ role: "CUSTOMER", permissions }))
      .map((f) => f.path),
    ["/orders"],
  );
  assert.deepEqual(
    features.filter((f) => f.show({ role: "EMPLOYEE", permissions: [] })),
    [],
  );
});
test("Beirut Monday navigation crosses year and DST boundaries as calendar dates", () => {
  assert.equal(currentWeek(new Date("2026-11-29T22:30:00Z")), "2026-11-30");
  assert.equal(currentWeek(new Date("2026-11-29T21:30:00Z")), "2026-11-23");
  assert.equal(currentWeek(new Date("2026-01-01T00:00:00Z")), "2025-12-29");
  assert.equal(moveDate("2026-03-23", 7), "2026-03-30");
  assert.equal(moveDate("2026-10-19", 7), "2026-10-26");
  assert.equal(moveDate("2026-11-23", -7), "2026-11-16");
});
test("Overnight shift display retains both calendar dates with explicit Beirut zone", () => {
  assert.match(
    employeeTime("2026-11-26T21:00:00Z"),
    /26 Nov 2026.*23:00.*Asia\/Beirut/,
  );
  assert.match(
    employeeTime("2026-11-27T05:00:00Z"),
    /27 Nov 2026.*07:00.*Asia\/Beirut/,
  );
  assert.match(employeeTime("2026-07-01T00:00:00Z"), /03:00/);
  assert.equal(employeeTime(null), "Unavailable");
});
test("Uncertain check-in retains request UUID across logical retries and navigation", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const first = checkInRequest(storage, 11),
    id = first.id();
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(first.id(), id);
  assert.equal(checkInRequest(storage, 11).id(), id);
  assert.notEqual(checkInRequest(storage, 12).id(), id);
  first.clear();
  assert.notEqual(first.id(), id);
});
test("Only assigned in-progress work is offered for completion, including Manager assignment", () => {
  const user = { id: 11, permissions: ["orders.update"] };
  assert.equal(
    canComplete({ status: "IN_PROGRESS", assignedEmployeeId: 11 }, user),
    true,
  );
  assert.equal(
    canComplete({ status: "IN_PROGRESS", assignedEmployeeId: 12 }, user),
    false,
  );
  assert.equal(
    canComplete({ status: "COMPLETED", assignedEmployeeId: 11 }, user),
    false,
  );
  assert.equal(
    canComplete({ status: "PENDING", assignedEmployeeId: null }, user),
    false,
  );
  assert.equal(
    canComplete(
      { status: "IN_PROGRESS", assignedEmployeeId: 11 },
      { id: 11, permissions: [] },
    ),
    false,
  );
});
test("Allocation conflict feedback distinguishes the stale record from network failure", () => {
  assert.match(
    actionMessage({ status: 409, message: "Already allocated" }),
    /latest data.*Already allocated/,
  );
  assert.equal(
    actionMessage({ status: 0, message: "Network unavailable" }),
    "Network unavailable",
  );
});
