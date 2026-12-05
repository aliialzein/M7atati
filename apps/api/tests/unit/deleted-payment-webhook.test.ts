jest.mock('../../src/database/prisma.js', () => ({
  prisma: { payment: { findUnique: jest.fn(async () => null) } },
}));
import Stripe from 'stripe';
import { prisma } from '../../src/database/prisma.js';
import { stripeService } from '../../src/modules/payments/stripe.service.js';
import { STRIPE_API_VERSION } from '../../src/modules/payments/stripe.config.js';

it('rejects replayed events for deleted attempts before provider access or any writes', async () => {
  const client = new Stripe('sk_test_unit_not_a_credential', {
    apiVersion: STRIPE_API_VERSION,
  });
  const retrieve = jest.spyOn(client.checkout.sessions, 'retrieve');
  const event: Stripe.Event = {
    id: 'evt_deleted_attempt',
    object: 'event',
    created: 1796486400,
    pending_webhooks: 1,
    request: null,
    type: 'checkout.session.completed',
    api_version: STRIPE_API_VERSION,
    livemode: false,
    data: {
      object: {
        id: 'cs_test_deleted_attempt',
        metadata: {
          attemptId: '11111111-1111-4111-8111-111111111111',
          orderId: '86054',
        },
      } as unknown as Stripe.Checkout.Session,
    },
  };
  for (let i = 0; i < 2; i++)
    await expect(stripeService.event(event, client)).rejects.toMatchObject({
      statusCode: 400,
      message: 'Unknown Stripe attempt',
    });
  expect(prisma.payment.findUnique).toHaveBeenCalledWith({
    where: { attemptKey: '11111111-1111-4111-8111-111111111111' },
  });
  expect(retrieve).not.toHaveBeenCalled();
});
