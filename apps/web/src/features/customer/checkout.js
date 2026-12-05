export const currencies = ["USD", "LBP"];
export function quantityError({
  stationId,
  fuelTypeId,
  currency,
  inputMode,
  value,
}) {
  if (!stationId || !fuelTypeId) return "Select a station and fuel type.";
  if (
    !currencies.includes(currency) ||
    !["LITERS", "AMOUNT"].includes(inputMode)
  )
    return "Select a supported currency and quantity mode.";
  if (!value || value.length > 32 || !/^(0|[1-9]\d*)(\.\d+)?$/.test(value))
    return "Enter a positive decimal value without signs or scientific notation.";
  const [whole, fraction = ""] = value.split(".");
  const digits = fraction.replace(/0+$/, "");
  const precision = inputMode === "LITERS" ? 3 : currency === "USD" ? 2 : 0;
  if (digits.length > precision)
    return `Use at most ${precision} decimal places for this quantity or currency.`;
  const scaled =
    BigInt(whole) * 10n ** BigInt(precision) +
    BigInt(digits.padEnd(precision, "0") || "0");
  if (
    scaled <= 0n ||
    scaled > (inputMode === "LITERS" ? 999999999999n : 2147483647n)
  )
    return "The value is outside the supported positive storage range.";
  return "";
}
export const quoteExpired = (quote, now = Date.now()) =>
  !quote || Date.parse(quote.expiresAt) <= now;

export function orderDetailsError(input) {
  if (input.fulfillmentType !== "OUT_OF_STATION") return "";
  const length = input.deliveryAddress.trim().length;
  if (length < 5) return "Delivery address must contain at least 5 characters.";
  if (length > 500)
    return "Delivery address must contain at most 500 characters.";
  return "";
}

// Used by confirmation and the frontend-to-backend contract regressions.
export function orderCreationDetails(input) {
  return {
    ...(input.fulfillmentType === "IN_STATION"
      ? { pumpId: Number(input.pumpId) }
      : {
          deliveryAddress: input.deliveryAddress,
          customerPhone: input.customerPhone,
          deliveryInstructions: input.deliveryInstructions,
        }),
    notes: input.notes,
  };
}
// In-memory, scoped to the authenticated Customer; contains no authentication
// secrets. Keep the same payload/key after response loss, including navigation.
const pending = new Map();
export function creationAttempt(customerId, quote, details = {}) {
  const existing = pending.get(customerId);
  if (existing && existing.quote.id === quote.id) return existing;
  const attempt = {
    quote,
    payload: {
      ...details,
      quoteId: quote.id,
      idempotencyKey: crypto.randomUUID(),
    },
  };
  pending.set(customerId, attempt);
  try {
    sessionStorage.setItem(
      `customer-creation:${customerId}`,
      JSON.stringify(attempt.payload),
    );
  } catch {
    /* In-memory retry still works if storage is unavailable. */
  }
  return attempt;
}
export function pendingAttempt(customerId) {
  if (pending.has(customerId)) return pending.get(customerId);
  try {
    const payload = JSON.parse(
      sessionStorage.getItem(`customer-creation:${customerId}`),
    );
    if (
      payload &&
      /^[0-9a-f-]{36}$/i.test(payload.quoteId) &&
      /^[0-9a-f-]{36}$/i.test(payload.idempotencyKey)
    ) {
      const attempt = {
        payload,
        quote: { id: payload.quoteId },
        recovered: true,
      };
      pending.set(customerId, attempt);
      return attempt;
    }
  } catch {
    /* No stored identifiers. */
  }
}
export function clearAttempt(customerId) {
  pending.delete(customerId);
  try {
    sessionStorage.removeItem(`customer-creation:${customerId}`);
  } catch {
    /* No auth state is stored here. */
  }
}

export function paymentConfirmed(order) {
  return (order.payments || []).some(
    (p) => ["PAID", "CONFIRMED"].includes(p.status) && p.confirmedAt,
  );
}

export function checkoutResult(result) {
  if (
    result?.review === true &&
    result.url === null &&
    result.processing !== true
  )
    return {
      review: true,
      reason: typeof result.reason === "string" ? result.reason : "",
    };
  if (
    result?.processing === true &&
    result.url === null &&
    result.review !== true
  )
    return null;
  if (result?.review || result?.processing)
    throw new Error(
      "The payment response is invalid. Your order is saved; refresh its payment status.",
    );
  if (typeof result?.url !== "string")
    throw new Error(
      "The payment link was not returned. Your order is saved; retry payment on this order.",
    );
  let url;
  try {
    url = new URL(result.url);
  } catch {
    throw new Error(
      "The payment link is invalid. Your order is saved; retry payment on this order.",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "checkout.stripe.com" ||
    url.port ||
    url.username ||
    url.password
  )
    throw new Error(
      "The payment link is invalid. Your order is saved; retry payment on this order.",
    );
  return url.href;
}
