import test from "node:test";
import assert from "node:assert/strict";
import {
  breadcrumbsFor,
  navigationLabel,
  navigationScope,
} from "../src/app/navigation.js";
const admin = {
  role: "ADMIN",
  permissions: [
    "stations.read",
    "orders.read",
    "reports.read",
    "attendance.read",
    "users.read",
  ],
};
test("breadcrumbs follow allowed logical routes including direct navigation", () => {
  assert.deepEqual(
    breadcrumbsFor("/orders/101", "?branch=1&status=PENDING", admin),
    [
      { label: "Dashboard", to: "/home" },
      { label: "Orders", to: "/orders?branch=1&status=PENDING" },
      { label: "Order details" },
    ],
  );
  assert.deepEqual(
    breadcrumbsFor("/stations", "?branch=999", admin, {
      station: "Beirut Central",
    }).map((c) => c.label),
    ["Dashboard", "Stations", "Beirut Central"],
  );
  assert.equal(
    breadcrumbsFor("/people", "?person=123", admin).at(-1).label,
    "Account details",
  );
  assert.equal(
    breadcrumbsFor("/people", "?person=123", admin, {
      person: "Training Employee",
    }).at(-1).label,
    "Training Employee",
  );
  for (const path of [
    "/",
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/home",
  ])
    assert.deepEqual(breadcrumbsFor(path, "", admin), []);
  assert.equal(
    breadcrumbsFor("/unknown", "", admin).at(-1).label,
    "Page not found",
  );
});
test("breadcrumbs never link to a forbidden parent and role labels match navigation", () => {
  for (const role of [
    "HR",
    "EMPLOYEE",
    "SECURITY",
    "CUSTOMER",
    "MANAGER",
    "ADMIN",
  ]) {
    assert.deepEqual(
      breadcrumbsFor("/orders/101", "", { role, permissions: [] }),
      [{ label: "Dashboard", to: "/home" }, { label: "Access unavailable" }],
    );
    assert.equal(
      breadcrumbsFor("/profile", "", { role, permissions: [] }).at(-1).label,
      "My profile",
    );
  }
  assert.equal(navigationLabel("/orders", { role: "CUSTOMER" }), "My orders");
  assert.equal(
    navigationLabel("/attendance", { role: "EMPLOYEE" }),
    "My attendance",
  );
});

test("filter URL updates preserve the focus scope while entity navigation changes it", () => {
  assert.equal(
    navigationScope("/orders", "?branch=1&from=2026-11-20"),
    navigationScope("/orders", "?branch=1&from=2026-11-21"),
  );
  assert.notEqual(
    navigationScope("/orders", "?branch=1"),
    navigationScope("/orders", "?branch=2"),
  );
  assert.notEqual(
    navigationScope("/people", ""),
    navigationScope("/people", "?person=3"),
  );
});
