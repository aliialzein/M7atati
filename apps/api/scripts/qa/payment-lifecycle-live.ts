/** Opt-in local-schema HTTP/browser QA. Never changes the normal application schema.
 * --diagnose-network reproduces checkout using the real SDK in this process.
 * --live-sandbox additionally launches Vite, Stripe CLI and the browser checks.
 * The latter creates ONLY test-mode provider Sessions/payments, with test cards.
 */
import assert from 'node:assert/strict';
import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from 'pg';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import Stripe from 'stripe';
import type { Server } from 'node:http';

assert(
  process.argv.includes('--allow-local-qa'),
  'Explicit --allow-local-qa required',
);
process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
const live = process.argv.includes('--live-sandbox');
let blockWebhooks = false;
assert(live || process.argv.includes('--diagnose-network'), 'Choose a QA mode');
dotenv.config({ path: new URL('../../.env', import.meta.url) });
const target = new URL(process.env.DATABASE_URL!);
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname),
  'Local database only',
);
assert(
  process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_'),
  'Sandbox key required',
);
const schema = `payment_qa_${randomUUID().replaceAll('-', '')}`;
const native = new Client({ connectionString: target.toString() });
target.searchParams.set('schema', schema);
process.env.DATABASE_URL = target.toString();
process.env.WEB_APP_URL = 'http://127.0.0.1:5174';
process.env.ALLOWED_ORIGINS = process.env.WEB_APP_URL;
process.env.NODE_ENV = 'development';
process.env.STRIPE_ENABLED = 'true';
process.env.LOG_LEVEL = 'debug';
const output = resolve('outputs/order-payment');
await mkdir(output, { recursive: true });
let server: Server | undefined;
let database:
  (typeof import('../../src/database/prisma.js'))['prisma'] | undefined;
let browser: ChildProcess | undefined,
  vite: ChildProcess | undefined,
  listener: ChildProcess | undefined;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const children: ChildProcess[] = [];
const report: Record<string, unknown> = {
  mode: live ? 'live-sandbox' : 'network-diagnosis',
  schema,
};
// Spawn the installed binary directly so cleanup terminates the listener itself.
// Network diagnosis does not require a locally installed CLI.
let cliBinary = '';
if (live) {
  const shim = resolve(
    process.env.APPDATA!,
    'npm/node_modules/@stripe/cli/bin/shim.js',
  );
  const requireCli = createRequire(shim);
  const platforms = requireCli('../platforms.json') as Record<
    string,
    { pkg: string; bin: string }
  >;
  const platform = platforms[`${process.platform}-${process.arch}`];
  try {
    cliBinary = resolve(
      requireCli.resolve(`${platform.pkg}/package.json`),
      '..',
      'bin',
      platform.bin,
    );
  } catch {
    cliBinary = resolve(shim, '../../vendor/bin', platform.bin);
  }
}
function stripeCli(args: string[]) {
  const child = spawn(cliBinary, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, STRIPE_API_KEY: process.env.STRIPE_SECRET_KEY },
  });
  children.push(child);
  return child;
}
try {
  await native.connect();
  await native.query(`CREATE SCHEMA "${schema}"`);
  await native.query(`SET search_path TO "${schema}"`);
  const migrations = new URL('../../prisma/migrations/', import.meta.url);
  for (const name of (await readdir(migrations))
    .filter((n) => /^\d/.test(n))
    .sort())
    await native.query(
      await readFile(new URL(`${name}/migration.sql`, migrations), 'utf8'),
    );
  if (live) {
    listener = stripeCli([
      'listen',
      '--skip-update',
      '--events',
      'checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed',
      '--forward-to',
      'http://127.0.0.1:4001/api/payments/stripe/webhook',
    ]);
    let ready = '';
    const collect = (chunk: Buffer) => {
      ready = (ready + String(chunk)).slice(-20000);
    };
    listener.stdout!.on('data', collect);
    listener.stderr!.on('data', collect);
    for (let i = 0; i < 60 && !/whsec_[a-zA-Z0-9]+/.test(ready); i++)
      await pause(250);
    const signing = ready.match(/whsec_[a-zA-Z0-9]+/)?.[0];
    assert(signing, 'Stripe CLI listener did not become ready');
    process.env.STRIPE_WEBHOOK_SECRET = signing; // Memory only; never print/store.
    report.listenerReady = true;
    listener.stdout!.off('data', collect);
    listener.stderr!.off('data', collect);
    listener.stdout!.on('data', () => {});
    listener.stderr!.on('data', () => {});
  }
  const { prisma } = await import('../../src/database/prisma.js');
  database = prisma;
  const current = await prisma.$queryRaw<
    { schema: string }[]
  >`SELECT current_schema() AS schema`;
  assert.equal(current[0].schema, schema);
  const grants: Record<string, string[]> = {
    CUSTOMER: ['orders.create', 'orders.read', 'orders.cancel'],
    MANAGER: [
      'orders.read',
      'orders.update',
      'stations.read',
      'payments.manage',
    ],
    EMPLOYEE: ['orders.read', 'orders.update'],
  };
  for (const [name, keys] of Object.entries(grants)) {
    const role = await prisma.role.create({ data: { name } });
    for (const key of keys) {
      const permission = await prisma.permission.upsert({
        where: { key },
        update: {},
        create: { key },
      });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
  }
  const password = `Qa1!${randomBytes(20).toString('hex')}`;
  const passwordHash = await bcrypt.hash(password, 10);
  const user = async (role: string, label: string, stationId?: number) => {
    return prisma.user.create({
      data: {
        name: `QA ${label}`,
        email: `${label}@payment-qa.example.invalid`,
        passwordHash,
        ...(stationId ? { station: { connect: { id: stationId } } } : {}),
        role: { connect: { name: role } },
      },
    });
  };
  const manager = await user('MANAGER', 'manager');
  const station = await prisma.station.create({
    data: { name: 'Isolated payment QA station', managerId: manager.id },
  });
  const otherStation = await prisma.station.create({
    data: { name: 'Isolated other station' },
  });
  const customer = await user('CUSTOMER', 'customer');
  const employee = await user('EMPLOYEE', 'employee', station.id);
  const second = await user('EMPLOYEE', 'second', station.id);
  const foreign = await user('EMPLOYEE', 'foreign', otherStation.id);
  const pump = await prisma.pump.create({
    data: { stationId: station.id, number: 1, status: 'IDLE' },
  });
  const fuel = await prisma.fuelType.create({
    data: { name: 'QA fuel', code: 'QA' },
  });
  await prisma.sellingPrice.create({
    data: {
      fuelTypeId: fuel.id,
      currency: 'USD',
      unitPriceMinor: 199,
      effectiveAt: new Date(Date.now() - 60000),
      createdBy: manager.id,
    },
  });
  const { app } = await import('../../src/app.js');
  server = await new Promise<Server>((r) => {
    const wrapper = express();
    wrapper.use('/api/payments/stripe/webhook', (_req, res, next) =>
      blockWebhooks ? res.sendStatus(503) : next(),
    );
    wrapper.use(app);
    const s = wrapper.listen(4001, '127.0.0.1', () => r(s));
  });
  if (!live) {
    const login = await fetch('http://127.0.0.1:4001/api/auth/login', {
      method: 'POST',
      headers: {
        Origin: process.env.WEB_APP_URL!,
        'Content-Type': 'application/json',
        'X-CSRF-Protection': '1',
      },
      body: JSON.stringify({ email: customer.email, password }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const call = async (path: string, body: object) =>
      fetch(`http://127.0.0.1:4001/api${path}`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: process.env.WEB_APP_URL!,
          'Content-Type': 'application/json',
          'X-CSRF-Protection': '1',
        },
        body: JSON.stringify(body),
      });
    const q = (await (
      await call('/orders/quotes', {
        stationId: station.id,
        fuelTypeId: fuel.id,
        currency: 'USD',
        fulfillmentType: 'OUT_OF_STATION',
        inputMode: 'LITERS',
        value: '3',
      })
    ).json()) as { quote: { id: string } };
    const order = (await (
      await call('/orders', {
        quoteId: q.quote.id,
        idempotencyKey: randomUUID(),
        deliveryAddress: 'Isolated QA address',
        customerPhone: '+96170000000',
      })
    ).json()) as { order: { id: number } };
    const result = await call(`/orders/${order.order.id}/checkout-session`, {});
    report.checkoutStatus = result.status;
    report.requestId = result.headers.get('x-request-id');
    // Never persist the successful response: it contains a sensitive Checkout URL.
    if (!result.ok) report.response = await result.json();
    console.log(JSON.stringify(report));
    assert.equal(
      result.status,
      503,
      'Diagnosis expected restricted provider access',
    );
  } else {
    vite = spawn(
      process.execPath,
      [
        resolve(
          createRequire(resolve('apps/web/package.json')).resolve(
            'vite/package.json',
          ),
          '..',
          'bin/vite.js',
        ),
        '--host',
        '127.0.0.1',
        '--port',
        '5174',
      ],
      {
        cwd: resolve('apps/web'),
        windowsHide: true,
        stdio: 'ignore',
        env: { ...process.env, API_PROXY_TARGET: 'http://127.0.0.1:4001' },
      },
    );
    children.push(vite);
    for (let i = 0; i < 60; i++) {
      if (
        await fetch('http://127.0.0.1:5174')
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      await pause(250);
    }
    browser = spawn(
      process.execPath,
      [resolve('apps/web/scripts/payment-browser.mjs')],
      { windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] },
    );
    children.push(browser);
    browser.stdin!.end(
      JSON.stringify({
        password,
        customer: customer.email,
        manager: manager.email,
        employee: employee.email,
        employeeId: employee.id,
        second: second.email,
        foreign: foreign.email,
        stationId: station.id,
        pumpId: pump.id,
        fuelTypeId: fuel.id,
      }),
    );
    const code = await new Promise<number | null>((r) =>
      browser!.on('exit', r),
    );
    assert.equal(code, 0, 'Browser sandbox acceptance failed');
    const { stripeClient } =
      await import('../../src/modules/payments/stripe.service.js');
    const provider = stripeClient();
    const eventRows = await prisma.stripeEvent.findMany();
    const countsBefore = [
      await prisma.payment.count(),
      await prisma.orderEvent.count(),
    ];
    for (const row of eventRows) {
      const raw = JSON.stringify(await provider.events.retrieve(row.id));
      const signature = Stripe.webhooks.generateTestHeaderString({
        payload: raw,
        secret: process.env.STRIPE_WEBHOOK_SECRET!,
      });
      const replies = await Promise.all(
        [0, 1].map(() =>
          fetch('http://127.0.0.1:4001/api/payments/stripe/webhook', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Stripe-Signature': signature,
            },
            body: raw,
          }),
        ),
      );
      assert(replies.every((r) => r.status === 200));
    }
    assert.deepEqual(
      [await prisma.payment.count(), await prisma.orderEvent.count()],
      countsBefore,
    );
    report.concurrentSignedReplays = true;
    const loginCookie = async (email: string) => {
      const response = await fetch('http://127.0.0.1:4001/api/auth/login', {
        method: 'POST',
        headers: {
          Origin: process.env.WEB_APP_URL!,
          'Content-Type': 'application/json',
          'X-CSRF-Protection': '1',
        },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 200);
      return response.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');
    };
    const raceOrder = await prisma.fuelOrder.findFirstOrThrow({
      where: { status: 'PENDING' },
    });
    const cookies = await Promise.all(
      [employee.email, second.email].map(loginCookie),
    );
    const mutation = (cookie: string, action: string) =>
      fetch(
        `http://127.0.0.1:4001/api/employee/orders/${raceOrder.id}/${action}`,
        {
          method: 'POST',
          headers: {
            Cookie: cookie,
            Origin: process.env.WEB_APP_URL!,
            'Content-Type': 'application/json',
            'X-CSRF-Protection': '1',
          },
          body: '{}',
        },
      );
    const claimed = await Promise.all(cookies.map((c) => mutation(c, 'claim')));
    assert.equal(claimed.filter((r) => r.status === 200).length, 1);
    assert.equal(claimed.filter((r) => r.status === 409).length, 1);
    const winner = cookies[claimed.findIndex((r) => r.status === 200)];
    const completed = await Promise.all(
      [0, 1].map(() => mutation(winner, 'complete')),
    );
    assert(completed.every((r) => r.status === 200));
    assert.equal(
      await prisma.orderEvent.count({
        where: { orderId: raceOrder.id, toStatus: 'COMPLETED' },
      }),
      1,
    );
    report.actualConcurrentClaims = true;
    const rows = await prisma.fuelOrder.findMany({
      select: {
        id: true,
        status: true,
        stationId: true,
        assignedEmployeeId: true,
        fulfillmentType: true,
        payments: {
          select: {
            status: true,
            capturedMinor: true,
            amountMinor: true,
            confirmedAt: true,
          },
        },
        events: { select: { fromStatus: true, toStatus: true } },
      },
    });
    assert.equal(rows.length, 3);
    assert(
      rows.every(
        (r) =>
          r.status === 'COMPLETED' &&
          r.payments.length === 1 &&
          r.payments[0].status === 'PAID' &&
          r.payments[0].capturedMinor === r.payments[0].amountMinor &&
          r.events.length === 4,
      ),
    );
    report.orders = rows;
    report.completed = rows.filter((r) => r.status === 'COMPLETED').length;
    report.stripeEvents = await prisma.stripeEvent.count();
    // Additional real-provider recovery scenarios use only this disposable schema.
    const { orderCreationService, employeeOrdersService } =
      await import('../../src/modules/orders/orders.service.js');
    const { stripeService } =
      await import('../../src/modules/payments/stripe.service.js');
    const { stripeRecovery, inspectPayment } =
      await import('../../src/modules/payments/stripe-recovery.js');
    const { stripeRepository } =
      await import('../../src/modules/payments/stripe.repository.js');
    const { checkoutParameters } =
      await import('../../src/modules/payments/stripe.adapter.js');
    const accountId = (await provider.accounts.retrieve(null)).id;
    // Avoid provider metadata order-id collisions with previous discarded schemas.
    await native.query('SELECT setval(pg_get_serial_sequence($1,$2),$3)', [
      `${schema}.orders`,
      'id',
      100000000 + Math.floor(Math.random() * 1000000000),
    ]);
    const customerContext = {
      user: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        role: 'CUSTOMER',
        stationId: null,
      },
      permissions: ['orders.create', 'orders.read'],
    };
    const createQA = async () => {
      const q = await orderCreationService.quote(customerContext, {
        stationId: station.id,
        fuelTypeId: fuel.id,
        currency: 'USD',
        fulfillmentType: 'OUT_OF_STATION',
        inputMode: 'LITERS',
        value: '3',
      });
      return (
        await orderCreationService.create(customerContext, {
          quoteId: q.quote.id,
          idempotencyKey: randomUUID(),
          deliveryAddress: 'Isolated recovery QA address',
          customerPhone: '+96170000000',
        })
      ).order;
    };
    const runBrowser = async (fields: Record<string, unknown>) => {
      const child = spawn(
        process.execPath,
        [resolve('apps/web/scripts/payment-browser.mjs')],
        { windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] },
      );
      children.push(child);
      child.stdin!.end(
        JSON.stringify({
          password,
          customer: customer.email,
          stationId: station.id,
          ...fields,
        }),
      );
      assert.equal(
        await new Promise((r) => child.on('exit', r)),
        0,
        'Recovery browser verification failed',
      );
    };
    const expiredOrder = await createQA();
    await stripeService.checkout(customerContext, expiredOrder.id, provider);
    const expiredAttempt = await prisma.payment.findFirstOrThrow({
      where: { orderId: expiredOrder.id },
    });
    const immutable = JSON.stringify(expiredAttempt.checkoutRequest);
    await provider.checkout.sessions.expire(expiredAttempt.checkoutSessionId!);
    const replacement = await stripeService.checkout(
      customerContext,
      expiredOrder.id,
      provider,
    );
    assert(replacement.url);
    const attempts = await prisma.payment.findMany({
      where: { orderId: expiredOrder.id },
      orderBy: { id: 'asc' },
    });
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].status, 'EXPIRED');
    assert.notEqual(attempts[0].attemptKey, attempts[1].attemptKey);
    assert.equal(JSON.stringify(attempts[0].checkoutRequest), immutable);
    report.realExpiredRecovery = true;
    const legacyOrder = await createQA();
    const key = randomUUID();
    const request = checkoutParameters(
      {
        orderId: legacyOrder.id,
        amountMinor: legacyOrder.orderedAmountMinor,
        currency: 'USD',
      },
      key,
      process.env.WEB_APP_URL!,
    );
    request.expires_at = Math.floor(Date.now() / 1000) - 3600;
    const legacy = await stripeRepository.transaction((tx) =>
      stripeRepository.createAttempt(
        {
          orderId: legacyOrder.id,
          amountMinor: legacyOrder.orderedAmountMinor,
          currency: 'USD',
        },
        key,
        request,
        tx,
      ),
    );
    await prisma.payment.update({
      where: { id: legacy.id },
      data: { createdAt: new Date(Date.now() - 7200000) },
    });
    const dry = await stripeRecovery.inspect(legacyOrder.id, provider);
    assert.equal(dry.kind, 'absent');
    assert.equal(
      await prisma.payment.count({ where: { orderId: legacyOrder.id } }),
      1,
    );
    await runBrowser({
      mode: 'inspect-recovery-orders',
      reviewOrderId: legacyOrder.id,
      expiredOrderId: expiredOrder.id,
    });
    await stripeRecovery.apply(
      legacyOrder.id,
      key,
      { digest: dry.digest, accountId, originalAccountConfirmed: true },
      provider,
    );
    const retried = await stripeService.checkout(
      customerContext,
      legacyOrder.id,
      provider,
    );
    assert(retried.url);
    assert.equal(
      await prisma.payment.count({ where: { orderId: legacyOrder.id } }),
      2,
    );
    report.realLegacyRecovery = true;
    const paidOrder = await createQA();
    await stripeService.checkout(customerContext, paidOrder.id, provider);
    blockWebhooks = true;
    await runBrowser({
      mode: 'pay-saved-order',
      orderId: paidOrder.id,
      verifyReturn: true,
    });
    assert.equal(
      (
        await prisma.fuelOrder.findUniqueOrThrow({
          where: { id: paidOrder.id },
        })
      ).status,
      'PENDING',
    );
    const confirmedPayment = await prisma.payment.findFirstOrThrow({
      where: { orderId: paidOrder.id },
    });
    const paidPlan = await inspectPayment(
      confirmedPayment,
      provider,
      accountId,
    );
    assert.equal(paidPlan.kind, 'paid');
    assert(paidPlan.event);
    report.returnReconciliationWithoutWebhook = true;
    blockWebhooks = false;
    await stripeService.event(paidPlan.event, provider);
    assert.equal(
      await prisma.orderEvent.count({
        where: { orderId: paidOrder.id, toStatus: 'PENDING' },
      }),
      1,
    );
    await runBrowser({
      mode: 'inspect-recovery-orders',
      paidRecoveryOrderId: paidOrder.id,
    });
    const actor = {
      id: employee.id,
      name: employee.name,
      email: employee.email,
      role: 'EMPLOYEE',
      stationId: station.id,
    };
    await employeeOrdersService.transition(actor, paidOrder.id, 'claim');
    await employeeOrdersService.transition(actor, paidOrder.id, 'complete');
    const noReturnOrder = await createQA();
    await stripeService.checkout(customerContext, noReturnOrder.id, provider);
    await runBrowser({
      mode: 'pay-saved-order',
      orderId: noReturnOrder.id,
      noReturn: true,
    });
    for (let i = 0; i < 60; i++) {
      const state = await prisma.fuelOrder.findUniqueOrThrow({
        where: { id: noReturnOrder.id },
      });
      if (state.status === 'PENDING') break;
      await pause(500);
    }
    assert.equal(
      (
        await prisma.fuelOrder.findUniqueOrThrow({
          where: { id: noReturnOrder.id },
        })
      ).status,
      'PENDING',
      'Webhook must activate without a customer return',
    );
    await employeeOrdersService.transition(actor, noReturnOrder.id, 'claim');
    await employeeOrdersService.transition(actor, noReturnOrder.id, 'complete');
    report.webhookWithoutCustomerReturn = true;
    report.realPaidRecovery = true;
    report.recoveryCases = {
      expiredOrderId: expiredOrder.id,
      legacyOrderId: legacyOrder.id,
      paidOrderId: paidOrder.id,
      noReturnOrderId: noReturnOrder.id,
    };
    console.log(
      JSON.stringify({
        mode: 'live-sandbox',
        completed: report.completed,
        orders: rows.length,
        stripeEvents: report.stripeEvents,
      }),
    );
  }
} catch (error) {
  report.failed = true;
  // Assertion messages are static; do not output SDK errors or credential-bearing URLs.
  console.error(
    JSON.stringify({
      qaFailed: true,
      stage: live ? 'live-sandbox' : 'network-diagnosis',
      reason:
        error instanceof assert.AssertionError
          ? error.message.split('\n')[0]
          : 'Unexpected QA failure; inspect sanitized API logs',
    }),
  );
  process.exitCode = 1;
} finally {
  for (const child of children.reverse()) child.kill();
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  // Expire only open Sessions owned by this QA schema; do not touch existing orders.
  if (database && live) {
    const { stripeClient } =
      await import('../../src/modules/payments/stripe.service.js');
    const client = stripeClient();
    for (const p of await database.payment.findMany({
      where: { provider: 'STRIPE', checkoutSessionId: { not: null } },
    })) {
      try {
        const s = await client.checkout.sessions.retrieve(p.checkoutSessionId!);
        if (s.status === 'open') await client.checkout.sessions.expire(s.id);
      } catch {
        report.sessionCleanupIncomplete = true;
      }
    }
  }
  await database?.$disconnect();
  assert(/^payment_qa_[a-f0-9]{32}$/.test(schema));
  await native.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await native.end();
  report.schemaRemoved = true;
  await writeFile(
    `${output}/${live ? 'live' : 'network-diagnosis'}.json`,
    JSON.stringify(report, null, 2),
  );
}
