import { logger } from '../../utils/logger.js';
import Stripe from 'stripe';
import { HttpError } from '../../types/http-error.js';
import { STRIPE_API_VERSION } from './stripe.config.js';
export function checkoutParameters(
  snapshot: { orderId: number; amountMinor: number; currency: string },
  attemptId: string,
  frontend: string,
): Stripe.Checkout.SessionCreateParams {
  if (
    snapshot.currency !== 'USD' ||
    !Number.isSafeInteger(snapshot.amountMinor) ||
    snapshot.amountMinor < 50 ||
    snapshot.amountMinor > 99999999
  )
    throw new HttpError(
      'Unsupported card currency or exact charge amount',
      409,
    );
  const url = new URL(frontend);
  if (
    url.origin !== frontend ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      ))
  )
    throw new HttpError('Card return URL is not configured', 503);
  if (
    !Number.isSafeInteger(snapshot.orderId) ||
    snapshot.orderId < 1 ||
    !/^[0-9a-f-]{36}$/.test(attemptId)
  )
    throw new HttpError('Invalid payment attempt identity', 409);
  return {
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    client_reference_id: String(snapshot.orderId),
    metadata: { orderId: String(snapshot.orderId), attemptId },
    payment_intent_data: {
      metadata: { orderId: String(snapshot.orderId), attemptId },
    },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: snapshot.amountMinor,
          product_data: { name: `M7atati order #${snapshot.orderId}` },
        },
      },
    ],
    adaptive_pricing: { enabled: false },
    allow_promotion_codes: false,
    automatic_tax: { enabled: false },
    success_url: `${frontend}/orders/${snapshot.orderId}?checkout=return&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${frontend}/orders/${snapshot.orderId}?checkout=cancel`,
  };
}
export function verifyStripeSignature(
  body: Buffer,
  signature: string,
  secret: string,
) {
  try {
    const event = Stripe.webhooks.constructEvent(body, signature, secret);
    if (
      event.livemode !== false ||
      event.api_version !== STRIPE_API_VERSION ||
      event.account
    )
      throw Error('Unapproved provider environment');
    return event;
  } catch {
    logger.warn('Stripe signature or environment rejected', {
      event: 'payments.webhook.rejected',
      reason: 'INVALID_SIGNATURE_OR_ENVIRONMENT',
    });
    throw new HttpError('Invalid Stripe webhook', 400);
  }
}
