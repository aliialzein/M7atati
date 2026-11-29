import express, { Router } from 'express';
import { HttpError } from '../../types/http-error.js';
import { stripeConfig, stripeAvailability } from './stripe.config.js';
import { verifyStripeSignature } from './stripe.adapter.js';
export const paymentAvailabilityRouter = Router();
paymentAvailabilityRouter.get('/availability', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(stripeAvailability());
});
export function stripeWebhookRouter(config = stripeConfig()) {
  const router = Router();
  router.post(
    '/stripe',
    express.raw({ type: 'application/json', limit: '64kb' }),
    (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      try {
        if (!config.configured)
          throw new HttpError('Card payments are unavailable', 503);
        if (
          !Buffer.isBuffer(req.body) ||
          typeof req.headers['stripe-signature'] !== 'string'
        )
          throw new HttpError('Invalid Stripe webhook', 400);
        verifyStripeSignature(
          req.body,
          req.headers['stripe-signature'],
          config.webhook,
        );
        // Never acknowledge a successful charge without durable financial processing.
        // Until lifecycle approval, valid events remain retryable; no event is dropped.
        throw new HttpError(
          'Payment processing requires an approved order lifecycle',
          503,
        );
      } catch (error) {
        next(error);
      }
    },
  );
  return router;
}
export const stripeWebhooksRouter = stripeWebhookRouter();
