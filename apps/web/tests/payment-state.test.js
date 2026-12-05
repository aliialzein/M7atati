import test from "node:test";
import assert from "node:assert/strict";
import {
  fulfillmentLabel,
  paymentAttemptLabel,
  paymentView,
} from "../src/lib/order-payment.js";

const unpaid = {
  status: "AWAITING_PAYMENT",
  currency: "USD",
  paymentMethod: "CARD",
  payments: [],
};
test("fulfillment labels do not guess a payment method", () => {
  assert.equal(fulfillmentLabel("AWAITING_PAYMENT"), "Awaiting payment");
  assert.equal(fulfillmentLabel("PENDING"), "Awaiting employee assignment");
  assert.equal(fulfillmentLabel("IN_PROGRESS"), "In progress");
});
test("missing or unknown eligibility cannot authorize checkout", () => {
  for (const eligibility of [
    undefined,
    { state: "unknown", canCheckout: true },
    { state: "pay", canCheckout: false },
  ]) {
    assert.equal(
      paymentView({ ...unpaid, paymentEligibility: eligibility }).canCheckout,
      false,
    );
  }
});
test("backend state determines pay, retry and continue labels", () => {
  for (const [state, action] of [
    ["pay", "Pay with Stripe"],
    ["retry", "Retry payment"],
    ["continue", "Continue payment"],
  ]) {
    const view = paymentView({
      ...unpaid,
      paymentEligibility: {
        state,
        canCheckout: true,
        label: "Awaiting online payment",
      },
    });
    assert.equal(view.action, action);
    assert.equal(view.method, "Online (Stripe)");
    assert.equal(view.status, "Awaiting online payment");
  }
});
test("cash, processing, review and terminal payments never authorize another checkout", () => {
  for (const state of ["cash", "processing", "review", "paid", "unavailable"]) {
    assert.equal(
      paymentView({
        ...unpaid,
        paymentEligibility: { state, canCheckout: true },
      }).canCheckout,
      false,
    );
  }
  assert.equal(
    paymentView({
      ...unpaid,
      paymentMethod: "CASH",
      paymentEligibility: { state: "pay", canCheckout: true },
    }).canCheckout,
    false,
  );
  assert.equal(
    paymentView({
      ...unpaid,
      status: "COMPLETED",
      paymentEligibility: { state: "pay", canCheckout: true },
    }).canCheckout,
    false,
  );
});
test("backend confirmation wins over stale retry eligibility", () => {
  const view = paymentView({
    ...unpaid,
    payments: [
      { status: "PAID", method: "CARD", confirmedAt: "2026-12-04T10:00:00Z" },
    ],
    paymentEligibility: { state: "retry", canCheckout: true },
  });
  assert.equal(view.state, "paid");
  assert.equal(view.status, "Payment confirmed");
  assert.equal(view.action, null);
});
test("payment methods and past attempts remain distinct from current eligibility", () => {
  assert.equal(
    paymentView({ ...unpaid, paymentMethod: "CASH" }).status,
    "Awaiting cash payment",
  );
  assert.equal(
    paymentView({ ...unpaid, paymentMethod: null }).method,
    "Not selected",
  );
  assert.equal(paymentAttemptLabel("FAILED"), "Payment failed");
  assert.equal(paymentAttemptLabel("EXPIRED"), "Expired payment attempt");
  assert.equal(
    paymentView({
      ...unpaid,
      payments: [{ status: "FAILED" }],
      paymentEligibility: {
        state: "continue",
        canCheckout: true,
        label: "Awaiting online payment",
      },
    }).status,
    "Awaiting online payment",
  );
});
