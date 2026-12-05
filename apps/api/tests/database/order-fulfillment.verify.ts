/** Real PostgreSQL services and transactions; Stripe network is replaced by a deterministic provider. */
import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { Client } from 'pg';
import dotenv from 'dotenv';
import Stripe from 'stripe';
import express from 'express';
import request from 'supertest';
import type {
  AuthContext,
  UserProfile,
} from '../../src/modules/auth/auth.types.js';
import type {
  QuoteInput,
  CreateOrderInput,
} from '../../src/modules/orders/orders.validation.js';
import type { Prisma } from '../../src/generated/prisma/client.js';

dotenv.config({ path: new URL('../../.env', import.meta.url), quiet: true });
assert(
  process.argv.includes('--allow-local-qa'),
  'Use --allow-local-qa for an isolated local schema',
);
const target = new URL(process.env.DATABASE_URL!);
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname),
  'Local PostgreSQL only',
);
const schema = `orders_test_${randomUUID().replaceAll('-', '')}`;
const native = new Client({ connectionString: target.toString() });
target.searchParams.set('schema', schema);
process.env.DATABASE_URL = target.toString();
process.env.STRIPE_ENABLED = 'true';
process.env.STRIPE_SECRET_KEY = 'sk_test_automated_placeholder_never_sent';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_automated_signature_only';
process.env.WEB_APP_URL = 'http://localhost:3000';
process.env.ALLOWED_ORIGINS = 'http://localhost:3000';
const { prisma } = await import('../../src/database/prisma.js');
const {
  orderCreationService,
  orderTrackingService,
  ordersService,
  employeeOrdersService,
} = await import('../../src/modules/orders/orders.service.js');
const { stripeService } =
  await import('../../src/modules/payments/stripe.service.js');
const { stripeRepository } =
  await import('../../src/modules/payments/stripe.repository.js');
const { stripeRecovery } =
  await import('../../src/modules/payments/stripe-recovery.js');
const { STRIPE_API_VERSION, stripeConfig } =
  await import('../../src/modules/payments/stripe.config.js');
const { stripeWebhookRouter } =
  await import('../../src/modules/payments/stripe.routes.js');
const { errorHandler } = await import('../../src/middleware/errorHandler.js');
const { createOrderSchema } =
  await import('../../src/modules/orders/orders.validation.js');

let customer: AuthContext,
  foreign: AuthContext,
  manager: UserProfile,
  employee: UserProfile,
  second: UserProfile;
let stationId: number,
  otherStationId: number,
  pumpId: number,
  otherPumpId: number,
  fuelTypeId: number;
let inactiveEmployee: UserProfile, foreignEmployee: UserProfile;
const sessions = new Map<string, Stripe.Checkout.Session>();
const keys = new Map<string, string>();
const intents = new Map<string, Stripe.PaymentIntent>();
const providerEvents = new Map<string, Stripe.Event>();
type ListInput = {
  created?: { gte?: number; lte?: number };
  types?: string[];
  starting_after?: string;
  limit?: number;
};
function listing<T extends { id: string; created: number }>(
  rows: T[],
  input: ListInput = {},
) {
  let filtered = rows.filter(
    (row) =>
      (input.created?.gte === undefined || row.created >= input.created.gte) &&
      (input.created?.lte === undefined || row.created <= input.created.lte),
  );
  if (input.starting_after)
    filtered = filtered.slice(
      filtered.findIndex((row) => row.id === input.starting_after) + 1,
    );
  const data = structuredClone(filtered.slice(0, input.limit ?? 100));
  return Object.assign(
    Promise.resolve({
      object: 'list',
      data,
      has_more: filtered.length > data.length,
      url: '/qa',
    }),
    {
      async *[Symbol.asyncIterator]() {
        yield* structuredClone(filtered);
      },
      autoPagingToArray: async () => structuredClone(filtered),
    },
  );
}

let networkFailure = false,
  invalidExpiry = false,
  inventoryFailure = false,
  incompleteInventory = false,
  createCalls = 0;
const fake = {
  accounts: {
    async retrieve() {
      return { id: 'acct_qa', type: 'standard' };
    },
  },
  checkout: {
    sessions: {
      async create(
        params: Stripe.Checkout.SessionCreateParams,
        options: { idempotencyKey: string },
      ) {
        createCalls++;
        if (invalidExpiry) {
          invalidExpiry = false;
          throw new Stripe.errors.StripeInvalidRequestError({
            message: 'Provider rejected old expiry',
            param: 'expires_at',
          });
        }
        let id = keys.get(options.idempotencyKey);
        if (!id) {
          id = `cs_test_${randomUUID()}`;
          keys.set(options.idempotencyKey, id);
          sessions.set(id, {
            id,
            object: 'checkout.session',
            created: Math.floor(Date.now() / 1000),
            expires_at: params.expires_at,
            mode: 'payment',
            livemode: false,
            status: 'open',
            payment_status: 'unpaid',
            currency: 'usd',
            amount_total: params.line_items![0].price_data!.unit_amount,
            metadata: params.metadata,
            client_reference_id: params.client_reference_id,
            url: `https://checkout.stripe.com/c/pay/${id}`,
            payment_intent: null,
          } as Stripe.Checkout.Session);
        }
        if (networkFailure) {
          networkFailure = false;
          throw new Error('Lost response after remote creation');
        }
        return structuredClone(sessions.get(id)!);
      },
      async retrieve(id: string) {
        if (!sessions.has(id))
          throw new Stripe.errors.StripeInvalidRequestError({
            message: 'Unknown QA session',
            code: 'resource_missing',
          });
        return structuredClone(sessions.get(id)!);
      },
      list(input: ListInput = {}) {
        if (inventoryFailure) {
          inventoryFailure = false;
          throw new Error('Simulated provider inventory failure');
        }
        if (incompleteInventory) {
          incompleteInventory = false;
          return Promise.resolve({
            object: 'list',
            data: [],
            has_more: true,
            url: '/qa',
          });
        }
        return listing([...sessions.values()], input);
      },
      async expire(id: string) {
        const session = sessions.get(id)!;
        assert.equal(session.status, 'open');
        session.status = 'expired';
        return structuredClone(session);
      },
    },
  },
  paymentIntents: {
    async retrieve(id: string) {
      if (!intents.has(id))
        throw new Stripe.errors.StripeInvalidRequestError({
          message: 'Unknown QA intent',
          code: 'resource_missing',
        });
      return structuredClone(intents.get(id)!);
    },
    list(input: ListInput = {}) {
      return listing([...intents.values()], input);
    },
    async cancel(id: string) {
      const intent = intents.get(id)!;
      assert(
        [
          'requires_payment_method',
          'requires_confirmation',
          'requires_action',
        ].includes(intent.status),
      );
      intent.status = 'canceled';
      return structuredClone(intent);
    },
  },
  events: {
    list(input: ListInput = {}) {
      return listing(
        [...providerEvents.values()].filter(
          (row) => !input.types || input.types.includes(row.type),
        ),
        input,
      );
    },
    async retrieve(id: string) {
      assert(providerEvents.has(id));
      return structuredClone(providerEvents.get(id)!);
    },
  },
} as unknown as Stripe;

async function profile(
  role: string,
  station: number | null = null,
  isActive = true,
): Promise<UserProfile> {
  const row = await prisma.user.create({
    data: {
      name: role,
      email: `${randomUUID()}@example.invalid`,
      passwordHash: 'not-a-login-credential',
      isActive,
      ...(station !== null ? { station: { connect: { id: station } } } : {}),
      role: { connect: { name: role } },
    },
    include: { role: true },
  });
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role,
    stationId: station,
  };
}
const quoteInput = (extra: Partial<QuoteInput> = {}): QuoteInput => ({
  stationId,
  fuelTypeId,
  currency: 'USD',
  fulfillmentType: 'IN_STATION',
  inputMode: 'LITERS',
  value: '1.250',
  ...extra,
});
async function create(
  delivery = false,
  details: Partial<CreateOrderInput> = {},
) {
  const result = await orderCreationService.quote(
    customer,
    quoteInput({ fulfillmentType: delivery ? 'OUT_OF_STATION' : 'IN_STATION' }),
  );
  return orderCreationService.create(customer, {
    quoteId: result.quote.id,
    idempotencyKey: randomUUID(),
    ...(delivery
      ? { deliveryAddress: '10 Example Street', customerPhone: '+9611234567' }
      : { pumpId }),
    ...details,
  });
}
async function sessionFor(id: number) {
  await stripeService.checkout(customer, id, fake);
  const p = await prisma.payment.findFirstOrThrow({
    where: { orderId: id },
    orderBy: { id: 'desc' },
  });
  return sessions.get(p.checkoutSessionId!)!;
}
function paid(session: Stripe.Checkout.Session) {
  const intentId = `pi_test_${randomUUID()}`;
  intents.set(intentId, {
    id: intentId,
    object: 'payment_intent',
    created: session.created,
    livemode: false,
    amount: session.amount_total!,
    amount_received: session.amount_total!,
    currency: session.currency!,
    metadata: session.metadata!,
    status: 'succeeded',
  } as Stripe.PaymentIntent);
  Object.assign(session, {
    status: 'complete',
    payment_status: 'paid',
    payment_intent: intentId,
  });
}
function intentFor(
  session: Stripe.Checkout.Session,
  status: Stripe.PaymentIntent.Status,
) {
  const id = `pi_test_${randomUUID()}`;
  const intent = {
    id,
    object: 'payment_intent',
    created: session.created,
    livemode: false,
    amount: session.amount_total!,
    amount_received: status === 'succeeded' ? session.amount_total! : 0,
    currency: session.currency!,
    metadata: session.metadata!,
    status,
  } as Stripe.PaymentIntent;
  intents.set(id, intent);
  session.payment_intent = id;
  return intent;
}
async function ageAttempt(
  orderId: number,
  hours: number,
  session?: Stripe.Checkout.Session,
  lifetimeHours = 24,
) {
  const payment = await prisma.payment.findFirstOrThrow({
    where: { orderId },
    orderBy: { id: 'desc' },
  });
  const createdAt = new Date(Date.now() - hours * 3600000);
  const expiresAt = new Date(createdAt.getTime() + lifetimeHours * 3600000);
  const original = payment.checkoutRequest as Prisma.JsonObject;
  const immutable = {
    ...original,
    expires_at: Math.floor(expiresAt.getTime() / 1000),
  };
  const aged = await prisma.payment.update({
    where: { id: payment.id },
    data: {
      createdAt,
      checkoutExpiresAt: expiresAt,
      checkoutRequest: immutable as Prisma.InputJsonValue,
    },
  });
  if (session) {
    session.created = Math.floor(createdAt.getTime() / 1000);
    session.expires_at = Math.floor(expiresAt.getTime() / 1000);
  }
  return { payment: aged, immutable };
}
function event(
  session: Stripe.Checkout.Session,
  type = 'checkout.session.completed',
  id = `evt_${randomUUID()}`,
) {
  const row = {
    id,
    object: 'event',
    created: Math.floor(Date.now() / 1000),
    api_version: STRIPE_API_VERSION,
    livemode: false,
    type,
    data: { object: structuredClone(session) },
  } as Stripe.Event;
  providerEvents.set(id, row);
  return row;
}
async function payOrder(delivery = false) {
  const { order } = await create(delivery);
  const session = await sessionFor(order.id);
  paid(session);
  await stripeService.event(event(session), fake);
  return order.id;
}
const rejects = (work: Promise<unknown>, status: number) =>
  assert.rejects(
    work,
    (e: unknown) =>
      typeof e === 'object' &&
      e !== null &&
      'statusCode' in e &&
      e.statusCode === status,
  );

before(async () => {
  await native.connect();
  await native.query(`CREATE SCHEMA "${schema}"`);
  await native.query(`SET search_path TO "${schema}"`);
  const migrations = new URL('../../prisma/migrations/', import.meta.url);
  for (const name of (await readdir(migrations))
    .filter((s) => /^\d/.test(s))
    .sort())
    await native.query(
      await readFile(new URL(`${name}/migration.sql`, migrations), 'utf8'),
    );
  const result = await prisma.$queryRaw<
    { schema: string }[]
  >`SELECT current_schema() AS schema`;
  assert.equal(result[0].schema, schema);
  for (const name of ['CUSTOMER', 'MANAGER', 'EMPLOYEE']) {
    await prisma.role.create({ data: { name } });
    for (const key of name === 'CUSTOMER'
      ? ['orders.create', 'orders.read']
      : ['orders.read', 'orders.update']) {
      const p = await prisma.permission.upsert({
        where: { key },
        update: {},
        create: { key },
      });
      const role = await prisma.role.findUniqueOrThrow({ where: { name } });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: p.id },
      });
    }
  }
  customer = {
    user: await profile('CUSTOMER'),
    permissions: ['orders.create', 'orders.read'],
  };
  foreign = {
    user: await profile('CUSTOMER'),
    permissions: ['orders.create', 'orders.read'],
  };
  manager = await profile('MANAGER');
  stationId = (
    await prisma.station.create({
      data: { name: 'Local test station', managerId: manager.id },
    })
  ).id;
  otherStationId = (
    await prisma.station.create({ data: { name: 'Other station' } })
  ).id;
  pumpId = (
    await prisma.pump.create({ data: { stationId, number: 1, status: 'IDLE' } })
  ).id;
  otherPumpId = (
    await prisma.pump.create({
      data: { stationId: otherStationId, number: 1, status: 'IDLE' },
    })
  ).id;
  fuelTypeId = (
    await prisma.fuelType.create({ data: { name: 'Test fuel', code: 'TEST' } })
  ).id;
  employee = await profile('EMPLOYEE', stationId);
  second = await profile('EMPLOYEE', stationId);
  inactiveEmployee = await profile('EMPLOYEE', stationId, false);
  foreignEmployee = await profile('EMPLOYEE', otherStationId);
  await prisma.sellingPrice.create({
    data: {
      fuelTypeId,
      currency: 'USD',
      unitPriceMinor: 199,
      effectiveAt: new Date('2020-01-01Z'),
      createdBy: manager.id,
    },
  });
});
after(async () => {
  await prisma.$disconnect();
  // Only the exact randomly generated schema owned by this run may be dropped.
  assert(/^orders_test_[a-f0-9]{32}$/.test(schema));
  await native.query(`DROP SCHEMA "${schema}" CASCADE`);
  await native.end();
});

test('in-station price is rounded by backend and snapshots survive tariff changes', async () => {
  const { order } = await create();
  assert.equal(order.orderedAmountMinor, 249);
  assert.equal(order.unitPriceMinor, 199);
  assert.equal(order.status, 'AWAITING_PAYMENT');
  assert.equal(order.pumpId, pumpId);
  await prisma.sellingPrice.create({
    data: {
      fuelTypeId,
      currency: 'USD',
      unitPriceMinor: 250,
      effectiveAt: new Date('2021-01-01Z'),
      createdBy: manager.id,
    },
  });
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .orderedAmountMinor,
    249,
  );
});
test('delivery persists address, contact and instructions without a pump', async () => {
  const { order } = await create(true, {
    deliveryInstructions: 'Call on arrival',
    notes: 'Demo only',
  });
  const stored = await prisma.fuelOrder.findUniqueOrThrow({
    where: { id: order.id },
  });
  assert.equal(stored.pumpId, null);
  assert.equal(stored.deliveryAddress, '10 Example Street');
  assert.equal(stored.deliveryInstructions, 'Call on arrival');
});
test('rejects invalid quantities, inactive stations, unavailable fuel, cross-station pump and price injection', async () => {
  for (const value of ['0', '-1', '1.0001'])
    await assert.rejects(
      orderCreationService.quote(customer, quoteInput({ value })),
    );
  await rejects(create(false, { pumpId: otherPumpId }), 409);
  await rejects(
    orderCreationService.quote(
      customer,
      quoteInput({ fuelTypeId: 2147483647 }),
    ),
    404,
  );
  await prisma.station.update({
    where: { id: otherStationId },
    data: { isActive: false },
  });
  await rejects(
    orderCreationService.quote(
      customer,
      quoteInput({ stationId: otherStationId }),
    ),
    409,
  );
  assert.equal(
    createOrderSchema.safeParse({
      quoteId: randomUUID(),
      idempotencyKey: randomUUID(),
      totalMinor: 1,
    }).success,
    false,
  );
});
test('concurrent duplicate submission inserts exactly one order and creation event', async () => {
  const q = await orderCreationService.quote(customer, quoteInput());
  const input = { quoteId: q.quote.id, idempotencyKey: randomUUID(), pumpId };
  const results = await Promise.all([
    orderCreationService.create(customer, input),
    orderCreationService.create(customer, input),
  ]);
  assert.equal(results[0].order.id, results[1].order.id);
  assert.equal(
    await prisma.orderEvent.count({ where: { orderId: results[0].order.id } }),
    1,
  );
});
test('cross-customer read and checkout are denied', async () => {
  const { order } = await create();
  await rejects(orderTrackingService.read(foreign, order.id, undefined), 404);
  await rejects(stripeService.checkout(foreign, order.id, fake), 404);
});
test('unpaid and legacy pending-without-payment orders cannot enter fulfillment', async () => {
  const { order } = await create();
  await prisma.fuelOrder.update({
    where: { id: order.id },
    data: { status: 'PENDING' },
  });
  const queue = await employeeOrdersService.list(employee, {
    page: 1,
    limit: 100,
    status: 'PENDING',
  });
  assert(!queue.orders.some((o) => o.id === order.id));
  await rejects(
    employeeOrdersService.transition(employee, order.id, 'claim'),
    409,
  );
  await rejects(
    ordersService.assign(manager, stationId, order.id, employee.id),
    409,
  );
});
test('duplicate concurrent checkout uses one durable attempt and one provider session', async () => {
  const { order } = await create();
  const results = await Promise.all([
    stripeService.checkout(customer, order.id, fake),
    stripeService.checkout(customer, order.id, fake),
  ]);
  assert.equal(results[0].url, results[1].url);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  const p = await prisma.payment.findFirstOrThrow({
    where: { orderId: order.id },
  });
  assert.equal(p.amountMinor, order.orderedAmountMinor);
  assert.equal(p.currency, 'USD');
  assert(
    p.checkoutExpiresAt!.getTime() - p.createdAt.getTime() > 23.5 * 3600000,
  );
});
test('lost provider response retries the same attempt and session without another charge', async () => {
  const { order } = await create();
  networkFailure = true;
  await rejects(stripeService.checkout(customer, order.id, fake), 503);
  const first = await prisma.payment.findFirstOrThrow({
    where: { orderId: order.id },
  });
  assert.equal(first.checkoutSessionId, null);
  await stripeService.checkout(customer, order.id, fake);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  const current = await prisma.payment.findUniqueOrThrow({
    where: { id: first.id },
  });
  assert.equal(
    current.checkoutSessionId,
    keys.get(`m7atati-checkout-${first.attemptKey}`),
  );
});

test('provider success followed by persistence failure reconciles the original idempotent Session', async () => {
  const { order } = await create(true);
  const attach = stripeRepository.attach;
  let fail = true;
  stripeRepository.attach = async (...args) => {
    if (fail) {
      fail = false;
      throw new Error('Simulated persistence failure');
    }
    return attach(...args);
  };
  try {
    await assert.rejects(stripeService.checkout(customer, order.id, fake));
    const attempt = await prisma.payment.findFirstOrThrow({
      where: { orderId: order.id },
    });
    assert.equal(attempt.checkoutSessionId, null);
    const remote = keys.get(`m7atati-checkout-${attempt.attemptKey}`);
    assert(remote);
    await stripeService.checkout(customer, order.id, fake);
    const reconciled = await prisma.payment.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    assert.equal(reconciled.checkoutSessionId, remote);
    assert.equal(
      await prisma.payment.count({ where: { orderId: order.id } }),
      1,
    );
  } finally {
    stripeRepository.attach = attach;
  }
});

test('complete but unpaid Session cannot activate fulfillment; failed/expired attempts remain retryable', async () => {
  const { order } = await create(true);
  const s = await sessionFor(order.id);
  s.status = 'complete';
  s.payment_status = 'unpaid';
  await stripeService.event(event(s), fake);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
  await rejects(
    employeeOrdersService.transition(employee, order.id, 'claim'),
    409,
  );
  await stripeService.event(
    event(s, 'checkout.session.async_payment_failed'),
    fake,
  );
  assert.equal(
    (await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } }))
      .status,
    'FAILED',
  );
  const next = await stripeService.checkout(customer, order.id, fake);
  assert(next.url);
});

test('financial transaction failure rolls back payment, activation, history and durable event together', async () => {
  const { order } = await create(true);
  const s = await sessionFor(order.id);
  paid(s);
  const original = stripeRepository.recordEvent;
  stripeRepository.recordEvent = () => {
    throw new Error('Simulated event persistence failure');
  };
  const paidEvent = event(s);
  try {
    await assert.rejects(stripeService.event(paidEvent, fake));
  } finally {
    stripeRepository.recordEvent = original;
  }
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
  assert.equal(
    (await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } }))
      .confirmedAt,
    null,
  );
  assert.equal(
    await prisma.stripeEvent.count({ where: { id: paidEvent.id } }),
    0,
  );
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    0,
  );
  await stripeService.event(paidEvent, fake);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'PENDING',
  );
});
test('a completed redirect/retrieval cannot confirm payment without a webhook', async () => {
  const { order } = await create();
  const s = await sessionFor(order.id);
  paid(s);
  await stripeService.checkout(customer, order.id, fake);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
});

test('legacy uncreated expiry rejection is actionable and never resets an ambiguous attempt', async () => {
  const { order } = await create(true);
  invalidExpiry = true;
  const review = await stripeService.checkout(customer, order.id, fake);
  assert.equal('review' in review && review.review, true);
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
  });
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].status, 'PENDING');
  assert.equal(attempts[0].checkoutSessionId, null);
});
test('real signed raw webhook confirms once, duplicates and late expiration cannot regress it', async () => {
  const { order } = await create();
  const s = await sessionFor(order.id);
  const old = event(s, 'checkout.session.expired');
  paid(s);
  const completed = event(s);
  const app = express();
  app.use(
    '/api/payments',
    stripeWebhookRouter(stripeConfig(), '/stripe/webhook'),
  );
  // Exercise the production financial handler with the deterministic Stripe adapter.
  const original = stripeService.event;
  stripeService.event = (e) => original(e, fake);
  app.use(express.json());
  app.use(errorHandler);
  const payload = JSON.stringify(completed);
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.STRIPE_WEBHOOK_SECRET!,
  });
  try {
    const deliveries = await Promise.all(
      [0, 1].map(() =>
        request(app)
          .post('/api/payments/stripe/webhook')
          .set('Content-Type', 'application/json')
          .set('Stripe-Signature', signature)
          .send(payload),
      ),
    );
    assert(deliveries.every((r) => r.status === 200));
    assert.equal(
      (await request(app).post('/api/payments/stripe/webhook').send({})).status,
      400,
    );
  } finally {
    stripeService.event = original;
  }
  await stripeService.event(old, fake);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'PENDING',
  );
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    1,
  );
});
test('unknown sessions, wrong association, amount, currency and live mode are rejected', async () => {
  const { order } = await create();
  const s = await sessionFor(order.id);
  paid(s);
  for (const patch of [
    { id: 'cs_unknown' },
    { amount_total: 1 },
    { currency: 'eur' },
    { metadata: { orderId: '999', attemptId: s.metadata!.attemptId } },
    { livemode: true },
  ]) {
    await rejects(
      stripeService.event(
        event({ ...s, ...patch } as Stripe.Checkout.Session),
        fake,
      ),
      400,
    );
  }
  await rejects(
    stripeService.event({ ...event(s), livemode: true }, fake),
    400,
  );
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
});
test('expired session is reconciled before a new attempt; decline keeps existing open checkout', async () => {
  const { order } = await create();
  const s = await sessionFor(order.id);
  const before = createCalls;
  await stripeService.checkout(customer, order.id, fake);
  assert.equal(createCalls, before); // A declined card leaves the same hosted Session open.
  s.status = 'expired';
  await stripeService.event(event(s, 'checkout.session.expired'), fake);
  const next = await stripeService.checkout(customer, order.id, fake);
  assert(next.url);
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
    orderBy: { id: 'asc' },
  });
  assert.deepEqual(
    attempts.map((p) => p.status),
    ['EXPIRED', 'PENDING'],
  );
  assert.notEqual(attempts[0].checkoutSessionId, attempts[1].checkoutSessionId);
});

test('retry after thirty minutes, one hour, twenty-four hours and several days follows verified Session state', async () => {
  for (const hours of [0.5, 1, 24, 72]) {
    const { order } = await create(true);
    const session = await sessionFor(order.id);
    const original = await ageAttempt(order.id, hours, session);
    if (hours >= 24) session.status = 'expired';
    const result = await stripeService.checkout(customer, order.id, fake);
    assert(result.url);
    const attempts = await prisma.payment.findMany({
      where: { orderId: order.id },
      orderBy: { id: 'asc' },
    });
    assert.equal(attempts.length, hours >= 24 ? 2 : 1);
    assert.deepEqual(attempts[0].checkoutRequest, original.immutable);
    if (hours >= 24) {
      assert.equal(attempts[0].status, 'EXPIRED');
      assert.equal(attempts[1].status, 'PENDING');
      assert.notEqual(attempts[0].attemptKey, attempts[1].attemptKey);
      assert.notEqual(
        attempts[0].checkoutSessionId,
        attempts[1].checkoutSessionId,
      );
    } else assert.equal(result.url, session.url);
  }
});

test('known expired Session can retire when Stripe has authoritatively canceled its matching intent', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'expired';
  const intent = intentFor(session, 'canceled');
  const next = await stripeService.checkout(customer, order.id, fake);
  assert(next.url);
  assert.equal(intent.status, 'canceled');
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
    orderBy: { id: 'asc' },
  });
  assert.deepEqual(
    attempts.map((p) => p.status),
    ['EXPIRED', 'PENDING'],
  );
});

test('a processing intent blocks replacement even when its Session says expired', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'expired';
  const intent = intentFor(session, 'processing');
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert.equal(result.url, null);
  assert.equal(createCalls, calls);
  assert.equal(intent.status, 'processing');
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  assert.equal(
    (await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } }))
      .status,
    'PENDING',
  );
});

test('an expired Session with an uncanceled intent stays under review without unsupported direct intent cancellation', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'expired';
  const intent = intentFor(session, 'requires_payment_method');
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert.equal(result.url, null);
  assert.equal(createCalls, calls);
  assert.equal(intent.status, 'requires_payment_method');
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
});

test('lost local reference and pruned idempotency key recover through positive expired provider evidence', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  const original = await ageAttempt(order.id, 72, session);
  session.status = 'expired';
  await prisma.payment.update({
    where: { id: original.payment.id },
    data: { checkoutSessionId: null, checkoutUrl: null },
  });
  keys.delete(`m7atati-checkout-${original.payment.attemptKey}`);
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert(result.url);
  assert.equal(createCalls, calls + 1); // Only the fresh key is executed.
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
    orderBy: { id: 'asc' },
  });
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].status, 'EXPIRED');
  assert.deepEqual(attempts[0].checkoutRequest, original.immutable);
  assert.notEqual(attempts[0].attemptKey, attempts[1].attemptKey);
});

test('Session-less discovery blocks retirement when an additional matching processing intent is not linked to the expired Session', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  const original = await ageAttempt(order.id, 72, session);
  session.status = 'expired';
  const unlinked = intentFor(session, 'processing');
  session.payment_intent = null;
  await prisma.payment.update({
    where: { id: original.payment.id },
    data: { checkoutSessionId: null, checkoutUrl: null },
  });
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert.equal(result.url, null);
  assert.equal(createCalls, calls);
  assert.equal(unlinked.status, 'processing');
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  assert.equal(
    (
      await prisma.payment.findUniqueOrThrow({
        where: { id: original.payment.id },
      })
    ).status,
    'PENDING',
  );
});

test('absence in provider inventories never authorizes replacement of an old Session-less attempt', async () => {
  const { order } = await create(true);
  invalidExpiry = true;
  const initial = await stripeService.checkout(customer, order.id, fake);
  assert.equal('review' in initial && initial.review, true);
  const original = await ageAttempt(order.id, 72, undefined, 1);
  const legacy = {
    ...original.immutable,
    metadata: {
      orderId: String(order.id),
      attemptId: original.payment.attemptKey,
    },
    payment_intent_data: {
      metadata: {
        orderId: String(order.id),
        attemptId: original.payment.attemptKey,
      },
    },
  };
  await prisma.payment.update({
    where: { id: original.payment.id },
    data: { checkoutRequest: legacy },
  });
  keys.delete(`m7atati-checkout-${original.payment.attemptKey}`);
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert.equal('review' in result && result.review, true);
  assert.equal(createCalls, calls);
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
  });
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].status, 'PENDING');
  assert.deepEqual(attempts[0].checkoutRequest, legacy);
});

test('account-bound expired requests can retire only after complete matching-account provider reconciliation', async () => {
  const { order } = await create(true);
  invalidExpiry = true;
  await stripeService.checkout(customer, order.id, fake);
  const original = await ageAttempt(order.id, 72, undefined, 24);
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert(result.url);
  assert.equal(createCalls, calls + 1);
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
    orderBy: { id: 'asc' },
  });
  assert.deepEqual(
    attempts.map((p) => p.status),
    ['EXPIRED', 'PENDING'],
  );
  assert.deepEqual(attempts[0].checkoutRequest, original.immutable);
  assert.notEqual(attempts[0].attemptKey, attempts[1].attemptKey);
});

test('one failed or incomplete provider inventory never authorizes a fresh payable attempt', async () => {
  for (const failure of ['network', 'pagination']) {
    const { order } = await create(true);
    invalidExpiry = true;
    await stripeService.checkout(customer, order.id, fake);
    const original = await ageAttempt(order.id, 72, undefined, 24);
    const calls = createCalls;
    inventoryFailure = failure === 'network';
    incompleteInventory = failure === 'pagination';
    const result = await stripeService.checkout(customer, order.id, fake);
    assert.equal('review' in result && result.review, true);
    assert.equal(createCalls, calls);
    const current = await prisma.payment.findUniqueOrThrow({
      where: { id: original.payment.id },
    });
    assert.equal(current.status, 'PENDING');
    assert.equal(
      await prisma.payment.count({ where: { orderId: order.id } }),
      1,
    );
  }
});

test('objects beyond the provider event retention horizon require review rather than a negative-search inference', async () => {
  const { order } = await create(true);
  invalidExpiry = true;
  await stripeService.checkout(customer, order.id, fake);
  await ageAttempt(order.id, 40 * 24, undefined, 24);
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert.equal('review' in result && result.review, true);
  assert.equal(createCalls, calls);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
});

test('operator dry-run is read only and an exact expired-attempt plan retires history without creating another order', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'expired';
  const before = await prisma.payment.findFirstOrThrow({
    where: { orderId: order.id },
  });
  const dryRun = await stripeRecovery.inspect(order.id, fake);
  assert.equal(dryRun.kind, 'expired');
  assert.equal(
    (await prisma.payment.findUniqueOrThrow({ where: { id: before.id } }))
      .status,
    'PENDING',
  );
  await stripeRecovery.apply(
    order.id,
    before.attemptKey!,
    { digest: dryRun.digest, accountId: dryRun.accountId },
    fake,
  );
  assert.equal(
    (await prisma.payment.findUniqueOrThrow({ where: { id: before.id } }))
      .status,
    'EXPIRED',
  );
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
  const next = await stripeService.checkout(customer, order.id, fake);
  assert(next.url);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 2);
});

test('operator recovery rejects a stale dry-run digest or wrong original attempt key', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'expired';
  const snapshot = await prisma.payment.findFirstOrThrow({
    where: { orderId: order.id },
  });
  const dryRun = await stripeRecovery.inspect(order.id, fake);
  await rejects(
    stripeRecovery.apply(
      order.id,
      randomUUID(),
      { digest: dryRun.digest, accountId: dryRun.accountId },
      fake,
    ),
    409,
  );
  await prisma.payment.update({
    where: { id: snapshot.id },
    data: { updatedAt: new Date(snapshot.updatedAt.getTime() + 1000) },
  });
  await rejects(
    stripeRecovery.apply(
      order.id,
      snapshot.attemptKey!,
      { digest: dryRun.digest, accountId: dryRun.accountId },
      fake,
    ),
    409,
  );
  assert.equal(
    (await prisma.payment.findUniqueOrThrow({ where: { id: snapshot.id } }))
      .status,
    'PENDING',
  );
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
});

test('operator legacy absence recovery requires explicit original-account confirmation and preserves the immutable history', async () => {
  const { order } = await create(true);
  invalidExpiry = true;
  await stripeService.checkout(customer, order.id, fake);
  const original = await ageAttempt(order.id, 72, undefined, 1);
  const legacy = {
    ...original.immutable,
    metadata: {
      orderId: String(order.id),
      attemptId: original.payment.attemptKey,
    },
    payment_intent_data: {
      metadata: {
        orderId: String(order.id),
        attemptId: original.payment.attemptKey,
      },
    },
  };
  await prisma.payment.update({
    where: { id: original.payment.id },
    data: { checkoutRequest: legacy },
  });
  const dryRun = await stripeRecovery.inspect(order.id, fake);
  assert.equal(dryRun.kind, 'absent');
  assert.equal(dryRun.safety.requiresOriginalAccountConfirmation, true);
  await rejects(
    stripeRecovery.apply(
      order.id,
      original.payment.attemptKey!,
      { digest: dryRun.digest, accountId: dryRun.accountId },
      fake,
    ),
    409,
  );
  assert.equal(
    (
      await prisma.payment.findUniqueOrThrow({
        where: { id: original.payment.id },
      })
    ).status,
    'PENDING',
  );
  await stripeRecovery.apply(
    order.id,
    original.payment.attemptKey!,
    {
      digest: dryRun.digest,
      accountId: dryRun.accountId,
      originalAccountConfirmed: true,
    },
    fake,
  );
  const retired = await prisma.payment.findUniqueOrThrow({
    where: { id: original.payment.id },
  });
  assert.equal(retired.status, 'EXPIRED');
  assert.deepEqual(retired.checkoutRequest, legacy);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  const fresh = await stripeService.checkout(customer, order.id, fake);
  assert(fresh.url);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 2);
});

test('operator paid recovery uses genuine retrieved evidence and remains idempotent on webhook delivery', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  paid(session);
  const genuine = event(session);
  const snapshot = await prisma.payment.findFirstOrThrow({
    where: { orderId: order.id },
  });
  const dryRun = await stripeRecovery.inspect(order.id, fake);
  assert.equal(dryRun.kind, 'paid');
  assert.equal(
    (await prisma.payment.findUniqueOrThrow({ where: { id: snapshot.id } }))
      .status,
    'PENDING',
  );
  const calls = createCalls;
  await stripeRecovery.apply(
    order.id,
    snapshot.attemptKey!,
    { digest: dryRun.digest, accountId: dryRun.accountId },
    fake,
  );
  await stripeService.event(genuine, fake);
  assert.equal(createCalls, calls);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    1,
  );
  assert.equal(
    (await prisma.payment.findUniqueOrThrow({ where: { id: snapshot.id } }))
      .status,
    'PAID',
  );
});

test('verified paid Session and genuine provider event recover confirmation without another payable attempt', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  paid(session);
  const genuine = event(session);
  const calls = createCalls;
  const result = await stripeService.checkout(customer, order.id, fake);
  assert.equal(result.url, null);
  assert.equal(createCalls, calls);
  const stored = await prisma.fuelOrder.findUniqueOrThrow({
    where: { id: order.id },
  });
  const payments = await prisma.payment.findMany({
    where: { orderId: order.id },
  });
  assert.equal(stored.status, 'PENDING');
  assert.equal(payments.length, 1);
  assert.equal(payments[0].status, 'PAID');
  assert.equal(
    await prisma.stripeEvent.count({ where: { id: genuine.id } }),
    1,
  );
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    1,
  );
});

test('concurrent recovery of one expired Session creates one new active attempt and preserves both histories', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'expired';
  const results = await Promise.all([
    stripeService.checkout(customer, order.id, fake),
    stripeService.checkout(customer, order.id, fake),
  ]);
  assert(results.every((r) => r.url));
  assert.equal(results[0].url, results[1].url);
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
    orderBy: { id: 'asc' },
  });
  assert.deepEqual(
    attempts.map((p) => p.status),
    ['EXPIRED', 'PENDING'],
  );
  assert.equal(
    await prisma.orderEvent.count({ where: { orderId: order.id } }),
    1,
  ); // Recovery is not a new order or fulfillment transition.
});

test('retirement rejects a stale payment snapshot even when provider expiry evidence is unchanged', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'expired';
  const snapshot = await prisma.payment.findFirstOrThrow({
    where: { orderId: order.id },
  });
  await prisma.payment.update({
    where: { id: snapshot.id },
    data: { updatedAt: new Date(snapshot.updatedAt.getTime() + 1000) },
  });
  await rejects(
    stripeService.retireForRecovery(snapshot, 'acct_qa', 'expired', fake),
    409,
  );
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  assert.equal(
    (await prisma.payment.findUniqueOrThrow({ where: { id: snapshot.id } }))
      .status,
    'PENDING',
  );
});

test('contradictory late paid evidence for a retired attempt cannot activate beside a newer payable Session', async () => {
  const { order } = await create(true);
  const old = await sessionFor(order.id);
  old.status = 'expired';
  await stripeService.checkout(customer, order.id, fake);
  paid(old); // Simulated provider inconsistency: a terminal expiry later reports success.
  await rejects(stripeService.event(event(old), fake), 409);
  const attempts = await prisma.payment.findMany({
    where: { orderId: order.id },
    orderBy: { id: 'asc' },
  });
  assert.deepEqual(
    attempts.map((p) => p.status),
    ['EXPIRED', 'PENDING'],
  );
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    0,
  );
});

test('a delayed expiration event cannot regress a recovered paid attempt or duplicate activation', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  const stale = event(session, 'checkout.session.expired');
  paid(session);
  const genuine = event(session);
  await stripeService.checkout(customer, order.id, fake);
  await stripeService.event(stale, fake);
  await stripeService.event(genuine, fake);
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
  assert.equal(
    (await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } }))
      .status,
    'PAID',
  );
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    1,
  );
});
test('customer reconciliation activates a genuinely paid Session when delivery is unavailable without another checkout', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  paid(session);
  event(session);
  const calls = createCalls;
  assert.deepEqual(await stripeService.reconcile(customer, order.id, fake), {
    processing: false,
  });
  const row = await prisma.fuelOrder.findUniqueOrThrow({
    where: { id: order.id },
    include: { payments: true },
  });
  assert.equal(row.status, 'PENDING');
  assert.equal(row.payments[0].status, 'PAID');
  assert.equal(row.stationId, stationId);
  assert.equal(row.assignedEmployeeId, null);
  assert.equal(createCalls, calls);
});
test('reconciliation and delayed concurrent webhooks produce one payment activation and preserve completed state', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  paid(session);
  const genuine = event(session);
  await Promise.all([
    stripeService.reconcile(customer, order.id, fake),
    stripeService.event(genuine, fake),
    stripeService.reconcile(customer, order.id, fake),
  ]);
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    1,
  );
  await employeeOrdersService.transition(employee, order.id, 'claim');
  await employeeOrdersService.transition(employee, order.id, 'complete');
  await stripeService.event(genuine, fake);
  await stripeService.reconcile(customer, order.id, fake);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'COMPLETED',
  );
  assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
});
test('reconciliation never confirms an unpaid or processing Session, nor permits a foreign owner', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  await rejects(stripeService.reconcile(foreign, order.id, fake), 404);
  assert.equal(
    (await stripeService.reconcile(customer, order.id, fake)).processing,
    false,
  );
  session.status = 'complete';
  intentFor(session, 'processing');
  event(session);
  assert.equal(
    (await stripeService.reconcile(customer, order.id, fake)).processing,
    true,
  );
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
});
test('a previously recorded unpaid event cannot permanently swallow its later verified paid transition', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  session.status = 'complete';
  const old = event(session);
  await stripeService.event(old, fake);
  paid(session);
  await stripeService.event(old, fake);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'PENDING',
  );
  assert.equal(await prisma.stripeEvent.count({ where: { id: old.id } }), 1);
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: order.id, toStatus: 'PENDING' },
    }),
    1,
  );
});
test('verified reconciliation rolls back payment, activation and event together on transaction failure', async () => {
  const { order } = await create(true);
  const session = await sessionFor(order.id);
  paid(session);
  const genuine = event(session);
  const original = stripeRepository.recordEvent;
  stripeRepository.recordEvent = () => {
    throw Error('Reconciliation event write failure');
  };
  try {
    await assert.rejects(stripeService.reconcile(customer, order.id, fake));
  } finally {
    stripeRepository.recordEvent = original;
  }
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
  assert.equal(
    (await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } }))
      .status,
    'PENDING',
  );
  assert.equal(
    await prisma.stripeEvent.count({ where: { id: genuine.id } }),
    0,
  );
  await stripeService.reconcile(customer, order.id, fake);
});
test('a paid Session cannot activate when its PaymentIntent has mismatched amount, currency or unsettled status', async () => {
  for (const change of [
    { amount: 1 },
    { currency: 'eur' },
    { status: 'processing' as const },
  ]) {
    const { order } = await create(true);
    const session = await sessionFor(order.id);
    paid(session);
    Object.assign(intents.get(session.payment_intent as string)!, change);
    await assert.rejects(stripeService.event(event(session), fake));
    assert.equal(
      (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
        .status,
      'AWAITING_PAYMENT',
    );
  }
});
test('unavailable provider verification preserves the order and returns a safe retryable failure without another checkout', async () => {
  const { order } = await create(true);
  await sessionFor(order.id);
  const original = fake.checkout.sessions.retrieve;
  fake.checkout.sessions.retrieve = (() =>
    Promise.reject(Error('Provider unavailable'))) as typeof original;
  const calls = createCalls;
  try {
    await rejects(stripeService.reconcile(customer, order.id, fake), 503);
  } finally {
    fake.checkout.sessions.retrieve = original;
  }
  assert.equal(createCalls, calls);
  assert.equal(
    (await prisma.fuelOrder.findUniqueOrThrow({ where: { id: order.id } }))
      .status,
    'AWAITING_PAYMENT',
  );
});
test('manager assigns paid station order; employee completes; all views show persisted completion', async () => {
  const id = await payOrder();
  assert(
    (
      await ordersService.list(manager, stationId, { page: 1, limit: 100 })
    ).orders.some((o) => o.id === id),
  );
  await ordersService.assign(manager, stationId, id, employee.id);
  assert(
    (
      await employeeOrdersService.mine(employee, {
        page: 1,
        limit: 100,
        status: 'IN_PROGRESS',
      })
    ).orders.some((o) => o.id === id),
  );
  await employeeOrdersService.transition(employee, id, 'complete');
  const first = await prisma.fuelOrder.findUniqueOrThrow({ where: { id } });
  await employeeOrdersService.transition(employee, id, 'complete');
  const secondRead = await prisma.fuelOrder.findUniqueOrThrow({
    where: { id },
  });
  assert.equal(first.completedAt!.getTime(), secondRead.completedAt!.getTime());
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: id, toStatus: 'COMPLETED' },
    }),
    1,
  );
  assert.equal(
    (await ordersService.detail(manager, stationId, id)).order.status,
    'COMPLETED',
  );
  assert.equal(
    (await orderTrackingService.read(customer, id, undefined)).order?.status,
    'COMPLETED',
  );
});
test('two employees racing for a paid delivery produce exactly one winner', async () => {
  const id = await payOrder(true);
  const results = await Promise.allSettled([
    employeeOrdersService.transition(employee, id, 'claim'),
    employeeOrdersService.transition(second, id, 'claim'),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const lost = results.find(
    (r) => r.status === 'rejected',
  ) as PromiseRejectedResult;
  assert.equal(lost.reason.statusCode, 409);
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: id, toStatus: 'IN_PROGRESS' },
    }),
    1,
  );
  const row = await prisma.fuelOrder.findUniqueOrThrow({ where: { id } });
  const winner = row.assignedEmployeeId === employee.id ? employee : second;
  const loser = winner.id === employee.id ? second : employee;
  await rejects(employeeOrdersService.transition(loser, id, 'complete'), 409);
  await employeeOrdersService.transition(winner, id, 'complete');
  assert(
    !(
      await employeeOrdersService.list(second, {
        page: 1,
        limit: 100,
        status: 'PENDING',
      })
    ).orders.some((o) => o.id === id),
  );
});
test('manager assignment racing employee claim has one winner and one history event', async () => {
  const id = await payOrder(true);
  const results = await Promise.allSettled([
    ordersService.assign(manager, stationId, id, second.id),
    employeeOrdersService.transition(employee, id, 'claim'),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    (results.find((r) => r.status === 'rejected') as PromiseRejectedResult)
      .reason.statusCode,
    409,
  );
  assert.equal(
    await prisma.orderEvent.count({
      where: { orderId: id, toStatus: 'IN_PROGRESS' },
    }),
    1,
  );
});
test('cross-station and inactive assignment, unmanaged station access and foreign employee claims are denied', async () => {
  const id = await payOrder(true);
  await rejects(
    ordersService.assign(manager, stationId, id, inactiveEmployee.id),
    400,
  );
  await rejects(
    ordersService.assign(manager, stationId, id, foreignEmployee.id),
    400,
  );
  await rejects(
    ordersService.list(manager, otherStationId, { page: 1, limit: 20 }),
    404,
  );
  await prisma.station.update({
    where: { id: otherStationId },
    data: { isActive: true },
  });
  await rejects(
    employeeOrdersService.transition(foreignEmployee, id, 'claim'),
    404,
  );
  await employeeOrdersService.transition(employee, id, 'claim');
  await rejects(ordersService.assign(manager, stationId, id, second.id), 409);
});
