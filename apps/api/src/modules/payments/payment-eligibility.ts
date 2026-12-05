import type { Prisma } from '../../generated/prisma/client.js';

export const eligibilityPaymentSelect = {
  status: true,
  method: true,
  confirmedAt: true,
  createdAt: true,
  checkoutSessionId: true,
  checkoutUrl: true,
  checkoutExpiresAt: true,
  checkoutRequest: true,
} satisfies Prisma.PaymentSelect;

type EligibilityPayment = {
  status: string;
  method: string;
  confirmedAt: Date | null;
  createdAt?: Date;
  checkoutSessionId?: string | null;
  checkoutUrl?: string | null;
  checkoutExpiresAt?: Date | null;
  checkoutRequest?: Prisma.JsonValue | null;
};
export function paymentEligibility(
  order: {
    status: string;
    paymentMethod?: string | null;
    fulfillmentType?: string | null;
    pump?: { id: number } | null;
    pumpId?: number | null;
    payments?: EligibilityPayment[];
  },
  now = Date.now(),
) {
  const result = (
    state: string,
    label: string,
    canCheckout = false,
    reason?: string,
  ) => ({ state, label, canCheckout, ...(reason ? { reason } : {}) });
  const payments = order.payments ?? [];
  if (
    payments.some(
      (p) => ['PAID', 'CONFIRMED'].includes(p.status) && p.confirmedAt,
    )
  )
    return result('paid', 'Payment confirmed');
  if (
    order.paymentMethod === 'CASH' ||
    payments.some((p) => p.method === 'CASH')
  )
    return result('cash', 'Awaiting cash payment');
  if (order.status !== 'AWAITING_PAYMENT')
    return result('unavailable', 'Payment unavailable');
  const online =
    order.paymentMethod === 'CARD' ||
    order.fulfillmentType === 'OUT_OF_STATION' ||
    !!(order.pumpId ?? order.pump?.id);
  if (!online) return result('cash', 'Awaiting cash payment');
  const pending = payments.find((p) => p.status === 'PENDING');
  if (!pending)
    return payments.length
      ? result('retry', 'Payment failed', true)
      : result('pay', 'Awaiting online payment', true);
  const request = pending.checkoutRequest as {
    expires_at?: number;
    metadata?: { accountId?: string };
  } | null;
  if (pending.checkoutSessionId) {
    if (!pending.checkoutUrl) return result('processing', 'Payment processing');
    return pending.checkoutExpiresAt &&
      pending.checkoutExpiresAt.getTime() <= now
      ? result('retry', 'Awaiting online payment', true)
      : result('continue', 'Awaiting online payment', true);
  }
  if (
    !request?.metadata?.accountId ||
    !pending.createdAt ||
    now - pending.createdAt.getTime() >= 23 * 3600000 ||
    !Number.isFinite(request.expires_at) ||
    request.expires_at! * 1000 < now + 1800000
  )
    return result(
      'review',
      'Payment under review',
      false,
      'The previous payment outcome must be reconciled before another payment can be opened.',
    );
  return result('retry', 'Awaiting online payment', true);
}
