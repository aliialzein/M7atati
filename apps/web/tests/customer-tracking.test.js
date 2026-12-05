import { test } from "node:test";
import assert from "node:assert/strict";
import { features } from "../src/app/access.js";
import {
  activeOrder,
  statusLabel,
  mayCancel,
  eventTime,
} from "../src/features/customer/tracking.js";
import { subscribeCustomerRefresh } from "../src/features/customer/useCustomerRefresh.js";
test("Customer My Orders navigation uses only its owned route permission", () => {
  const user = {
    role: "CUSTOMER",
    permissions: ["orders.read", "orders.create", "users.read"],
  };
  assert.deepEqual(
    features.filter((f) => f.show(user)).map((f) => f.path),
    ["/order-fuel", "/orders"],
  );
  assert.equal(
    features
      .find((f) => f.path === "/orders")
      .show({ role: "CUSTOMER", permissions: [] }),
    false,
  );
});
test("Active polling excludes both terminal branches without implying physical progress", () => {
  for (const state of ["AWAITING_PAYMENT", "PENDING", "IN_PROGRESS"])
    assert.equal(activeOrder(state), true);
  for (const state of ["CANCELLED", "COMPLETED", undefined])
    assert.equal(activeOrder(state), false);
  assert.equal(statusLabel("CANCELLED"), "Cancelled");
  assert.equal(statusLabel("IN_PROGRESS"), "In progress");
  assert.equal(statusLabel("AWAITING_PAYMENT"), "Awaiting payment");
});
test("Cancellation requires explicit server eligibility and current user permission", () => {
  assert.equal(
    mayCancel({ canCancel: true }, { permissions: ["orders.cancel"] }),
    true,
  );
  assert.equal(
    mayCancel({ canCancel: false }, { permissions: ["orders.cancel"] }),
    false,
  );
  assert.equal(
    mayCancel(
      { status: "AWAITING_PAYMENT" },
      { permissions: ["orders.cancel"] },
    ),
    false,
  );
  assert.equal(mayCancel({ canCancel: true }, { permissions: [] }), false);
});
test("Completion/cancellation times come from recorded events, never updatedAt", () => {
  const events = [
    { toStatus: "CANCELLED", createdAt: "original" },
    { toStatus: "CANCELLED", createdAt: "latest" },
  ];
  assert.equal(eventTime(events, "CANCELLED"), "latest");
  assert.equal(eventTime(events, "COMPLETED"), undefined);
  assert.equal(eventTime([], "COMPLETED"), undefined);
});
function environment(t) {
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  document.visibilityState = "visible";
  let tick,
    cleared = 0;
  t.mock.method(globalThis, "setInterval", (f, ms) => {
    assert.equal(ms, 30000);
    tick = f;
    return 1;
  });
  t.mock.method(globalThis, "clearInterval", () => cleared++);
  let calls = 0;
  const latest = { current: { loading: false, reload: () => calls++ } },
    requested = { current: false };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  return {
    latest,
    requested,
    tick: () => tick?.(),
    calls: () => calls,
    cleared: () => cleared,
  };
}
test("Polling/focus cannot overlap a pending refresh and use the newest resource", (t) => {
  const e = environment(t),
    stop = subscribeCustomerRefresh(e.latest, e.requested, true);
  e.tick();
  window.dispatchEvent(new Event("focus"));
  assert.equal(e.calls(), 1);
  e.requested.current = false;
  e.latest.current.loading = true;
  e.tick();
  assert.equal(e.calls(), 1);
  e.latest.current.loading = false;
  e.tick();
  assert.equal(e.calls(), 2);
  stop();
});
test("Hidden pages issue no refresh; returning visible refreshes once", (t) => {
  const e = environment(t),
    stop = subscribeCustomerRefresh(e.latest, e.requested, true);
  document.visibilityState = "hidden";
  e.tick();
  window.dispatchEvent(new Event("focus"));
  assert.equal(e.calls(), 0);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(e.calls(), 1);
  stop();
});
test("Subscription cleanup removes polling and focus/visibility listeners", (t) => {
  const e = environment(t),
    stop = subscribeCustomerRefresh(e.latest, e.requested, true);
  stop();
  window.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(e.calls(), 0);
  assert.equal(e.cleared(), 1);
});
