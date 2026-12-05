import { paymentEligibility } from '../../src/modules/payments/payment-eligibility.js';

const now = Date.parse('2026-12-04T12:00:00Z');
type Order = Parameters<typeof paymentEligibility>[0];
type Payment = NonNullable<Order['payments']>[number];
const online = (patch: Partial<Order> = {}): Order => ({
  status: 'AWAITING_PAYMENT',
  paymentMethod: 'CARD',
  fulfillmentType: 'OUT_OF_STATION',
  payments: [],
  ...patch,
});
const pending = (patch: Partial<Payment> = {}): Payment => ({
  status: 'PENDING',
  method: 'CARD',
  confirmedAt: null,
  createdAt: new Date(now - 3600000),
  checkoutSessionId: null,
  checkoutUrl: null,
  checkoutExpiresAt: new Date(now + 23 * 3600000),
  checkoutRequest: {
    expires_at: Math.floor((now + 23 * 3600000) / 1000),
    metadata: { accountId: 'acct_qa' },
  },
  ...patch,
});
it('offers an initial payment for eligible online orders without confusing fulfillment with cash', () => {
  expect(paymentEligibility(online(), now)).toEqual({
    state: 'pay',
    label: 'Awaiting online payment',
    canCheckout: true,
  });
  expect(paymentEligibility(online({ paymentMethod: null }), now).state).toBe(
    'pay',
  );
});
it('keeps existing cash orders and unselected in-station cash workflow free of Stripe actions', () => {
  for (const order of [
    online({ paymentMethod: 'CASH' }),
    online({
      paymentMethod: null,
      fulfillmentType: 'IN_STATION',
      pumpId: null,
    }),
  ])
    expect(paymentEligibility(order, now)).toMatchObject({
      state: 'cash',
      label: 'Awaiting cash payment',
      canCheckout: false,
    });
});
it('offers retry for safely replayable current attempts and known terminal failed attempts', () => {
  for (const status of ['FAILED', 'EXPIRED'])
    expect(
      paymentEligibility(online({ payments: [pending({ status })] }), now),
    ).toMatchObject({ state: 'retry', canCheckout: true });
  expect(
    paymentEligibility(online({ payments: [pending()] }), now),
  ).toMatchObject({ state: 'retry', canCheckout: true });
});
it('continues an existing payable Session and reconciles an expired referenced Session on retry', () => {
  expect(
    paymentEligibility(
      online({
        payments: [
          pending({
            checkoutSessionId: 'cs_test_known',
            checkoutUrl: 'https://checkout.stripe.com/c/pay/known',
          }),
        ],
      }),
      now,
    ),
  ).toMatchObject({ state: 'continue', canCheckout: true });
  expect(
    paymentEligibility(
      online({
        payments: [
          pending({
            checkoutSessionId: 'cs_test_known',
            checkoutUrl: 'https://checkout.stripe.com/c/pay/known',
            checkoutExpiresAt: new Date(now),
          }),
        ],
      }),
      now,
    ),
  ).toMatchObject({ state: 'retry', canCheckout: true });
});
it('shows processing without another payment action when a known Session is awaiting settlement', () => {
  expect(
    paymentEligibility(
      online({
        payments: [
          pending({ checkoutSessionId: 'cs_test_known', checkoutUrl: null }),
        ],
      }),
      now,
    ),
  ).toMatchObject({
    state: 'processing',
    label: 'Payment processing',
    canCheckout: false,
  });
});
it.each(['PAID', 'CONFIRMED'])(
  'never offers another charge after backend-confirmed %s',
  (status) => {
    expect(
      paymentEligibility(
        online({
          status: 'COMPLETED',
          payments: [pending({ status, confirmedAt: new Date(now - 60000) })],
        }),
        now,
      ),
    ).toMatchObject({
      state: 'paid',
      label: 'Payment confirmed',
      canCheckout: false,
    });
  },
);
it.each([
  { checkoutRequest: null },
  {
    checkoutRequest: {
      expires_at: 'invalid',
      metadata: { accountId: 'acct_qa' },
    },
  },
  {
    checkoutRequest: {
      expires_at: Math.floor((now + 3600000) / 1000),
      metadata: {},
    },
  },
  { createdAt: undefined },
  { createdAt: new Date(now - 23 * 3600000) },
  {
    checkoutRequest: {
      expires_at: Math.floor((now + 1800000 - 1) / 1000),
      metadata: { accountId: 'acct_qa' },
    },
  },
])('fails closed for unknown or unsafe Session-less state: %j', (patch) => {
  expect(
    paymentEligibility(online({ payments: [pending(patch)] }), now),
  ).toMatchObject({
    state: 'review',
    label: 'Payment under review',
    canCheckout: false,
  });
});
it('does not infer payment eligibility from unrelated fulfillment states', () => {
  for (const status of ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'])
    expect(paymentEligibility(online({ status }), now).canCheckout).toBe(false);
});
