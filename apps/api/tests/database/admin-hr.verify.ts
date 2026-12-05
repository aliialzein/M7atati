/** Real PostgreSQL and Express; provider fixture only, never operational data. */
import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import dotenv from 'dotenv';
import request from 'supertest';
import {
  seedManagement,
  managementQuotes,
} from '../../scripts/qa/admin-hr-fixture.js';
dotenv.config({ path: new URL('../../.env', import.meta.url), quiet: true });
assert(
  process.argv.includes('--allow-local-qa'),
  'Explicit local schema authorization required',
);
const target = new URL(process.env.DATABASE_URL!);
assert(['localhost', '127.0.0.1', '[::1]'].includes(target.hostname));
const native = new Client({ connectionString: target.toString() }),
  schema = `management_test_${randomUUID().replaceAll('-', '')}`;
target.searchParams.set('schema', schema);
process.env.DATABASE_URL = target.toString();
process.env.NODE_ENV = 'test';
process.env.ALLOWED_ORIGINS = 'http://localhost:3000';
process.env.OILAPI_API_KEY = 'qa_fixture_not_a_credential';
process.env.STRIPE_ENABLED = 'false';
process.env.JWT_ACCESS_SECRET = randomBytes(32).toString('hex');
process.env.JWT_REFRESH_SECRET = randomBytes(32).toString('hex');
process.env.JWT_ISSUER = schema;
process.env.JWT_AUDIENCE = schema;
const { prisma } = await import('../../src/database/prisma.js');
const { app } = await import('../../src/app.js');
const { tokenService } =
  await import('../../src/modules/auth/token.service.js');
const { FuelPricesService, sellingPricesService } =
  await import('../../src/modules/fuel-prices/fuel-prices.service.js');
const { fuelPricesRepository } =
  await import('../../src/modules/fuel-prices/fuel-prices.repository.js');
const { pricingPolicyService } =
  await import('../../src/modules/fuel-prices/pricing-policy.service.js');
const { orderCreationService } =
  await import('../../src/modules/orders/orders.service.js');
const { usersService } =
  await import('../../src/modules/users/users.service.js');
let f: Awaited<ReturnType<typeof seedManagement>>;
type User = Awaited<ReturnType<typeof seedManagement>>['admin'];
const context = (u: User, role = 'ADMIN') => ({
  user: {
    id: u.id,
    name: u.name,
    email: u.email,
    role,
    stationId: u.stationId,
  },
  permissions: [
    'users.read',
    'users.create',
    'users.update',
    'employees.transfer',
    'pricing.update',
    'orders.create',
    'orders.read',
  ],
});
const get = (path: string, u = f.admin) =>
  request(app)
    .get(`/api${path}`)
    .set('Cookie', `m7atati_access=${tokenService.issue(u.id).accessToken}`);
const mutate = (
  path: string,
  body: object,
  u = f.admin,
  method: 'post' | 'patch' = 'post',
) => {
  const pending =
    method === 'post'
      ? request(app).post(`/api${path}`)
      : request(app).patch(`/api${path}`);
  return pending
    .set('Cookie', `m7atati_access=${tokenService.issue(u.id).accessToken}`)
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Protection', '1')
    .send(body);
};
async function due() {
  await prisma.fuelPriceRefresh.updateMany({
    data: { nextAllowedAt: new Date(0) },
  });
}
const policy = (extra: object = {}) => ({
  fuelTypeId: f.fuel.id,
  currency: 'LBP' as const,
  mode: 'AUTOMATIC' as const,
  version: 0,
  markupBps: 1000,
  seriesKey: 'provider:qa-retail',
  ...extra,
});
async function manual() {
  const p = await prisma.pricingPolicy.findUnique({
    where: { fuelTypeId_currency: { fuelTypeId: f.fuel.id, currency: 'LBP' } },
  });
  return pricingPolicyService.configure(context(f.admin), {
    ...policy(),
    mode: 'MANUAL',
    version: p?.version ?? 0,
  });
}
async function auto() {
  const p = await prisma.pricingPolicy.findUnique({
    where: { fuelTypeId_currency: { fuelTypeId: f.fuel.id, currency: 'LBP' } },
  });
  return pricingPolicyService.configure(context(f.admin), {
    ...policy(),
    version: p?.version ?? 0,
  });
}
const service = (value = '100') =>
  new FuelPricesService(fuelPricesRepository, async () =>
    managementQuotes(value),
  );
before(async () => {
  await native.connect();
  await native.query(`CREATE SCHEMA "${schema}"`);
  await native.query(`SET search_path TO "${schema}"`);
  const folder = new URL('../../prisma/migrations/', import.meta.url);
  for (const name of (await readdir(folder))
    .filter((n) => /^\d/.test(n))
    .sort())
    await native.query(
      await readFile(new URL(`${name}/migration.sql`, folder), 'utf8'),
    );
  f = await seedManagement(prisma, 'unused_database_only_hash');
});
after(async () => {
  await prisma.$disconnect();
  assert(/^management_test_[a-f0-9]{32}$/.test(schema));
  await native.query(`DROP SCHEMA "${schema}" CASCADE`);
  await native.end();
});

for (const term of [
  'Leila',
  'Haddad',
  'Leila Haddad',
  'LEILA',
  'leila.haddad@admin-hr-qa.example.invalid',
])
  test(`People search: ${term}`, async () => {
    const r = await get(`/users?search=${encodeURIComponent(term)}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.users.length, 1);
    assert.equal(r.body.users[0].id, f.employee.id);
  });
test('People exact ID, combined filters, count/pagination and unassigned/inactive stations', async () => {
  const exact = await get(`/users?search=${f.employee.id}`);
  assert.equal(exact.body.users.length, 1);
  assert.equal(exact.body.users[0].id, f.employee.id);
  const r = await get(
    `/users?search=Alpha&role=EMPLOYEE&stationId=${f.station.id}&isActive=true&limit=3&page=2`,
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.pagination.total, 12);
  assert.equal(r.body.users.length, 3);
  assert(
    r.body.users.every(
      (u: { stationId: number; isActive: boolean }) =>
        u.stationId === f.station.id && u.isActive,
    ),
  );
  assert(
    (await get('/users?unassigned=true')).body.users.every(
      (u: { stationId: number | null }) => u.stationId === null,
    ),
  );
  assert.equal(
    (await get(`/users?stationId=${f.inactive.id}&isActive=false`)).body
      .users[0].id,
    f.archivedEmployee.id,
  );
  assert.equal((await get('/users?role=ADMIN')).body.pagination.total, 2);
  assert.equal(
    (await get('/users?search=NoSuchPerson')).body.pagination.total,
    0,
  );
});
for (const q of [
  'stationId=0',
  'role=OWNER',
  'isActive=1',
  'unassigned=false',
  'stationId=1&unassigned=true',
  'stationId=2147483648',
  'search=0',
  'search=001',
  'search=2147483648',
])
  test(`People invalid filter ${q}`, async () =>
    assert.equal((await get(`/users?${q}`)).status, 400));
test('Stations search by ID/name/address, manager, inactive/unassigned, pagination and public picker', async () => {
  for (const term of [String(f.station.id), 'alpha', 'Coastal']) {
    const r = await get(`/stations?search=${term}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.stations[0].id, f.station.id);
  }
  assert.equal(
    (await get(`/stations?managerId=${f.otherManager.id}&isActive=false`)).body
      .stations[0].id,
    f.inactive.id,
  );
  assert.equal(
    (await get('/stations?unassigned=true')).body.stations[0].id,
    f.unassigned.id,
  );
  const r = await get('/stations?limit=1&page=2');
  assert.equal(r.body.pagination.total, 3);
  assert.equal(r.body.stations.length, 1);
  const picker = await request(app).get('/api/stations/picker');
  assert(
    picker.body.stations.every((s: { id: number }) => s.id !== f.inactive.id),
  );
  assert.equal(
    (await get('/stations?managerId=2147483647')).body.pagination.total,
    0,
  );
});
for (const q of [
  'managerId=0',
  'managerId=1e2',
  'managerId=2147483648',
  'managerId=1&unassigned=true',
  'isActive=1',
  'unassigned=false',
  'search=0',
  'search=001',
  'search=2147483648',
])
  test(`Stations invalid filter ${q}`, async () =>
    assert.equal((await get(`/stations?${q}`)).status, 400));
for (const role of ['ADMIN', 'MANAGER'])
  test(`HR cannot create ${role} and cannot promote or self-escalate`, async () => {
    assert.equal(
      (
        await mutate(
          '/users',
          {
            name: 'Forbidden',
            email: `${role}@qa.invalid`,
            password: 'Strong-password!123',
            role,
            stationId: null,
          },
          f.hr,
        )
      ).status,
      403,
    );
    for (const id of [f.employee.id, f.hr.id])
      assert.equal(
        (
          await mutate(
            `/users/${id}`,
            { role, name: 'Forbidden' },
            f.hr,
            'patch',
          )
        ).status,
        403,
      );
  });
test('Admin role IDs/nested role/combined changes rejected without partial persistence; self lockout protected', async () => {
  for (const body of [
    { role: 'ADMIN', stationId: null, name: 'Forbidden' },
    { roleId: 41, name: 'Forbidden' },
    { role: { connect: { id: 41 } }, name: 'Forbidden' },
  ]) {
    const r = await mutate(`/users/${f.employee.id}`, body, f.admin, 'patch');
    assert.equal(r.status, typeof body.role === 'string' ? 403 : 400);
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: f.employee.id } }))
        .name,
      'Leila Haddad',
    );
  }
  assert.equal(
    (
      await mutate(
        '/users',
        {
          name: 'Forbidden',
          email: 'forbidden@qa.invalid',
          password: 'Strong-password!123',
          role: 'ADMIN',
        },
        f.admin,
      )
    ).status,
    403,
  );
  assert.equal(
    (await mutate(`/users/${f.admin.id}`, { role: 'HR' }, f.admin, 'patch'))
      .status,
    403,
  );
  assert.equal(
    (
      await mutate(
        `/users/${f.admin.id}/status`,
        { isActive: false },
        f.admin,
        'patch',
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await mutate(
        `/users/${f.admin.id}`,
        { name: 'QA Admin Updated' },
        f.admin,
        'patch',
      )
    ).status,
    200,
  );
  await assert.rejects(
    usersService.update(context(f.admin), f.employee.id, {
      name: 'Forbidden',
      role: 'ADMIN',
    }),
    { statusCode: 403 },
  );
});
test('HR employee creation and transfer remain authorized; Admin permitted non-admin transitions work', async () => {
  const r = await mutate(
    '/users',
    {
      name: 'HR New Employee',
      email: 'hr-created@qa.invalid',
      password: 'Strong-password!123',
      role: 'EMPLOYEE',
      stationId: f.station.id,
    },
    f.hr,
  );
  assert.equal(r.status, 201);
  assert.equal(
    (
      await mutate(
        `/users/${r.body.user.id}/transfer`,
        { stationId: f.unassigned.id },
        f.hr,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await mutate(
        `/users/${r.body.user.id}`,
        { role: 'SECURITY' },
        f.admin,
        'patch',
      )
    ).status,
    200,
  );
});
test('Migration defaults/manual refresh preserve tariffs, metadata and historical records', async () => {
  const before = await prisma.sellingPrice.findMany({ orderBy: { id: 'asc' } });
  assert(before.every((p) => p.origin === 'MANUAL'));
  await service().refresh();
  assert.deepEqual(
    await prisma.sellingPrice.findMany({ orderBy: { id: 'asc' } }),
    before,
  );
  const r = await get('/fuel-prices/overview');
  assert.equal(r.status, 200);
  assert.equal(r.body.sync.status, 'SUCCEEDED');
  assert(r.body.sync.lastSucceededAt);
  const diesel = r.body.fuels
    .find((x: { id: number }) => x.id === f.diesel.id)
    .currencies.find((x: { currency: string }) => x.currency === 'LBP');
  assert.equal(diesel.current.unitPriceMinor, 90);
  assert.equal(diesel.scheduled.unitPriceMinor, 999);
});
test('Automatic policy previews, persists, applies only next sync and deduplicates concurrent application', async () => {
  const preview = await pricingPolicyService.preview(
    context(f.admin),
    policy(),
  );
  assert.equal('unitPriceMinor' in preview && preview.unitPriceMinor, 110);
  await auto();
  assert.equal(
    (await sellingPricesService.current(f.fuel.id, 'LBP')).unitPriceMinor,
    90,
  );
  await due();
  await service().refresh();
  assert.equal(
    (await sellingPricesService.current(f.fuel.id, 'LBP')).unitPriceMinor,
    110,
  );
  const n = await prisma.sellingPrice.count();
  await Promise.all([
    pricingPolicyService.applyAutomatic(),
    pricingPolicyService.applyAutomatic(),
  ]);
  assert.equal(await prisma.sellingPrice.count(), n);
  assert.equal(
    (
      await prisma.sellingPrice.findFirstOrThrow({
        where: { fuelTypeId: f.fuel.id, currency: 'LBP' },
        orderBy: { effectiveAt: 'desc' },
      })
    ).origin,
    'AUTOMATIC',
  );
});
test('Automatic-to-manual stops future derived updates without deleting price history', async () => {
  await manual();
  const n = await prisma.sellingPrice.count();
  await due();
  await service('120').refresh();
  assert.equal(await prisma.sellingPrice.count(), n);
  assert.equal(
    (await sellingPricesService.current(f.fuel.id, 'LBP')).unitPriceMinor,
    110,
  );
});
test('Stale config versions and concurrent mode changes have one winner', async () => {
  const p = await prisma.pricingPolicy.findUniqueOrThrow({
    where: { fuelTypeId_currency: { fuelTypeId: f.fuel.id, currency: 'LBP' } },
  });
  const r = await Promise.allSettled([
    pricingPolicyService.configure(context(f.admin), {
      ...policy(),
      mode: 'MANUAL',
      version: p.version,
    }),
    pricingPolicyService.configure(context(f.admin), {
      ...policy(),
      version: p.version,
    }),
  ]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  await assert.rejects(
    pricingPolicyService.configure(context(f.admin), {
      ...policy(),
      version: 0,
    }),
    { statusCode: 409 },
  );
  await manual();
});
test('Scheduled tariffs conflict with automatic mode; automatic mode disallows manual tariff writes', async () => {
  await assert.rejects(
    pricingPolicyService.configure(
      context(f.admin),
      policy({ fuelTypeId: f.diesel.id }),
    ),
    { statusCode: 409 },
  );
  await auto();
  await assert.rejects(
    sellingPricesService.create(context(f.admin), {
      fuelTypeId: f.fuel.id,
      currency: 'LBP',
      unitPrice: '200',
      effectiveAt: new Date(),
    }),
    { statusCode: 409 },
  );
  await manual();
});
for (const patch of [
  { currency: 'USD' },
  { markupBps: -1 },
  { markupBps: 1.1 },
  { markupBps: 100001 },
  { markupBps: null },
  { seriesKey: null },
  { unit: 'gallon' },
])
  test(`Invalid auto configuration ${JSON.stringify(patch)}`, async () =>
    assert.equal(
      (
        await mutate(
          '/fuel-prices/policy',
          { ...policy(), ...patch },
          f.admin,
          'patch',
        )
      ).status,
      400,
    ));
test('Unauthorized pricing policy mutation and CSRF bypass are rejected', async () => {
  assert.equal(
    (await mutate('/fuel-prices/policy', policy(), f.hr, 'patch')).status,
    403,
  );
  assert.equal(
    (
      await request(app)
        .patch('/api/fuel-prices/policy')
        .set(
          'Cookie',
          `m7atati_access=${tokenService.issue(f.admin.id).accessToken}`,
        )
        .send(policy())
    ).status,
    403,
  );
});
test('Provider failure preserves last success and tariffs; overlapping refresh has one owner', async () => {
  await due();
  const before = await prisma.sellingPrice.findMany({ orderBy: { id: 'asc' } });
  const last = await prisma.fuelPriceRefresh.findUniqueOrThrow({
    where: { key: 'oilapi:LB' },
  });
  await assert.rejects(
    new FuelPricesService(fuelPricesRepository, async () => {
      throw Error('Simulated provider unavailable');
    }).refresh(),
  );
  assert.deepEqual(
    await prisma.sellingPrice.findMany({ orderBy: { id: 'asc' } }),
    before,
  );
  const after = await prisma.fuelPriceRefresh.findUniqueOrThrow({
    where: { key: 'oilapi:LB' },
  });
  assert.equal(after.status, 'FAILED');
  assert.equal(
    after.lastSucceededAt!.getTime(),
    last.lastSucceededAt!.getTime(),
  );
  await due();
  const concurrent = await Promise.allSettled([
    service().refresh(),
    service().refresh(),
  ]);
  assert.equal(concurrent.filter((x) => x.status === 'fulfilled').length, 1);
});
test('Historical price queries reject invalid/future ranges and separate scheduled tariffs', async () => {
  await assert.rejects(
    sellingPricesService.history({
      page: 1,
      limit: 20,
      period: 'history',
      from: '2099-01-01',
    }),
  );
  await assert.rejects(
    sellingPricesService.history({
      page: 1,
      limit: 20,
      period: 'history',
      from: '2024-03-02',
      to: '2024-03-01',
    }),
    { statusCode: 400 },
  );
  assert.equal(
    (await get('/fuel-prices/selling?period=history&from=2025-02-30')).status,
    400,
  );
  assert.equal(
    (await get('/fuel-prices/selling?period=history&to=2099-01-01')).status,
    400,
  );
  const r = await get('/fuel-prices/selling?period=history');
  assert(
    r.body.prices.every(
      (p: { effectiveAt: string }) => Date.parse(p.effectiveAt) <= Date.now(),
    ),
  );
  assert(
    (await get('/fuel-prices/selling?period=scheduled')).body.prices.some(
      (p: { unitPriceMinor: number }) => p.unitPriceMinor === 999,
    ),
  );
});
test('Pricing changes preserve existing quote/order/payment snapshots and new quotes use the effective tariff', async () => {
  await manual();
  const c = context(f.customer, 'CUSTOMER');
  const input = {
    stationId: f.station.id,
    fuelTypeId: f.fuel.id,
    currency: 'LBP' as const,
    fulfillmentType: 'OUT_OF_STATION' as const,
    inputMode: 'LITERS' as const,
    value: '3',
  };
  const quoted = await orderCreationService.quote(c, input);
  const old = await orderCreationService.create(c, {
    quoteId: quoted.quote.id,
    idempotencyKey: randomUUID(),
    deliveryAddress: 'Isolated QA address',
    customerPhone: '+96170000000',
  });
  const snapshot = await prisma.fuelOrder.findUniqueOrThrow({
    where: { id: old.order.id },
  });
  await prisma.payment.create({
    data: {
      orderId: snapshot.id,
      provider: 'STRIPE',
      method: 'CARD',
      status: 'PENDING',
      currency: snapshot.currency!,
      amountMinor: snapshot.orderedAmountMinor,
      checkoutSessionId: 'cs_test_snapshot_only_never_sent',
      attemptKey: randomUUID(),
    },
  });
  const before = await prisma.payment.findMany({
    where: { orderId: snapshot.id },
  });
  await auto();
  await due();
  await service('140').refresh();
  assert.deepEqual(
    await prisma.fuelOrder.findUniqueOrThrow({ where: { id: snapshot.id } }),
    snapshot,
  );
  assert.deepEqual(
    await prisma.payment.findMany({ where: { orderId: snapshot.id } }),
    before,
  );
  const locked = await prisma.orderQuote.findUniqueOrThrow({
    where: { id: quoted.quote.id },
  });
  assert.equal(locked.unitPriceMinor, quoted.quote.unitPriceMinor);
  const next = await orderCreationService.quote(c, input);
  assert.equal(next.quote.unitPriceMinor, 154);
  assert.notEqual(next.quote.unitPriceMinor, quoted.quote.unitPriceMinor);
});
test('older provider observations cannot replace a newer applied reference', async () => {
  const n = await prisma.sellingPrice.count();
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  await fuelPricesRepository.ingest(
    managementQuotes('999', yesterday),
    new Date(),
  );
  await pricingPolicyService.applyAutomatic();
  assert.equal(
    (await sellingPricesService.current(f.fuel.id, 'LBP')).unitPriceMinor,
    154,
  );
  assert.equal(await prisma.sellingPrice.count(), n);
});
test('changing series cannot backdate the last applied observation', async () => {
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  await fuelPricesRepository.ingest(
    managementQuotes('50', yesterday).map((q) => ({
      ...q,
      seriesKey: 'provider:older-series',
    })),
    new Date(),
  );
  const current = await prisma.pricingPolicy.findUniqueOrThrow({
    where: { fuelTypeId_currency: { fuelTypeId: f.fuel.id, currency: 'LBP' } },
  });
  const input = {
    ...policy(),
    seriesKey: 'provider:older-series',
    version: current.version,
  };
  await assert.rejects(pricingPolicyService.preview(context(f.admin), input), {
    statusCode: 409,
  });
  await assert.rejects(
    pricingPolicyService.configure(context(f.admin), input),
    { statusCode: 409 },
  );
});
test('an explicitly selected different series on the same observation day may apply', async () => {
  await fuelPricesRepository.ingest(
    managementQuotes('150').map((q) => ({
      ...q,
      seriesKey: 'provider:alternate-series',
    })),
    new Date(),
  );
  const current = await prisma.pricingPolicy.findUniqueOrThrow({
    where: { fuelTypeId_currency: { fuelTypeId: f.fuel.id, currency: 'LBP' } },
  });
  await pricingPolicyService.configure(context(f.admin), {
    ...policy(),
    seriesKey: 'provider:alternate-series',
    version: current.version,
  });
  await pricingPolicyService.applyAutomatic();
  assert.equal(
    (await sellingPricesService.current(f.fuel.id, 'LBP')).unitPriceMinor,
    165,
  );
});
test('a manual future tariff racing automatic configuration cannot commit a conflicting combination', async () => {
  const p = await manual();
  const results = await Promise.allSettled([
    pricingPolicyService.configure(context(f.admin), {
      ...policy(),
      version: p.version,
    }),
    sellingPricesService.create(context(f.admin), {
      fuelTypeId: f.fuel.id,
      currency: 'LBP',
      unitPrice: '180',
      effectiveAt: new Date(Date.now() + 3600000),
    }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const current = await prisma.pricingPolicy.findUniqueOrThrow({
    where: { fuelTypeId_currency: { fuelTypeId: f.fuel.id, currency: 'LBP' } },
  });
  const future = await prisma.sellingPrice.count({
    where: {
      fuelTypeId: f.fuel.id,
      currency: 'LBP',
      effectiveAt: { gt: new Date() },
    },
  });
  assert.equal(current.mode === 'AUTOMATIC' ? future : future === 1 ? 0 : 1, 0);
});
