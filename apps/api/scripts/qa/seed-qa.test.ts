import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '../../src/generated/prisma/client.js';
import { qaTime, validateTarget } from './target.js';
import { peopleCalendar, peopleFixtureIds } from './people.js';
import { seedOrders, resolveQaFuels, checkOrderUniqueKeys } from './orders.js';
import { requireCompatibleTarget, verifyReceipt } from './replay.js';

const target = 'postgresql://qa:example@localhost:5432/m7atati';
test('rejects remote, alternate database/schema, production, connection options and application mismatch', () => {
  validateTarget(target, target, 'development');
  for (const connection of [
    target.replace('localhost', 'example.com'),
    target.replace('m7atati', 'other'),
    `${target}?schema=private`,
    `${target}?host=remote`,
    target.replace('5432', '5433'),
  ]) {
    assert.throws(() => validateTarget(connection, connection, 'development'));
  }
  assert.throws(() => validateTarget(target, target, 'production'));
  assert.throws(() =>
    validateTarget(target, target.replace('example', 'different'), 'test'),
  );
});

test('allows unrelated existing records but rejects fixture ID and case-insensitive email collisions', async () => {
  const rows = [{ id: 1 }, { id: 2 }];
  const emails = [{ email: 'existing@example.com' }];
  const tx = {
    $queryRawUnsafe: async () => rows,
    $queryRaw: async () => emails,
  } as unknown as Prisma.TransactionClient;
  await requireCompatibleTarget(tx, peopleFixtureIds, ['admin@qa.example.com']);
  rows.push({ id: 72001 });
  await assert.rejects(
    requireCompatibleTarget(tx, peopleFixtureIds, ['admin@qa.example.com']),
    /Fixture ID collision/,
  );
  rows.pop();
  emails.push({ email: 'admin@qa.example.com' });
  await assert.rejects(
    requireCompatibleTarget(tx, peopleFixtureIds, ['admin@qa.example.com']),
    /email collision/,
  );
});

test('resolves fuel codes, preserves provider display names and rejects incompatible fallback IDs', async () => {
  const rows = [
    { id: 1, code: 'gasoline_95', name: 'Petrol 95 RON' },
    { id: 2, code: 'diesel', name: 'Road diesel' },
  ];
  const tx = {
    fuelType: { findMany: async () => rows },
  } as unknown as Prisma.TransactionClient;
  assert.deepEqual(await resolveQaFuels(tx), { 81001: 1, 81002: 2 });
  rows.length = 0;
  assert.deepEqual(await resolveQaFuels(tx), { 81001: 81001, 81002: 81002 });
  rows.push({ id: 81001, code: 'unrelated', name: 'Other fuel' });
  await assert.rejects(resolveQaFuels(tx), /Fallback fuel ID collision/);
});

test('rejects selling-price, QA series, order idempotency and quote unique-key collisions', async () => {
  for (const colliding of ['sellingPrice', 'fuelPrice', 'fuelOrder']) {
    const tx = Object.fromEntries(
      ['sellingPrice', 'fuelPrice', 'fuelOrder'].map((model) => [
        model,
        {
          count: async () => (model === colliding ? 1 : 0),
        },
      ]),
    ) as unknown as Prisma.TransactionClient;
    await assert.rejects(
      checkOrderUniqueKeys(tx, '2026-11-26', { 81001: 1, 81002: 2 }),
    );
  }
});

test('Beirut calendar respects DST; closed attendance never extends beyond reference midnight', () => {
  assert.equal(
    qaTime('2026-07-01', 0, 0).toISOString(),
    '2026-06-30T21:00:00.000Z',
  );
  assert.equal(
    qaTime('2026-11-26', 0, 0).toISOString(),
    '2026-11-25T22:00:00.000Z',
  );
  for (const day of ['2026-01-01', '2026-03-29', '2026-10-25', '2026-11-26']) {
    const { attendanceRows, shiftRows, monday } = peopleCalendar(day);
    assert.equal(monday.dayOfWeek, 1);
    assert.equal(attendanceRows.length, 6);
    assert.equal(shiftRows.length, 5);
    const midnight = qaTime(day, 0, 0);
    assert(
      attendanceRows.every(
        (r) =>
          r.clockInAt <= midnight &&
          (!r.clockOutAt || r.clockOutAt <= midnight),
      ),
    );
    assert.equal(attendanceRows.filter((r) => r.clockOutAt === null).length, 1);
    assert(
      shiftRows.every(
        (r) => r.endsAt.getTime() - r.startsAt.getTime() === 8 * 3600000,
      ),
    );
  }
});

test('replay preserves claims, completions, transfers, deactivations, passwords and attendance updates', async () => {
  const manifest = {
    users: [72005],
    stations: [71001],
    orders: [86002],
    attendance_records: [73002],
  };
  const receipt = {
    key: 'test',
    reference_date: '2026-11-26',
    fingerprint: 'fixture-hash',
    manifest,
  };
  const state = {
    users: [
      { id: 72005, stationId: 71002, passwordHash: 'tester-changed-hash' },
    ],
    stations: [{ id: 71001, isActive: false }],
    orders: [{ id: 86002, assignedEmployeeId: 72005, status: 'COMPLETED' }],
    attendance_records: [{ id: 73002, clockOutAt: 'tester-checkout' }],
  };
  const before = JSON.stringify(state);
  const tx = {
    $queryRawUnsafe: async (sql: string) => {
      const match = /^SELECT id FROM public\."([a-z_]+)"$/.exec(sql);
      assert(match, 'Replay must issue only identity SELECTs');
      return state[match[1] as keyof typeof state];
    },
  } as unknown as Prisma.TransactionClient;
  await verifyReceipt(tx, receipt, manifest, 'fixture-hash');
  await verifyReceipt(tx, receipt, manifest, 'fixture-hash');
  assert.equal(JSON.stringify(state), before);
  await assert.rejects(verifyReceipt(tx, receipt, manifest, 'different-hash'));
  await assert.rejects(
    verifyReceipt(tx, receipt, manifest, 'fixture-hash', '2026-11-25'),
  );
  state.orders.length = 0;
  await assert.rejects(
    verifyReceipt(tx, receipt, manifest, 'fixture-hash'),
    /Missing fixture/,
  );
});

for (const reuse of [false, true])
  test(`order insertion verifies counts, lifecycles and relationships (reuse fuels=${reuse})`, async () => {
    type Row = Record<string, unknown>;
    const data: Record<string, Row[]> = {};
    const tx: Record<string, unknown> = {};
    for (const model of [
      'fuelType',
      'sellingPrice',
      'fuelPrice',
      'pump',
      'tank',
      'sensorReading',
      'orderQuote',
      'fuelOrder',
      'payment',
      'orderEvent',
    ]) {
      data[model] = [];
      tx[model] = {
        createMany: async ({ data: rows }: { data: Row[] }) => {
          data[model].push(...rows);
        },
        create: async ({ data: row }: { data: Row }) => {
          data[model].push(row);
        },
      };
    }
    if (reuse)
      data.fuelType.push(
        { id: 1, code: 'gasoline_95', name: 'Petrol 95 RON' },
        { id: 2, code: 'diesel', name: 'Road diesel' },
      );
    (tx.fuelType as Record<string, unknown>).findMany = async () => [
      ...data.fuelType,
    ];
    (tx.fuelOrder as Record<string, unknown>).findMany = async () =>
      data.fuelOrder.map((o) => ({
        ...o,
        orderedVolume: new Prisma.Decimal(String(o.orderedVolume)),
        dispensedVolume:
          o.dispensedVolume === null
            ? null
            : new Prisma.Decimal(String(o.dispensedVolume)),
        quote: data.orderQuote.find((q) => q.id === o.quoteId),
        payments: data.payment.filter((p) => p.orderId === o.id),
        events: data.orderEvent.filter((e) => e.orderId === o.id),
      }));
    const fuelIds = reuse
      ? { 81001: 1, 81002: 2 }
      : { 81001: 81001, 81002: 81002 };
    await seedOrders(
      tx as unknown as Prisma.TransactionClient,
      '2026-11-26',
      fuelIds,
    );
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(data).map(([k, rows]) => [k, rows.length]),
      ),
      {
        fuelType: 2,
        sellingPrice: 8,
        fuelPrice: 4,
        pump: 6,
        tank: 3,
        sensorReading: 6,
        orderQuote: 9,
        fuelOrder: 9,
        payment: 6,
        orderEvent: 22,
      },
    );
    const active = data.fuelOrder.filter((o) =>
      ['PENDING', 'IN_PROGRESS'].includes(String(o.status)),
    );
    for (const model of [
      'sellingPrice',
      'fuelPrice',
      'tank',
      'orderQuote',
      'fuelOrder',
    ]) {
      assert(
        data[model].every((row) =>
          Object.values(fuelIds).includes(Number(row.fuelTypeId)),
        ),
      );
    }
    assert.equal(new Set(active.map((o) => o.pumpId)).size, 4);
    for (const o of data.fuelOrder) {
      if (o.pumpId)
        assert.equal(
          data.pump.find((p) => p.id === o.pumpId)?.stationId,
          o.stationId,
        );
      const history = data.orderEvent.filter((e) => e.orderId === o.id);
      assert.equal(history[0].fromStatus, null);
      for (let i = 1; i < history.length; i++)
        assert.equal(history[i].fromStatus, history[i - 1].toStatus);
      assert.equal(history.at(-1)?.toStatus, o.status);
      assert.equal(
        data.payment.filter((p) => p.orderId === o.id).length,
        o.pumpId ? 1 : 0,
      );
    }
    assert.deepEqual(
      data.fuelOrder
        .filter((o) => o.status === 'COMPLETED')
        .map((o) => [o.finalMinor, o.dispensedVolume]),
      [
        [1500, '7.500'],
        [432000, '6.000'],
      ],
    );
  });
