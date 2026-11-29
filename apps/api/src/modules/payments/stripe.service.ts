import Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth/auth.types.js';
import type { Payment } from '../../generated/prisma/client.js';
import { HttpError } from '../../types/http-error.js';
import { employeeOrdersRepository } from '../orders/orders.repository.js';
import { stripeRepository } from './stripe.repository.js';
import { checkoutParameters } from './stripe.adapter.js';
import { stripeConfig, STRIPE_API_VERSION } from './stripe.config.js';

export function stripeClient() {
  const config = stripeConfig();
  if (!config.configured)
    throw new HttpError('Stripe sandbox is not configured', 503);
  return new Stripe(config.secret, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: 15000,
  });
}

// The signature proves the event sender; authoritative Session state prevents
// late expiration/failure events from regressing a successful payment.
export function verifySession(
  session: Stripe.Checkout.Session,
  payment: Payment,
) {
  if (
    session.livemode !== false ||
    session.mode !== 'payment' ||
    session.metadata?.attemptId !== payment.attemptKey ||
    session.metadata?.orderId !== String(payment.orderId) ||
    session.client_reference_id !== String(payment.orderId) ||
    (payment.checkoutSessionId !== null &&
      session.id !== payment.checkoutSessionId) ||
    session.amount_total !== payment.amountMinor ||
    session.currency?.toUpperCase() !== payment.currency
  )
    throw new HttpError('Stripe session does not match the stored order', 400);
}

async function persistSession(
  session: Stripe.Checkout.Session,
  payment: Payment,
  event?: { id: string; type: string },
) {
  verifySession(session, payment);
  return stripeRepository.transaction(async (tx) => {
    const order = await stripeRepository.lockOrder(payment.orderId, tx);
    const current = order?.payments.find((p) => p.id === payment.id);
    if (!order || !current)
      throw new HttpError('Payment attempt not found', 404);
    verifySession(session, current);
    if (
      order.orderedAmountMinor !== current.amountMinor ||
      order.currency !== current.currency
    )
      throw new HttpError('Stored payment snapshot mismatch', 409);
    if (event && (await stripeRepository.eventSeen(event.id, tx))) return;
    if (current.status !== 'PAID') {
      if (
        session.payment_status === 'paid' &&
        session.status === 'complete' &&
        !event
      ) {
        await stripeRepository.attach(current.id, session, tx);
        return; // Only a signed webhook confirms payment/fulfillment.
      }
      if (session.payment_status === 'paid' && session.status === 'complete') {
        const intent =
          typeof session.payment_intent === 'string'
            ? session.payment_intent
            : session.payment_intent?.id;
        if (
          !intent ||
          order.status !== 'AWAITING_PAYMENT' ||
          order.payments.some(
            (p) => p.id !== current.id && p.confirmedAt !== null,
          )
        )
          throw new HttpError('Payment requires reconciliation', 409);
        await stripeRepository.confirm(current, session.id, intent, tx);
      } else if (
        session.status === 'complete' &&
        session.payment_status === 'unpaid' &&
        event?.type === 'checkout.session.async_payment_failed'
      ) {
        await stripeRepository.setStatus(current.id, 'FAILED', session.id, tx);
      } else if (session.status === 'expired') {
        await stripeRepository.setStatus(current.id, 'EXPIRED', session.id, tx);
      } else {
        await stripeRepository.attach(current.id, session, tx);
      }
    }
    if (event) await stripeRepository.recordEvent(event, current.id, tx);
  });
}

export const stripeService = {
  async checkout(
    context: AuthContext,
    orderId: number,
    client = stripeClient(),
  ) {
    const config = stripeConfig();
    // Short DB transaction; provider calls never hold row locks.
    const payment = await stripeRepository.transaction(async (tx) => {
      await employeeOrdersRepository.lockEmployee(context.user.id, tx);
      const user = await employeeOrdersRepository.employee(context.user.id, tx);
      if (
        !user?.isActive ||
        user.role.name !== 'CUSTOMER' ||
        !user.role.permissions.some((p) => p.permission.key === 'orders.create')
      )
        throw new HttpError('Insufficient permissions', 403);
      const order = await stripeRepository.lockOrder(orderId, tx);
      if (!order || order.userId !== context.user.id)
        throw new HttpError('Order not found', 404);
      if (
        order.status !== 'AWAITING_PAYMENT' ||
        order.payments.some((p) => p.confirmedAt !== null)
      )
        throw new HttpError('Order is not eligible for payment', 409);
      const station = await stripeRepository.station(order.stationId, tx);
      if (!station?.isActive) throw new HttpError('Station is inactive', 409);
      if (order.fulfillmentType === 'OUT_OF_STATION') {
        if (
          !order.deliveryAddress ||
          !order.customerPhone ||
          order.pumpId !== null
        )
          throw new HttpError('Delivery details are incomplete', 409);
      } else if (!order.pumpId)
        throw new HttpError(
          'Select a pump when creating an in-station card order',
          409,
        );
      if (order.pumpId) {
        const pump = await stripeRepository.pump(order.pumpId, tx);
        if (
          !pump ||
          pump.stationId !== order.stationId ||
          pump.status !== 'IDLE'
        )
          throw new HttpError('Pump is unavailable', 409);
      }
      const pending = order.payments.find(
        (p) => p.provider === 'STRIPE' && p.status === 'PENDING',
      );
      if (pending) return pending;
      if (order.payments.some((p) => p.provider !== 'STRIPE'))
        throw new HttpError('Order has another payment method', 409);
      const attemptKey = randomUUID();
      const params = checkoutParameters(
        {
          orderId,
          amountMinor: order.orderedAmountMinor,
          currency: order.currency ?? '',
        },
        attemptKey,
        config.frontend,
      );
      // Persist the exact request so retries across processes use identical parameters.
      params.expires_at = Math.floor(Date.now() / 1000) + 3600;
      return stripeRepository.createAttempt(
        {
          orderId,
          currency: order.currency!,
          amountMinor: order.orderedAmountMinor,
        },
        attemptKey,
        params,
        tx,
      );
    });
    let session: Stripe.Checkout.Session;
    try {
      if (payment.checkoutSessionId) {
        session = await client.checkout.sessions.retrieve(
          payment.checkoutSessionId,
        );
      } else {
        // Stripe may prune idempotency keys after 24h. An unresolved request
        // older than 23h fails closed; an operator must locate its Session.
        if (Date.now() - payment.createdAt.getTime() >= 23 * 3600000)
          throw new HttpError(
            'Unresolved payment attempt requires reconciliation',
            409,
          );
        session = await client.checkout.sessions.create(
          payment.checkoutRequest as unknown as Stripe.Checkout.SessionCreateParams,
          { idempotencyKey: `m7atati-checkout-${payment.attemptKey}` },
        );
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      // Keep PENDING on ambiguous errors; retry the same attempt, never charge twice.
      throw new HttpError(
        'Stripe is temporarily unavailable; retry this order',
        503,
      );
    }
    await persistSession(session, payment);
    if (session.payment_status === 'paid')
      return { processing: true, url: null };
    if (session.status === 'expired')
      throw new HttpError(
        'Previous checkout expired. Retry payment to create a new session.',
        409,
      );
    if (session.status !== 'open' || !session.url)
      throw new HttpError('Payment is processing; refresh the order', 409);
    return { url: session.url, paid: false };
  },
  async event(event: Stripe.Event, client = stripeClient()) {
    if (event.livemode !== false || event.account)
      throw new HttpError('Live or Connect events are unsupported', 400);
    if (
      ![
        'checkout.session.completed',
        'checkout.session.expired',
        'checkout.session.async_payment_succeeded',
        'checkout.session.async_payment_failed',
      ].includes(event.type)
    )
      return;
    const payload = event.data.object as Stripe.Checkout.Session;
    const key = payload.metadata?.attemptId;
    if (!key || !/^[0-9a-f-]{36}$/i.test(key))
      throw new HttpError('Unknown Stripe attempt', 400);
    const payment = await stripeRepository.attempt(key);
    if (!payment || payment.provider !== 'STRIPE')
      throw new HttpError('Unknown Stripe attempt', 400);
    verifySession(payload, payment);
    const session = await client.checkout.sessions.retrieve(payload.id);
    await persistSession(session, payment, { id: event.id, type: event.type });
  },
};
