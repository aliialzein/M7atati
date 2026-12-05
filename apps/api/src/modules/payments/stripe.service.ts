import { logger } from '../../utils/logger.js';
import Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth/auth.types.js';
import type { Payment } from '../../generated/prisma/client.js';
import { HttpError } from '../../types/http-error.js';
import { employeeOrdersRepository } from '../orders/orders.repository.js';
import { stripeRepository } from './stripe.repository.js';
import { checkoutParameters } from './stripe.adapter.js';
import { stripeConfig, STRIPE_API_VERSION } from './stripe.config.js';
import { inspectPayment, verifyIntent } from './stripe-recovery.js';

export function stripeClient() {
  const config = stripeConfig();
  if (!config.configured)
    throw new HttpError('Stripe sandbox is not configured', 503, {
      publicMessage:
        'Card payment is currently unavailable. Your order is saved; please try again later.',
    });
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
  let outcome = 'observed';
  let stationId: number | undefined;
  return stripeRepository
    .transaction(async (tx) => {
      outcome = 'observed';
      const order = await stripeRepository.lockOrder(payment.orderId, tx);
      const current = order?.payments.find((p) => p.id === payment.id);
      if (!order || !current)
        throw new HttpError('Payment attempt not found', 404);
      stationId = order.stationId;
      verifySession(session, current);
      if (
        order.orderedAmountMinor !== current.amountMinor ||
        order.currency !== current.currency
      )
        throw new HttpError('Stored payment snapshot mismatch', 409);
      const seen = event && (await stripeRepository.eventSeen(event.id, tx));
      if (
        seen &&
        (current.status === 'PAID' || session.payment_status !== 'paid')
      ) {
        outcome = 'replayed';
        return;
      }
      if (current.status === 'EXPIRED' && !event) return;
      if (current.status !== 'PAID') {
        if (
          session.payment_status === 'paid' &&
          session.status === 'complete' &&
          !event
        ) {
          await stripeRepository.attach(current.id, session, tx);
          return; // Only a signed webhook confirms payment/fulfillment.
        }
        if (
          session.payment_status === 'paid' &&
          session.status === 'complete'
        ) {
          const intent =
            typeof session.payment_intent === 'string'
              ? session.payment_intent
              : session.payment_intent?.id;
          if (
            !intent ||
            order.status !== 'AWAITING_PAYMENT' ||
            order.payments.some(
              (p) =>
                p.id !== current.id &&
                (p.confirmedAt !== null ||
                  (p.provider === 'STRIPE' && p.status === 'PENDING')),
            )
          )
            throw new HttpError('Payment requires reconciliation', 409);
          await stripeRepository.confirm(current, session.id, intent, tx);
          outcome = 'paid';
        } else if (
          session.status === 'complete' &&
          session.payment_status === 'unpaid' &&
          event?.type === 'checkout.session.async_payment_failed'
        ) {
          await stripeRepository.setStatus(
            current.id,
            'FAILED',
            session.id,
            tx,
          );
          outcome = current.status === 'FAILED' ? 'replayed' : 'failed';
        } else if (session.status === 'expired') {
          await stripeRepository.setStatus(
            current.id,
            'EXPIRED',
            session.id,
            tx,
          );
          outcome = current.status === 'EXPIRED' ? 'replayed' : 'expired';
        } else {
          await stripeRepository.attach(current.id, session, tx);
        }
      }
      if (event && !seen)
        await stripeRepository.recordEvent(event, current.id, tx);
    })
    .then(() => {
      const metadata = {
        event: event
          ? `payments.webhook.${outcome}`
          : 'payments.checkout.session_attached',
        orderId: payment.orderId,
        paymentId: payment.id,
        stationId,
        provider: 'stripe',
        ...(event ? { providerEventId: event.id } : {}),
      };
      if (event && ['paid', 'failed', 'expired'].includes(outcome))
        logger.info(
          outcome === 'paid'
            ? 'Payment confirmed and order activated'
            : 'Payment state committed',
          metadata,
        );
      else logger.debug('Payment session processed', metadata);
    });
}

export const stripeService = {
  async reconcile(
    context: AuthContext,
    orderId: number,
    client = stripeClient(),
  ) {
    const payment = await stripeRepository.transaction(async (tx) => {
      await employeeOrdersRepository.lockEmployee(context.user.id, tx);
      const user = await employeeOrdersRepository.employee(context.user.id, tx);
      if (
        !user?.isActive ||
        user.role.name !== 'CUSTOMER' ||
        !user.role.permissions.some((p) => p.permission.key === 'orders.read')
      )
        throw new HttpError('Insufficient permissions', 403);
      const order = await stripeRepository.lockOrder(orderId, tx);
      if (!order || order.userId !== context.user.id)
        throw new HttpError('Order not found', 404);
      if (
        order.payments.some(
          (p) => p.confirmedAt !== null && p.status === 'PAID',
        )
      )
        return null;
      return (
        order.payments.find(
          (p) => p.provider === 'STRIPE' && p.status === 'PENDING',
        ) ?? null
      );
    });
    if (!payment) return { processing: false };
    logger.info('Payment reconciliation requested', {
      event: 'payments.reconciliation.requested',
      orderId,
      paymentId: payment.id,
    });
    let plan;
    try {
      plan = await inspectPayment(
        payment,
        client,
        (await client.accounts.retrieve(null)).id,
      );
      if (plan.reason === 'provider_evidence_unavailable')
        throw new HttpError(
          'Provider evidence is temporarily unavailable',
          503,
        );
    } catch (cause) {
      throw new HttpError('Payment verification is unavailable', 503, {
        cause,
        publicMessage:
          'Payment confirmation is pending. Your order is saved; refresh its payment status shortly.',
      });
    }
    if (plan.kind === 'paid' && plan.event) {
      await stripeService.event(plan.event, client);
      return { processing: false };
    }
    logger.debug('Payment verification remains pending', {
      event: 'payments.reconciliation.pending',
      orderId,
      paymentId: payment.id,
      reason: plan.reason,
    });
    return {
      processing: plan.kind === 'processing' || plan.kind === 'paid',
      review: plan.kind === 'review',
      reason: plan.reason,
    };
  },
  async checkout(
    context: AuthContext,
    orderId: number,
    client = stripeClient(),
  ): Promise<{
    url: string | null;
    paid?: boolean;
    processing?: boolean;
    review?: boolean;
    reason?: string;
  }> {
    const config = stripeConfig();
    let account: Stripe.Account;
    try {
      account = await client.accounts.retrieve(null);
    } catch (cause) {
      throw new HttpError('Stripe account verification is unavailable', 503, {
        cause,
        publicMessage:
          'Card payment is currently unavailable. Your order is saved; try again later.',
      });
    }
    // Short DB transaction; provider calls never hold row locks.
    let reused = false;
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
      if (pending) {
        reused = true;
        return pending;
      }
      if (
        order.paymentMethod === 'CASH' ||
        order.payments.some((p) => p.provider !== 'STRIPE')
      )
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
      params.metadata = { ...params.metadata, accountId: account.id };
      params.payment_intent_data = {
        ...params.payment_intent_data,
        metadata: {
          ...params.payment_intent_data?.metadata,
          accountId: account.id,
        },
      };
      // Persist the exact request so retries across processes use identical parameters.
      // Keep a15-minute clock-skew margin below the provider maximum, and
      // keep the immutable request valid throughout the existing23-hour
      // idempotency recovery window (Stripe requires >=30 minutes remaining).
      params.expires_at = Math.floor(Date.now() / 1000) + 23 * 3600 + 45 * 60;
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
    const request =
      payment.checkoutRequest as unknown as Stripe.Checkout.SessionCreateParams;
    const boundAccount = request?.metadata?.accountId;
    const recover = async () => {
      const plan = await inspectPayment(payment, client, account.id);
      if (plan.kind === 'paid' && plan.event) {
        await stripeService.event(plan.event, client);
        return { processing: true, url: null };
      }
      if (
        plan.kind === 'expired' ||
        (plan.kind === 'absent' && boundAccount === account.id)
      ) {
        await stripeService.retireForRecovery(
          payment,
          account.id,
          plan.kind,
          client,
        );
        return stripeService.checkout(context, orderId, client);
      }
      if (plan.kind === 'open' && plan.session?.url) {
        await persistSession(plan.session, payment);
        return { url: plan.session.url, paid: false };
      }
      if (plan.kind === 'processing' || plan.kind === 'paid')
        return { processing: true, url: null };
      return { review: true, url: null, reason: plan.reason };
    };
    // Beyond the safe replay window, never send an old key again. Discovery
    // must establish that every old provider object is terminal first.
    if (
      !payment.checkoutSessionId &&
      (boundAccount !== account.id ||
        Date.now() - payment.createdAt.getTime() >= 23 * 3600000 ||
        !request?.expires_at ||
        request.expires_at * 1000 < Date.now() + 1800000)
    )
      return recover();
    try {
      if (payment.checkoutSessionId)
        session = await client.checkout.sessions.retrieve(
          payment.checkoutSessionId,
        );
      else
        session = await client.checkout.sessions.create(request, {
          idempotencyKey: `m7atati-checkout-${payment.attemptKey}`,
        });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (
        error instanceof Stripe.errors.StripeInvalidRequestError &&
        error.param === 'expires_at'
      )
        return recover();
      throw new HttpError(
        'Stripe is temporarily unavailable; retry this order',
        503,
        {
          cause: error,
          publicMessage:
            'Could not open card payment. Your order is saved; retry payment on this order shortly.',
        },
      );
    }
    verifySession(session, payment);
    if (session.status === 'expired' || session.payment_status === 'paid')
      return recover();
    await persistSession(session, payment);
    if (
      session.status !== 'open' ||
      session.payment_status !== 'unpaid' ||
      !session.url
    )
      return { processing: true, url: null };
    // A recovery or webhook may have won while the provider call was in flight.
    const actionable = await stripeRepository.transaction(async (tx) => {
      const order = await stripeRepository.lockOrder(orderId, tx);
      const current = order?.payments.find((p) => p.id === payment.id);
      return (
        order?.status === 'AWAITING_PAYMENT' && current?.status === 'PENDING'
      );
    });
    if (!actionable) return { processing: true, url: null };
    logger.info('Checkout session ready', {
      event: reused ? 'payments.checkout.reused' : 'payments.checkout.ready',
      orderId,
      paymentId: payment.id,
    });
    return { url: session.url, paid: false };
  },
  async retireForRecovery(
    payment: Payment,
    accountId: string,
    kind: 'expired' | 'absent',
    client = stripeClient(),
    originalAccountConfirmed = false,
  ) {
    const evidence = await inspectPayment(payment, client, accountId);
    if (evidence.kind !== kind || evidence.accountId !== accountId)
      throw new HttpError(
        'Payment evidence changed; run recovery review again',
        409,
      );
    if (
      kind === 'absent' &&
      evidence.safety.requiresOriginalAccountConfirmation &&
      !originalAccountConfirmed
    )
      throw new HttpError(
        'Original Stripe account must be confirmed by an authorized operator',
        409,
      );
    const retired = await stripeRepository.transaction(async (tx) => {
      const order = await stripeRepository.lockOrder(payment.orderId, tx);
      const current = order?.payments.find((p) => p.id === payment.id);
      if (!order || !current)
        throw new HttpError('Payment attempt not found', 404);
      if (current.status !== 'PENDING') return false;
      if (
        order.status !== 'AWAITING_PAYMENT' ||
        current.confirmedAt ||
        current.attemptKey !== payment.attemptKey ||
        current.updatedAt.getTime() !== payment.updatedAt.getTime() ||
        order.currency !== current.currency ||
        order.orderedAmountMinor !== current.amountMinor ||
        order.payments.some(
          (p) =>
            p.id !== current.id &&
            (p.confirmedAt ||
              (p.provider === 'STRIPE' && p.status === 'PENDING')),
        )
      )
        throw new HttpError(
          'Payment changed during recovery; review again',
          409,
        );
      await stripeRepository.retire(current.id, evidence.session?.id, tx);
      return true;
    });
    if (retired)
      logger.info('Payment attempt retired after provider reconciliation', {
        event: 'payments.recovery.retired',
        orderId: payment.orderId,
        paymentId: payment.id,
        reason: kind,
      });
    return retired;
  },
  async event(event: Stripe.Event, client = stripeClient()) {
    if (
      event.livemode !== false ||
      event.account ||
      event.api_version !== STRIPE_API_VERSION
    )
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
    logger.debug('Stripe payment retrieved', {
      event: 'payments.provider.retrieved',
      orderId: payment.orderId,
      paymentId: payment.id,
      providerEventId: event.id,
      outcome: session.payment_status,
    });
    if (session.status === 'complete' && session.payment_status === 'paid') {
      const account = await client.accounts.retrieve(null);
      const request = payment.checkoutRequest as {
        metadata?: { accountId?: string };
      } | null;
      if (
        request?.metadata?.accountId &&
        request.metadata.accountId !== account.id
      )
        throw new HttpError('Stripe account mismatch', 400);
      const intentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id;
      if (!intentId) throw new HttpError('PaymentIntent is required', 400);
      const intent = await client.paymentIntents.retrieve(intentId);
      verifyIntent(intent, payment);
      if (intent.status !== 'succeeded')
        throw new HttpError('Payment is not settled', 409);
    }
    await persistSession(session, payment, { id: event.id, type: event.type });
  },
};
