import express, { Router } from 'express';
import { HttpError } from '../../types/http-error.js';
import { stripeConfig, stripeAvailability } from './stripe.config.js';
import { stripeService } from './stripe.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { verifyStripeSignature } from './stripe.adapter.js';
import { logger } from '../../utils/logger.js';
export const paymentAvailabilityRouter = Router();
paymentAvailabilityRouter.get('/availability', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(stripeAvailability());
});
export function stripeWebhookRouter(config = stripeConfig(), path = '/stripe') {
  const router = Router();
  router.post(
    path,
    express.raw({ type: 'application/json', limit: '64kb' }),
    asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!config.configured)
        throw new HttpError('Card payments are unavailable', 503);
      if (
        !Buffer.isBuffer(req.body) ||
        typeof req.headers['stripe-signature'] !== 'string'
      )
        throw new HttpError('Invalid Stripe webhook', 400);
      let event;
      try {
        event = verifyStripeSignature(
          req.body,
          req.headers['stripe-signature'],
          config.webhook,
        );
      } catch (error) {
        logger.warn('Stripe webhook signature rejected', {
          event: 'payments.webhook.signature_rejected',
        });
        throw error;
      }
      logger.debug('Stripe webhook received', {
        event: 'payments.webhook.received',
        providerEventId: event.id,
      });
      try {
        await stripeService.event(event);
      } catch (error) {
        logger.warn('Stripe webhook processing failed', {
          event: 'payments.webhook.processing_failed',
          providerEventId: event.id,
          error,
        });
        throw error;
      }
      res.json({ received: true });
    }),
  );
  return router;
}
export const stripeWebhooksRouter = stripeWebhookRouter();

export const stripePaymentWebhookRouter = stripeWebhookRouter(
  stripeConfig(),
  '/stripe/webhook',
);
