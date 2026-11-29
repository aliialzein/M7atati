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
let networkFailure = false,
  createCalls = 0;
const fake = {
  checkout: {
    sessions: {
      async create(
        params: Stripe.Checkout.SessionCreateParams,
        options: { idempotencyKey: string },
      ) {
        createCalls++;
        let id = keys.get(options.idempotencyKey);
        if (!id) {
          id = `cs_test_${randomUUID()}`;
          keys.set(options.idempotencyKey, id);
          sessions.set(id, {
            id,
            object: 'checkout.session',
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
        assert(sessions.has(id));
        return structuredClone(sessions.get(id)!);
      },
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
  Object.assign(session, {
    status: 'complete',
    payment_status: 'paid',
    payment_intent: `pi_test_${randomUUID()}`,
  });
}
function event(
  session: Stripe.Checkout.Session,
  type = 'checkout.session.completed',
  id = `evt_${randomUUID()}`,
) {
  return {
    id,
    object: 'event',
    api_version: STRIPE_API_VERSION,
    livemode: false,
    type,
    data: { object: structuredClone(session) },
  } as Stripe.Event;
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
