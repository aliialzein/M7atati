jest.mock('../../src/database/prisma.js', () => ({ prisma: {} }));
import Stripe from 'stripe';
import {
  checkoutParameters,
  verifyStripeSignature,
} from '../../src/modules/payments/stripe.adapter.js';
import {
  stripeConfig,
  stripeAvailability,
  STRIPE_API_VERSION,
} from '../../src/modules/payments/stripe.config.js';
const signing = 'whsec_unit_test_only_not_a_provider_credential';
import { stripeClient } from '../../src/modules/payments/stripe.service.js';
it('missing Stripe configuration fails safely before any provider or database operation', () => {
  const old = process.env.STRIPE_ENABLED;
  process.env.STRIPE_ENABLED = 'false';
  try {
    expect(stripeClient).toThrow(
      expect.objectContaining({
        statusCode: 503,
        publicMessage: expect.stringContaining('Your order is saved'),
      }),
    );
  } finally {
    if (old === undefined) delete process.env.STRIPE_ENABLED;
    else process.env.STRIPE_ENABLED = old;
  }
});
function event(extra: object = {}) {
  return JSON.stringify({
    id: 'evt_unit_only',
    object: 'event',
    api_version: STRIPE_API_VERSION,
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_unit_only', payment_status: 'unpaid' } },
    ...extra,
  });
}
it('keeps cards unavailable without sandbox configuration', () => {
  expect(stripeAvailability()).toEqual({
    cashCurrencies: ['USD', 'LBP'],
    card: {
      available: false,
      currencies: [],
      reason: 'sandbox_not_configured',
    },
  });
});
it('unconfigured or live-mode keys never enable card configuration and startup remains safe', () => {
  const old = { ...process.env };
  try {
    process.env.STRIPE_ENABLED = 'true';
    delete process.env.STRIPE_SECRET_KEY;
    expect(stripeConfig().configured).toBe(false);
    process.env.STRIPE_SECRET_KEY = 'sk_live_unit_rejected_not_a_real_key';
    expect(stripeConfig().configured).toBe(false);
  } finally {
    process.env = old;
  }
});
it('builds a card-only one-time snapshot contract without adaptive amounts, client prices or secret URLs', () => {
  const p = checkoutParameters(
    { orderId: 10, currency: 'USD', amountMinor: 199 },
    '11111111-1111-4111-8111-111111111111',
    'https://app.example',
  );
  expect(p.mode).toBe('payment');
  expect(p.allowed_payment_method_types).toEqual(['card']);
  expect(p.line_items?.[0].price_data?.unit_amount).toBe(199);
  expect(p.adaptive_pricing?.enabled).toBe(false);
  expect(p.allow_promotion_codes).toBe(false);
  expect(p.automatic_tax?.enabled).toBe(false);
  expect(p.success_url).toBe(
    'https://app.example/orders/10?checkout=return&session_id={CHECKOUT_SESSION_ID}',
  );
  expect(p.cancel_url).toBe('https://app.example/orders/10?checkout=cancel');
});
it.each([
  ['LBP', 1000],
  ['USD', 49],
  ['USD', 100000000],
  ['USD', 1.99],
  ['USD', NaN],
])(
  'rejects nonrepresentable or unsupported charge %s/%s',
  (currency, amountMinor) => {
    expect(() =>
      checkoutParameters(
        {
          orderId: 10,
          currency: currency as string,
          amountMinor: amountMinor as number,
        },
        '11111111-1111-4111-8111-111111111111',
        'https://app.example',
      ),
    ).toThrow();
  },
);
it('accepts exact USD lower/upper integer limits without FX', () => {
  for (const amountMinor of [50, 99999999])
    expect(
      checkoutParameters(
        { orderId: 1, currency: 'USD', amountMinor },
        '11111111-1111-4111-8111-111111111111',
        'https://app.example',
      ).line_items?.[0].price_data?.unit_amount,
    ).toBe(amountMinor);
});
it.each([
  'https://evil.example/path',
  'https://user:pass@app.example',
  'http://external.example',
  'https://app.example?redirect=evil',
])('rejects unsafe return configuration %s', (url) => {
  expect(() =>
    checkoutParameters(
      { orderId: 1, currency: 'USD', amountMinor: 199 },
      '11111111-1111-4111-8111-111111111111',
      url,
    ),
  ).toThrow();
});
it('real SDK verifies the exact raw payload and rejects tampering', () => {
  const body = event(),
    header = Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: signing,
    });
  expect(verifyStripeSignature(Buffer.from(body), header, signing).id).toBe(
    'evt_unit_only',
  );
  expect(() =>
    verifyStripeSignature(Buffer.from(body + ' '), header, signing),
  ).toThrow('Invalid Stripe webhook');
});
it.each([
  { livemode: true },
  { livemode: undefined },
  { account: 'acct_unapproved' },
  { api_version: '2020-01-01' },
])('rejects wrong provider environment/version %j', (extra) => {
  const body = event(extra),
    header = Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: signing,
    });
  expect(() =>
    verifyStripeSignature(Buffer.from(body), header, signing),
  ).toThrow();
});
it('rejects expired signatures without changing the application clock', () => {
  const body = event(),
    header = Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: signing,
      timestamp: Math.floor(Date.now() / 1000) - 1000,
    });
  expect(() =>
    verifyStripeSignature(Buffer.from(body), header, signing),
  ).toThrow();
});
