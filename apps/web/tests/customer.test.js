import { test } from "node:test";
import assert from "node:assert/strict";
import { registrationError } from "../src/features/auth/registration.js";
import { features } from "../src/app/access.js";
import {
  quantityError,
  quoteExpired,
  creationAttempt,
  pendingAttempt,
  clearAttempt,
  orderDetailsError,
  orderCreationDetails,
} from "../src/features/customer/checkout.js";
const registration = {
  name: "QA Customer",
  email: "qa@example.com",
  password: "StrongTesting123!",
  confirmPassword: "StrongTesting123!",
};
const order = {
  stationId: "1",
  fuelTypeId: "2",
  currency: "USD",
  inputMode: "LITERS",
  value: "1.234",
};
test("Registration validates required fields and confirmation without adding role or station requirements", () => {
  assert.equal(registrationError(registration), "");
  for (const [key, value] of [
    ["name", " "],
    ["email", "invalid"],
    ["password", "short"],
    ["confirmPassword", "different"],
  ])
    assert.notEqual(registrationError({ ...registration, [key]: value }), "");
  assert.match(
    registrationError({ ...registration, confirmPassword: "different" }),
    /do not match/,
  );
});
test("Registration respects UTF8 byte limit and existing password complexity", () => {
  for (const password of [
    "lowercaseonly123!",
    "UPPERCASEONLY123!",
    "MissingNumber!!",
    "MissingSymbol123",
    "Aa1!" + "é".repeat(35),
  ])
    assert.notEqual(
      registrationError({
        ...registration,
        password,
        confirmPassword: password,
      }),
      "",
    );
});
test("Only Customer receives Order Fuel even with stale staff grants", () => {
  for (const role of [
    "CUSTOMER",
    "ADMIN",
    "HR",
    "MANAGER",
    "EMPLOYEE",
    "SECURITY",
  ]) {
    const u = {
      role,
      permissions: ["orders.create", "users.create", "stations.read"],
    };
    assert.equal(
      features.find((f) => f.path === "/order-fuel").show(u),
      role === "CUSTOMER",
    );
  }
});
test("Quote inputs enforce decimal precision and exact supported storage limits", () => {
  assert.equal(quantityError(order), "");
  assert.equal(quantityError({ ...order, value: "1.23000" }), "");
  for (const value of ["0", "-1", "1e2", "1.0001", "1000000000", ""])
    assert.notEqual(quantityError({ ...order, value }), "");
  assert.equal(
    quantityError({ ...order, inputMode: "AMOUNT", value: "21474836.47" }),
    "",
  );
  assert.notEqual(
    quantityError({ ...order, inputMode: "AMOUNT", value: "21474836.48" }),
    "",
  );
});
test("Amount-based USD/LBP validation does not invent conversion or authoritative totals", () => {
  assert.notEqual(
    quantityError({
      ...order,
      currency: "LBP",
      inputMode: "AMOUNT",
      value: "1.5",
    }),
    "",
  );
  assert.equal(
    quantityError({
      ...order,
      currency: "LBP",
      inputMode: "AMOUNT",
      value: "250000",
    }),
    "",
  );
  assert.notEqual(quantityError({ ...order, currency: "EUR" }), "");
  assert.notEqual(quantityError({ ...order, stationId: "" }), "");
});
test("Quotation expiry respects the exact boundary and missing quote", () => {
  const q = { expiresAt: "2026-11-28T10:00:00Z" };
  assert.equal(quoteExpired(q, Date.parse(q.expiresAt) - 1), false);
  assert.equal(quoteExpired(q, Date.parse(q.expiresAt)), true);
  assert.equal(quoteExpired(null), true);
});
test("Order retry preserves quote payload/key; a reviewed new quote gets a new key", () => {
  const q = { id: "4a43736f-2918-41a4-bd56-459c1d9041a0" };
  const a = creationAttempt(123, q);
  assert.equal(creationAttempt(123, q), a);
  assert.deepEqual(pendingAttempt(123).payload, a.payload);
  const b = creationAttempt(123, {
    id: "da02e641-2954-4a72-9ad7-154e46f807c4",
  });
  assert.notEqual(b.payload.idempotencyKey, a.payload.idempotencyKey);
  assert.deepEqual(Object.keys(b.payload).sort(), [
    "idempotencyKey",
    "quoteId",
  ]);
  clearAttempt(123);
  assert.equal(pendingAttempt(123), undefined);
});

test("A Stripe redirect is not payment proof; only a backend-confirmed payment is successful", async () => {
  const { paymentConfirmed } =
    await import("../src/features/customer/checkout.js");
  assert.equal(
    paymentConfirmed({ status: "AWAITING_PAYMENT", checkout: "return" }),
    false,
  );
  for (const status of ["PENDING", "FAILED", "EXPIRED"])
    assert.equal(
      paymentConfirmed({ payments: [{ status, confirmedAt: null }] }),
      false,
    );
  assert.equal(
    paymentConfirmed({
      payments: [{ status: "PAID", confirmedAt: "2026-11-29T12:00:00Z" }],
    }),
    true,
  );
});
test("Delivery retry preserves the original address, phone, instructions and idempotency key", () => {
  const quote = { id: "11111111-1111-4111-8111-111111111111" };
  const details = {
    deliveryAddress: "10 Example Street",
    customerPhone: "+9611234567",
    deliveryInstructions: "Call",
  };
  const attempt = creationAttempt(999, quote, details);
  assert.equal(attempt.payload.deliveryAddress, details.deliveryAddress);
  assert.deepEqual(pendingAttempt(999).payload, attempt.payload);
  clearAttempt(999);
});

test("Confirmation rejects short or whitespace-padded delivery addresses before creating an attempt", () => {
  const input = { fulfillmentType: "OUT_OF_STATION", deliveryAddress: "test" };
  for (const deliveryAddress of ["", "test", " test ", "     "])
    assert.equal(
      orderDetailsError({ ...input, deliveryAddress }),
      "Delivery address must contain at least 5 characters.",
    );
  assert.equal(orderDetailsError({ ...input, deliveryAddress: "12345" }), "");
  assert.equal(
    orderDetailsError({ ...input, deliveryAddress: "x".repeat(501) }),
    "Delivery address must contain at most 500 characters.",
  );
  assert.equal(
    orderDetailsError({ fulfillmentType: "IN_STATION", deliveryAddress: "" }),
    "",
  );
});

test("Confirmation sends only the fields for the selected fulfillment type", () => {
  const input = {
    fulfillmentType: "IN_STATION",
    pumpId: "7",
    deliveryAddress: "12 Test Road",
    customerPhone: "12345678",
    deliveryInstructions: "test",
    notes: "test",
    totalMinor: 1,
  };
  assert.deepEqual(orderCreationDetails(input), { pumpId: 7, notes: "test" });
  assert.deepEqual(
    orderCreationDetails({ ...input, fulfillmentType: "OUT_OF_STATION" }),
    {
      deliveryAddress: "12 Test Road",
      customerPhone: "12345678",
      deliveryInstructions: "test",
      notes: "test",
    },
  );
});
