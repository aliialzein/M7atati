import express from 'express';
import request from 'supertest';
import Stripe from 'stripe';
import { stripeWebhookRouter } from '../../src/modules/payments/stripe.routes.js';
import { STRIPE_API_VERSION } from '../../src/modules/payments/stripe.config.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
jest.mock('../../src/utils/logger.js', () => ({
  logger: { error: jest.fn() },
}));
const secret = 'whsec_unit_test_only_not_a_provider_credential';
const app = express();
app.use(
  '/api/webhooks',
  stripeWebhookRouter({
    enabled: true,
    configured: true,
    secret: '',
    webhook: secret,
    frontend: 'https://app.example',
    currencies: ['USD'],
  }),
);
app.use(express.json());
app.post('/ordinary', (req, res) => res.json(req.body));
app.use(errorHandler);
it('raw signed provider request reaches verification without browser cookies/CSRF but remains retryable503 until durable processing is approved', async () => {
  const body = JSON.stringify({
      id: 'evt_unit',
      api_version: STRIPE_API_VERSION,
      livemode: false,
      type: 'checkout.session.completed',
      data: { object: { payment_status: 'paid' } },
    }),
    signature = Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret,
    });
  const r = await request(app)
    .post('/api/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .set('Stripe-Signature', signature)
    .send(body);
  expect(r.status).toBe(503);
  expect(r.body.message).toBe('Internal Server Error');
});
it('rejects altered or missing signatures with safe400 and no financial acknowledgement', async () => {
  expect(
    (await request(app).post('/api/webhooks/stripe').send({})).status,
  ).toBe(400);
  expect(
    (
      await request(app)
        .post('/api/webhooks/stripe')
        .set('Stripe-Signature', 'invalid')
        .send({})
    ).status,
  ).toBe(400);
});
it('ordinary JSON parsing remains intact', async () => {
  const r = await request(app).post('/ordinary').send({ valid: true });
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ valid: true });
});
