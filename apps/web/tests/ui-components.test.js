import "./support/jsx-loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
const { Button, Field, Badge, Resource, Table, Pagination } =
  await import("../src/components/ui.jsx");
const { BreadcrumbTrail } = await import("../src/components/Breadcrumbs.jsx");
const { default: ConfirmAction } =
  await import("../src/components/ConfirmAction.jsx");
const { AccountForm } =
  await import("../src/features/people/UserManagement.jsx");
const h = React.createElement;
const { default: PaymentCheckout } =
  await import("../src/features/customer/PaymentCheckout.jsx");
const html = (node) =>
  renderToStaticMarkup(h(StaticRouter, { location: "/" }, node));

test("payment action stays disabled while authoritative order reads are loading", () => {
  const result = html(
    h(PaymentCheckout, {
      order: {
        id: 1,
        status: "AWAITING_PAYMENT",
        currency: "USD",
        payments: [],
        paymentEligibility: {
          state: "pay",
          label: "Awaiting online payment",
          canCheckout: true,
        },
      },
      refresh: () => {},
      loading: true,
      canPay: true,
    }),
  );
  assert.match(result, /disabled=""/);
  assert.doesNotMatch(result, /Payment confirmed./);
});
test("read-only order viewers never receive a payment action", () => {
  const result = html(
    h(PaymentCheckout, {
      order: {
        id: 1,
        status: "AWAITING_PAYMENT",
        currency: "USD",
        payments: [],
        paymentEligibility: {
          state: "pay",
          label: "Awaiting online payment",
          canCheckout: true,
        },
      },
      refresh: () => {},
    }),
  );
  assert.doesNotMatch(result, /Pay with Stripe|Retry payment|Continue payment/);
});
test("a return URL never overrides authoritative payment state or proves payment", () => {
  const result = renderToStaticMarkup(
    h(
      StaticRouter,
      { location: "/orders/1?checkout=return" },
      h(PaymentCheckout, {
        order: {
          id: 1,
          status: "AWAITING_PAYMENT",
          currency: "USD",
          payments: [],
        },
        refresh: () => {},
      }),
    ),
  );
  assert.match(result, /Payment is confirmed only from backend records/);
  assert.doesNotMatch(result, /Payment confirmed./);
});

for (const [state, action] of [
  ["pay", "Pay with Stripe"],
  ["retry", "Retry payment"],
  ["continue", "Continue payment"],
])
  test(`payment ${state} exposes only the backend-authorized action`, () => {
    const result = html(
      h(PaymentCheckout, {
        order: {
          id: 1,
          status: "AWAITING_PAYMENT",
          currency: "USD",
          paymentMethod: "CARD",
          paymentEligibility: {
            state,
            label: "Awaiting online payment",
            canCheckout: true,
          },
        },
        refresh: () => {},
        canPay: true,
      }),
    );
    assert.match(result, new RegExp(action));
    assert.doesNotMatch(result, /Awaiting cash payment/);
  });

for (const returnQuery of [
  "checkout=return",
  "checkout=return&session_id=cs_forged&paid=true",
])
  test(`returning checkout verifies backend state before another action: ${returnQuery}`, () => {
    const result = renderToStaticMarkup(
      h(
        StaticRouter,
        { location: `/orders/1?${returnQuery}` },
        h(PaymentCheckout, {
          order: {
            id: 1,
            status: "AWAITING_PAYMENT",
            currency: "USD",
            paymentMethod: "CARD",
            paymentEligibility: {
              state: "continue",
              label: "Awaiting online payment",
              canCheckout: true,
            },
          },
          refresh: () => {},
          canPay: true,
        }),
      ),
    );
    assert.match(result, /Verifying your payment/);
    assert.match(result, /Verify payment status/);
    assert.doesNotMatch(result, /Continue payment|Payment confirmed./);
  });

for (const state of ["review", "processing", "paid", "cash", "unavailable"])
  test(`payment ${state} cannot open another checkout`, () => {
    const result = html(
      h(PaymentCheckout, {
        order: {
          id: 1,
          status: "AWAITING_PAYMENT",
          currency: "USD",
          paymentEligibility: { state, canCheckout: false },
        },
        refresh: () => {},
        canPay: true,
      }),
    );
    assert.doesNotMatch(
      result,
      /Pay with Stripe|Retry payment|Continue payment/,
    );
    if (state === "review")
      assert.match(result, /Payment under review.*must be reconciled/);
    if (state === "processing")
      assert.match(
        result,
        /Payment processing: waiting for the signed payment confirmation/,
      );
  });
test("breadcrumbs expose linked parents and one non-clickable current page", () => {
  const result = html(
    h(BreadcrumbTrail, {
      items: [
        { label: "Dashboard", to: "/home" },
        { label: "Orders", to: "/orders?branch=1" },
        { label: "Order details" },
      ],
    }),
  );
  assert.match(result, /<nav aria-label="Breadcrumb"/);
  assert.match(result, /<ol>/);
  assert.match(result, /href="\/home"/);
  assert.match(result, /<span aria-current="page">Order details<\/span>/);
});
test("pending and disabled actions expose their actual interaction state", () => {
  const result = html(
    h(
      "div",
      null,
      h(Button, { to: "/orders", disabled: true }, "Orders"),
      h(Button, { pending: true }, "Save"),
    ),
  );
  assert.match(result, /aria-disabled="true"/);
  assert.match(result, /tabindex="-1"/);
  assert.match(result, /disabled="" aria-busy="true"/);
});
test("status, table headers, numeric alignment, empty state and pagination are semantic", () => {
  const result = html(
    h(
      "div",
      null,
      h(Badge, null, "In progress"),
      h(Table, {
        columns: ["Name", "Quantity"],
        rows: [{ id: 1, cells: ["Fuel", "20 L"] }],
      }),
      h(Pagination, { data: { totalPages: 2 }, page: 1, setPage: () => {} }),
    ),
  );
  assert.match(result, /badge amber/);
  assert.match(result, /<th scope="col"/);
  assert.match(result, /<td class="numeric">20 L/);
  assert.match(result, /<caption/);
  assert.match(result, /aria-label="Pagination"/);
  assert.match(
    html(h(Table, { columns: ["Name"], rows: [] })),
    /role="status"/,
  );
});
test("Field links its label, helper and error to the required control", () => {
  const result = html(
    h(
      Field,
      {
        label: "Work email",
        help: "Use a work address.",
        error: "Enter a valid email.",
      },
      h("input", { id: "email", type: "email", required: true }),
    ),
  );
  assert.match(result, /for="email"/);
  assert.match(result, /aria-describedby="email-help email-error"/);
  assert.match(result, /aria-invalid="true"/);
  assert.match(result, /id="email-error" role="alert"/);
});
test("Resource distinguishes initial loading, stale refresh and retryable failure", () => {
  assert.match(
    html(h(Resource, { result: { loading: true }, children: () => null })),
    /role="status"/,
  );
  const result = html(
    h(Resource, {
      result: {
        data: { id: 1 },
        loading: true,
        error: new Error("Offline"),
        reload: () => {},
      },
      children: () => h("input", { defaultValue: "draft" }),
    }),
  );
  assert.match(result, /aria-busy="true"/);
  assert.match(result, /value="draft"/);
  assert.match(result, /last loaded information/);
  assert.match(result, /Try again/);
});
test("native confirmations declare accessible names and safe cancel controls", () => {
  const result = html(
    h(
      ConfirmAction,
      {
        title: "Deactivate training station?",
        description: "History remains available.",
        action: {},
        onConfirm: async () => false,
        danger: true,
      },
      "Deactivate station",
    ),
  );
  assert.match(result, /<dialog/);
  assert.match(result, /aria-labelledby=/);
  assert.match(result, /aria-describedby=/);
  assert.match(result, /Keep current settings/);
  assert.doesNotMatch(result, /<dialog[^>]* open/);
});

test("new staff creation defaults to Employee and requires a named station choice", () => {
  const result = html(
    h(AccountForm, {
      actor: { role: "ADMIN", permissions: ["users.create"] },
      stations: [{ id: 1, name: "Training station" }],
      refresh: () => {},
    }),
  );
  assert.match(result, /<option value="EMPLOYEE" selected="">Employee/);
  assert.match(result, /id="create-staff-account"/);
  assert.match(result, /<select[^>]*required=""/);
});

for (const role of ["ADMIN", "HR"])
  test(`${role} assignable roles exclude privileged choices`, () => {
    const result = html(
      h(AccountForm, {
        actor: { role, permissions: ["users.create"] },
        stations: [],
        refresh: () => {},
      }),
    );
    assert.doesNotMatch(result, /<option value="ADMIN"/);
    if (role === "HR") {
      assert.doesNotMatch(result, /<option value="MANAGER"/);
      assert.match(result, /Employee \(read only\)/);
    }
  });
test("existing administrator self profile displays the actual role read only", () => {
  const result = html(
    h(AccountForm, {
      actor: { id: 1, role: "ADMIN", permissions: ["users.update"] },
      person: { id: 1, name: "Admin", role: "ADMIN", stationId: null },
      stations: [],
      refresh: () => {},
    }),
  );
  assert.match(result, /Admin \(read only\)/);
  assert.doesNotMatch(result, /<option value="ADMIN"/);
});
const { default: PricingPolicy } =
  await import("../src/features/pricing/PricingPolicy.jsx");
test("pricing configuration exposes explicit policy and no unsupported USD automatic option", () => {
  const result = html(
    h(PricingPolicy, {
      fuel: { id: 1, name: "Petrol", references: [] },
      entry: { currency: "USD", policy: { mode: "MANUAL", version: 0 } },
      onSaved: () => {},
    }),
  );
  assert.match(result, /value="AUTOMATIC" disabled=""/);
  assert.match(result, /no exchange rate is configured/);
  assert.match(result, /next successful synchronization/);
});
