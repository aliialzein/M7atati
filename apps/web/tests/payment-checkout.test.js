import test from "node:test";
import assert from "node:assert/strict";
import { checkoutResult } from "../src/features/customer/checkout.js";

test("checkout returns only a validated hosted URL or explicit backend processing state", () => {
  assert.equal(
    checkoutResult({
      url: "https://checkout.stripe.com/c/pay/cs_test_example",
      paid: false,
    }),
    "https://checkout.stripe.com/c/pay/cs_test_example",
  );
  assert.equal(checkoutResult({ url: null, processing: true }), null);
  assert.deepEqual(
    checkoutResult({
      url: null,
      review: true,
      reason: "Provider state remains uncertain",
    }),
    { review: true, reason: "Provider state remains uncertain" },
  );
});
test("conflicting checkout states do not masquerade as processing", () => {
  assert.throws(
    () => checkoutResult({ review: true, processing: true, url: null }),
    /payment response is invalid/,
  );
  assert.throws(
    () =>
      checkoutResult({
        review: true,
        url: "https://checkout.stripe.com/c/pay/test",
      }),
    /payment response is invalid/,
  );
});
for (const [label, result] of [
  ["missing response", undefined],
  ["empty response", {}],
  ["null URL without processing", { url: null }],
  ["unapproved success flag", { paid: true }],
  ["malformed URL", { url: "bad-url" }],
  ["http", { url: "http://checkout.stripe.com/c/pay/test" }],
  [
    "lookalike host",
    { url: "https://checkout.stripe.com.evil.example/c/pay/test" },
  ],
  ["credentials", { url: "https://secret@checkout.stripe.com/c/pay/test" }],
  ["custom port", { url: "https://checkout.stripe.com:444/c/pay/test" }],
])
  test(`checkout rejects ${label} without claiming payment is processing`, () => {
    assert.throws(
      () => checkoutResult(result),
      /Your order is saved; retry payment on this order/,
    );
  });
