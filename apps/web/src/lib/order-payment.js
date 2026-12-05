// Fulfillment and payment are separate concerns. Action eligibility comes from
// the backend; missing/unknown eligibility never enables another checkout.
export const fulfillmentLabel = (status) =>
  ({
    AWAITING_PAYMENT: "Awaiting payment",
    PENDING: "Awaiting employee assignment",
    IN_PROGRESS: "In progress",
    COMPLETED: "Completed",
    CANCELLED: "Cancelled",
  })[status] || "Unavailable";

export const paymentAttemptLabel = (status) =>
  ({
    PENDING: "Payment pending",
    PAID: "Payment confirmed",
    CONFIRMED: "Payment confirmed",
    FAILED: "Payment failed",
    EXPIRED: "Expired payment attempt",
  })[status] || "Payment status unavailable";

const actionable = {
  pay: "Pay with Stripe",
  retry: "Retry payment",
  continue: "Continue payment",
};
const paymentLabels = {
  pay: "Awaiting online payment",
  retry: "Awaiting online payment",
  continue: "Awaiting online payment",
  processing: "Payment processing",
  review: "Payment under review",
  paid: "Payment confirmed",
  cash: "Awaiting cash payment",
  unavailable: "Payment unavailable",
};

export function paymentView(order) {
  const eligibility = order.paymentEligibility;
  const confirmed = (order.payments || []).find(
    (payment) =>
      ["PAID", "CONFIRMED"].includes(payment.status) && payment.confirmedAt,
  );
  const method =
    order.paymentMethod ||
    confirmed?.method ||
    order.payments?.find((payment) => payment.method)?.method;
  const knownState =
    eligibility && Object.hasOwn(paymentLabels, eligibility.state);
  const paid =
    !!confirmed ||
    ["PAID", "CONFIRMED"].includes(order.paymentStatus) ||
    eligibility?.state === "paid";
  const state = paid
    ? "paid"
    : knownState
      ? eligibility.state
      : method === "CASH"
        ? "cash"
        : "unavailable";
  const status = paid
    ? paymentLabels.paid
    : knownState
      ? eligibility.label || paymentLabels[state]
      : order.paymentStatus
        ? paymentAttemptLabel(order.paymentStatus)
        : method === "CASH"
          ? paymentLabels.cash
          : "Awaiting payment";
  const canCheckout =
    !!actionable[state] &&
    eligibility?.canCheckout === true &&
    order.status === "AWAITING_PAYMENT" &&
    order.currency === "USD" &&
    method !== "CASH" &&
    !paid;
  return {
    state,
    status,
    method:
      method === "CASH" || state === "cash"
        ? "Cash"
        : method === "CARD" ||
            actionable[state] ||
            ["processing", "review"].includes(state)
          ? "Online (Stripe)"
          : "Not selected",
    canCheckout,
    action: canCheckout ? actionable[state] : null,
    reason: eligibility?.reason || "",
  };
}
