import { createHash } from 'node:crypto';
import type Stripe from 'stripe';
import type { Payment } from '../../generated/prisma/client.js';
import { prisma } from '../../database/prisma.js';
import { HttpError } from '../../types/http-error.js';
import { STRIPE_API_VERSION } from './stripe.config.js';

export type RecoveryKind =
  'paid' | 'open' | 'expired' | 'absent' | 'processing' | 'review' | 'none';
type Provider = Stripe;
type Safety = {
  complete: boolean;
  passes: number;
  matchedSessions: number;
  matchedIntents: number;
  matchedEvents: number;
  requiresOriginalAccountConfirmation: boolean;
};
export interface RecoveryPlan {
  kind: RecoveryKind;
  orderId: number;
  payment: Payment | null;
  session?: Stripe.Checkout.Session;
  event?: Stripe.Event;
  accountId: string;
  digest: string;
  reason: string;
  safety: Safety;
  summary: {
    kind: RecoveryKind;
    orderId: number;
    paymentId: number | null;
    attemptKey: string | null;
    accountId: string;
    reason: string;
    digest: string;
    sessionStatus: string | null;
    paymentStatus: string | null;
    providerEventId: string | null;
    safety: Safety;
  };
}
type Page<T> = { data: T[]; has_more: boolean };
type ListInput = {
  limit: number;
  created: { gte: number };
  starting_after?: string;
};
const PAGE_LIMIT = 50;
const RETAINED_EVENTS_MS = 30 * 24 * 3600000;
const relevantEvents = new Set([
  'checkout.session.completed',
  'checkout.session.expired',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'payment_intent.created',
  'payment_intent.succeeded',
  'payment_intent.processing',
  'payment_intent.canceled',
  'payment_intent.payment_failed',
]);

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
function hash(value: unknown) {
  return createHash('sha256').update(stable(value)).digest('hex');
}
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function requestEvidence(payment: Payment, accountId: string) {
  const request = object(payment.checkoutRequest);
  const metadata = object(request?.metadata);
  const intentData = object(request?.payment_intent_data);
  const intentMetadata = object(intentData?.metadata);
  const items = request?.line_items;
  const first =
    Array.isArray(items) && items.length === 1 ? object(items[0]) : null;
  const price = object(first?.price_data);
  const expiry = request?.expires_at;
  const boundAccount = metadata?.accountId;
  return {
    valid:
      !!payment.attemptKey &&
      payment.provider === 'STRIPE' &&
      payment.method === 'CARD' &&
      request?.mode === 'payment' &&
      request.client_reference_id === String(payment.orderId) &&
      metadata?.attemptId === payment.attemptKey &&
      metadata.orderId === String(payment.orderId) &&
      intentMetadata?.attemptId === payment.attemptKey &&
      intentMetadata.orderId === String(payment.orderId) &&
      first?.quantity === 1 &&
      price?.unit_amount === payment.amountMinor &&
      typeof price?.currency === 'string' &&
      price.currency.toUpperCase() === payment.currency &&
      typeof expiry === 'number' &&
      Number.isSafeInteger(expiry) &&
      expiry > 0 &&
      (boundAccount === undefined || boundAccount === accountId),
    expiry: typeof expiry === 'number' ? expiry : 0,
    accountKnown: boundAccount === accountId,
  };
}
function sessionEvidence(session: Stripe.Checkout.Session) {
  return {
    id: session.id,
    status: session.status,
    paid: session.payment_status,
    amount: session.amount_total,
    currency: session.currency,
    intent:
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : (session.payment_intent?.id ?? null),
    metadata: session.metadata,
    reference: session.client_reference_id,
    expires: session.expires_at,
    live: session.livemode,
  };
}
function intentEvidence(intent: Stripe.PaymentIntent) {
  return {
    id: intent.id,
    status: intent.status,
    amount: intent.amount,
    received: intent.amount_received,
    currency: intent.currency,
    metadata: intent.metadata,
    live: intent.livemode,
  };
}
function paymentEvidence(payment: Payment | null) {
  return payment
    ? {
        id: payment.id,
        key: payment.attemptKey,
        status: payment.status,
        session: payment.checkoutSessionId,
        intent: payment.paymentIntentId,
        updated: payment.updatedAt.toISOString(),
        confirmed: payment.confirmedAt?.toISOString() ?? null,
        request: payment.checkoutRequest,
        amount: payment.amountMinor,
        currency: payment.currency,
      }
    : null;
}
function plan(
  payment: Payment | null,
  accountId: string,
  kind: RecoveryKind,
  reason: string,
  options: {
    orderId?: number;
    session?: Stripe.Checkout.Session;
    event?: Stripe.Event;
    safety?: Partial<Safety>;
    evidence?: unknown;
  } = {},
): RecoveryPlan {
  const orderId = payment?.orderId ?? options.orderId ?? 0;
  const safety: Safety = {
    complete: false,
    passes: 0,
    matchedSessions: 0,
    matchedIntents: 0,
    matchedEvents: 0,
    requiresOriginalAccountConfirmation: payment
      ? !requestEvidence(payment, accountId).accountKnown
      : false,
    ...options.safety,
  };
  const digest = hash({
    kind,
    reason,
    accountId,
    orderId,
    payment: paymentEvidence(payment),
    session: options.session ? sessionEvidence(options.session) : null,
    event: options.event?.id ?? null,
    evidence: options.evidence ?? null,
  });
  return {
    kind,
    orderId,
    payment,
    accountId,
    digest,
    reason,
    safety,
    ...(options.session ? { session: options.session } : {}),
    ...(options.event ? { event: options.event } : {}),
    summary: {
      kind,
      orderId,
      paymentId: payment?.id ?? null,
      attemptKey: payment?.attemptKey ?? null,
      accountId,
      reason,
      digest,
      sessionStatus: options.session?.status ?? null,
      paymentStatus: options.session?.payment_status ?? null,
      providerEventId: options.event?.id ?? null,
      safety,
    },
  };
}

async function collect<T extends { id: string }>(
  load: (input: ListInput) => PromiseLike<Page<T>>,
  created: number,
): Promise<T[]> {
  const result: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const reply = await load({
      limit: 100,
      created: { gte: created },
      ...(cursor ? { starting_after: cursor } : {}),
    });
    if (!Array.isArray(reply.data) || typeof reply.has_more !== 'boolean')
      throw new Error('Incomplete provider inventory');
    result.push(...reply.data);
    if (!reply.has_more) return result;
    const next = reply.data.at(-1)?.id;
    if (!next || next === cursor)
      throw new Error('Incomplete provider pagination');
    cursor = next;
  }
  throw new Error('Provider inventory exceeds recovery limit');
}
function related(metadata: Stripe.Metadata | null, payment: Payment) {
  return (
    metadata?.attemptId === payment.attemptKey ||
    metadata?.orderId === String(payment.orderId)
  );
}
function matched(metadata: Stripe.Metadata | null, payment: Payment) {
  return metadata?.attemptId === payment.attemptKey;
}
async function inventory(payment: Payment, client: Provider) {
  const created = Math.max(
    0,
    Math.floor(payment.createdAt.getTime() / 1000) - 60,
  );
  const sessions = await collect(
    (input) => client.checkout.sessions.list(input),
    created,
  );
  const intents = await collect(
    (input) => client.paymentIntents.list(input),
    created,
  );
  const events = await collect((input) => client.events.list(input), created);
  const matchingEvents = events.filter((event) => {
    const payload = object(event.data.object);
    return (
      relevantEvents.has(event.type) &&
      related(object(payload?.metadata) as Stripe.Metadata | null, payment)
    );
  });
  const sessionMap = new Map(
    sessions
      .filter(
        (s) =>
          related(s.metadata, payment) ||
          s.client_reference_id === String(payment.orderId) ||
          s.id === payment.checkoutSessionId,
      )
      .map((s) => [s.id, s]),
  );
  const intentMap = new Map(
    intents
      .filter(
        (p) => related(p.metadata, payment) || p.id === payment.paymentIntentId,
      )
      .map((p) => [p.id, p]),
  );
  // A list disagreement with a genuine event is not negative evidence. Retrieve
  // the referenced provider object; a failed retrieval leaves the whole plan in review.
  for (const event of matchingEvents) {
    const payload = event.data.object;
    if (event.type.startsWith('checkout.session.')) {
      const id = (payload as Stripe.Checkout.Session).id;
      if (!sessionMap.has(id))
        sessionMap.set(id, await client.checkout.sessions.retrieve(id));
    } else {
      const id = (payload as Stripe.PaymentIntent).id;
      if (!intentMap.has(id))
        intentMap.set(id, await client.paymentIntents.retrieve(id));
    }
  }
  return {
    sessions: [...sessionMap.values()],
    intents: [...intentMap.values()],
    events: matchingEvents,
  };
}
function inventoryEvidence(value: Awaited<ReturnType<typeof inventory>>) {
  return {
    sessions: value.sessions
      .map(sessionEvidence)
      .sort((a, b) => a.id.localeCompare(b.id)),
    intents: value.intents
      .map(intentEvidence)
      .sort((a, b) => a.id.localeCompare(b.id)),
    events: value.events
      .map((event) => ({
        id: event.id,
        type: event.type,
        live: event.livemode,
        account: event.account ?? null,
        version: event.api_version,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}
export function verifyIntent(intent: Stripe.PaymentIntent, payment: Payment) {
  if (
    intent.livemode !== false ||
    intent.amount !== payment.amountMinor ||
    intent.currency.toUpperCase() !== payment.currency ||
    intent.metadata.attemptId !== payment.attemptKey ||
    intent.metadata.orderId !== String(payment.orderId) ||
    (payment.paymentIntentId !== null &&
      payment.paymentIntentId !== intent.id) ||
    (intent.status === 'succeeded' &&
      intent.amount_received !== payment.amountMinor)
  )
    throw new Error('PaymentIntent does not match immutable payment');
}
async function knownSession(
  payment: Payment,
  client: Provider,
  accountId: string,
  session: Stripe.Checkout.Session,
  events?: Stripe.Event[],
): Promise<RecoveryPlan> {
  const { verifySession } = await import('./stripe.service.js');
  verifySession(session, payment);
  const intentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id;
  if (payment.paymentIntentId && intentId !== payment.paymentIntentId)
    return plan(
      payment,
      accountId,
      'review',
      'payment_intent_reference_mismatch',
      { session },
    );
  const intent = intentId
    ? await client.paymentIntents.retrieve(intentId)
    : null;
  if (intent) verifyIntent(intent, payment);
  const base = {
    session,
    safety: {
      complete: true,
      matchedSessions: 1,
      matchedIntents: intent ? 1 : 0,
    },
    evidence: intent ? intentEvidence(intent) : null,
  };
  if (intent && ['processing', 'requires_capture'].includes(intent.status))
    return plan(
      payment,
      accountId,
      'processing',
      'provider_payment_processing',
      base,
    );
  if (session.status === 'complete' && session.payment_status === 'paid') {
    if (!intent || intent.status !== 'succeeded')
      return plan(
        payment,
        accountId,
        'review',
        'paid_session_intent_unverified',
        base,
      );
    const available =
      events ??
      (await collect(
        (input) => client.events.list(input),
        Math.max(0, Math.floor(payment.createdAt.getTime() / 1000) - 60),
      ));
    const candidates = available.filter(
      (event) =>
        [
          'checkout.session.completed',
          'checkout.session.async_payment_succeeded',
        ].includes(event.type) &&
        event.livemode === false &&
        !event.account &&
        event.api_version === STRIPE_API_VERSION &&
        (event.data.object as Stripe.Checkout.Session).id === session.id,
    );
    for (const candidate of candidates.sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      // Confirm through a freshly retrieved genuine Event, not caller-supplied JSON.
      const genuine = await client.events.retrieve(candidate.id);
      if (
        genuine.id !== candidate.id ||
        genuine.livemode !== false ||
        genuine.account ||
        genuine.api_version !== STRIPE_API_VERSION ||
        ![
          'checkout.session.completed',
          'checkout.session.async_payment_succeeded',
        ].includes(genuine.type)
      )
        continue;
      const payload = genuine.data.object as Stripe.Checkout.Session;
      verifySession(payload, payment);
      if (
        payload.id === session.id &&
        payload.status === 'complete' &&
        payload.payment_status === 'paid'
      )
        return plan(
          payment,
          accountId,
          'paid',
          'genuine_provider_payment_verified',
          {
            ...base,
            event: genuine,
            safety: { ...base.safety, matchedEvents: 1 },
          },
        );
    }
    return plan(
      payment,
      accountId,
      'review',
      'genuine_payment_event_unavailable',
      base,
    );
  }
  if (session.payment_status === 'paid' || intent?.status === 'succeeded')
    return plan(
      payment,
      accountId,
      'review',
      'provider_payment_state_conflict',
      base,
    );
  if (session.status === 'complete')
    return plan(
      payment,
      accountId,
      'processing',
      'checkout_complete_awaiting_settlement',
      base,
    );
  if (session.status === 'open')
    return plan(payment, accountId, 'open', 'existing_checkout_payable', base);
  if (
    session.status === 'expired' &&
    session.payment_status === 'unpaid' &&
    (!intent || intent.status === 'canceled')
  )
    return plan(
      payment,
      accountId,
      'expired',
      'provider_attempt_terminal',
      base,
    );
  return plan(
    payment,
    accountId,
    'review',
    'provider_attempt_not_safely_terminal',
    base,
  );
}

export async function inspectPayment(
  payment: Payment,
  client: Provider,
  accountId: string,
): Promise<RecoveryPlan> {
  if (!/^acct_[A-Za-z0-9]+$/.test(accountId))
    return plan(payment, accountId, 'review', 'provider_account_unverified');
  const immutable = requestEvidence(payment, accountId);
  if (!immutable.valid)
    return plan(payment, accountId, 'review', 'immutable_request_unverified');
  try {
    if (payment.checkoutSessionId)
      return await knownSession(
        payment,
        client,
        accountId,
        await client.checkout.sessions.retrieve(payment.checkoutSessionId),
      );
    if (payment.paymentIntentId) {
      const direct = await client.paymentIntents.retrieve(
        payment.paymentIntentId,
      );
      verifyIntent(direct, payment);
      if (direct.status !== 'canceled')
        return plan(
          payment,
          accountId,
          direct.status === 'processing' ? 'processing' : 'review',
          'referenced_payment_intent_not_terminal',
        );
    }
    if (Date.now() - payment.createdAt.getTime() >= RETAINED_EVENTS_MS)
      return plan(
        payment,
        accountId,
        'review',
        'provider_event_retention_exceeded',
      );
    const first = await inventory(payment, client);
    const second = await inventory(payment, client);
    const evidence = inventoryEvidence(second);
    const safety = {
      complete: true,
      passes: 2,
      matchedSessions: second.sessions.length,
      matchedIntents: second.intents.length,
      matchedEvents: second.events.length,
    };
    if (hash(inventoryEvidence(first)) !== hash(evidence))
      return plan(payment, accountId, 'review', 'provider_evidence_changed', {
        safety,
        evidence,
      });
    const matchingSessions = second.sessions.filter((s) =>
      matched(s.metadata, payment),
    );
    const matchingIntents = second.intents.filter((p) =>
      matched(p.metadata, payment),
    );
    const conflictingSessions = second.sessions.some(
      (s) =>
        !matched(s.metadata, payment) &&
        !(s.status === 'expired' && s.payment_status === 'unpaid'),
    );
    const conflictingIntents = second.intents.some(
      (p) => !matched(p.metadata, payment) && p.status !== 'canceled',
    );
    if (
      conflictingSessions ||
      conflictingIntents ||
      matchingSessions.length > 1
    )
      return plan(
        payment,
        accountId,
        'review',
        'conflicting_provider_objects',
        { safety, evidence },
      );
    for (const intent of matchingIntents) verifyIntent(intent, payment);
    if (matchingSessions.length === 1) {
      const linked = matchingSessions[0].payment_intent;
      const linkedId = typeof linked === 'string' ? linked : linked?.id;
      if (
        matchingIntents.some(
          (intent) => intent.id !== linkedId && intent.status !== 'canceled',
        )
      )
        return plan(
          payment,
          accountId,
          'review',
          'additional_payment_intent_not_terminal',
          { safety, evidence },
        );
      const result = await knownSession(
        payment,
        client,
        accountId,
        matchingSessions[0],
        second.events,
      );
      return plan(payment, accountId, result.kind, result.reason, {
        session: result.session,
        event: result.event,
        safety,
        evidence: { inventory: evidence, verified: result.digest },
      });
    }
    if (matchingIntents.some((p) => p.status !== 'canceled'))
      return plan(
        payment,
        accountId,
        matchingIntents.some((p) => p.status === 'processing')
          ? 'processing'
          : 'review',
        'unassociated_payment_intent_not_terminal',
        { safety, evidence },
      );
    // A past local reference alone is not enough: validate the exact immutable
    // provider request and exhaust two independent object inventories first.
    if (immutable.expiry * 1000 > Date.now() - 60000)
      return plan(
        payment,
        accountId,
        'review',
        'original_request_still_potentially_payable',
        { safety, evidence },
      );
    return plan(
      payment,
      accountId,
      'absent',
      'expired_request_and_complete_provider_inventories',
      { safety, evidence },
    );
  } catch {
    // Never infer absence from404, permissions, network failures or truncated pages.
    return plan(payment, accountId, 'review', 'provider_evidence_unavailable');
  }
}

export const stripeRecovery = {
  async inspect(orderId: number, supplied?: Provider): Promise<RecoveryPlan> {
    const { stripeClient } = await import('./stripe.service.js');
    const client = supplied ?? stripeClient();
    const account = await client.accounts.retrieve(null);
    const order = await prisma.fuelOrder.findUnique({
      where: { id: orderId },
      include: { payments: { orderBy: { id: 'desc' } } },
    });
    if (!order) throw new HttpError('Order not found', 404);
    const pending = order.payments.filter(
      (p) => p.provider === 'STRIPE' && p.status === 'PENDING',
    );
    const payment = pending[0] ?? null;
    if (
      order.status !== 'AWAITING_PAYMENT' ||
      order.payments.some((p) => p.confirmedAt !== null)
    )
      return plan(
        payment,
        account.id,
        'none',
        'order_not_awaiting_unconfirmed_payment',
        { orderId },
      );
    if (!payment)
      return plan(null, account.id, 'none', 'no_pending_stripe_attempt', {
        orderId,
      });
    if (
      pending.length !== 1 ||
      order.orderedAmountMinor !== payment.amountMinor ||
      order.currency !== payment.currency
    )
      return plan(
        payment,
        account.id,
        'review',
        'stored_payment_snapshot_conflict',
      );
    return inspectPayment(payment, client, account.id);
  },
  async apply(
    orderId: number,
    expectedAttemptKey: string,
    options: {
      digest: string;
      accountId: string;
      originalAccountConfirmed?: boolean;
    },
    supplied?: Provider,
  ) {
    const { stripeClient, stripeService } = await import('./stripe.service.js');
    const client = supplied ?? stripeClient();
    const current = await stripeRecovery.inspect(orderId, client);
    if (
      current.digest !== options.digest ||
      current.accountId !== options.accountId ||
      !current.payment ||
      current.payment.attemptKey !== expectedAttemptKey
    )
      throw new HttpError('Recovery evidence changed; run a new dry-run', 409);
    if (
      current.kind === 'absent' &&
      current.safety.requiresOriginalAccountConfirmation &&
      options.originalAccountConfirmed !== true
    )
      throw new HttpError(
        'Confirm the original Stripe account before retiring a legacy attempt',
        409,
      );
    if (current.kind === 'paid' && current.event) {
      await stripeService.event(current.event, client);
      return { applied: true, kind: current.kind, summary: current.summary };
    }
    if (
      ['expired', 'absent'].includes(current.kind) &&
      current.safety.complete
    ) {
      const retired = await stripeService.retireForRecovery(
        current.payment,
        current.accountId,
        current.kind as 'expired' | 'absent',
        client,
        options.originalAccountConfirmed === true,
      );
      return { applied: retired, kind: current.kind, summary: current.summary };
    }
    throw new HttpError(
      'Payment is payable, processing or under review; recovery cannot replace it',
      409,
    );
  },
};
